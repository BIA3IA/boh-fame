import type { HouseDetail, ProposedItem, ScanMatches, ShoppingItem, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { testGtin, testShopCode } from "./off-net.ts";

/** «Spunta con il codice» (docs/algoritmi/codice-a-barre.md §6). Synthetic codes only. */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let n = 40_000;
let code: string;
let me: Client;
let myId: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());
beforeEach(async () => {
  code = testGtin(++n);
  me = await ctx.account();
  myId = await principalOf(me);
});

const principalOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;
async function idOf(key: string): Promise<string> {
  const [row] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key));
  return row!.id;
}

type Owner = { ownerPrincipalId: string } | { houseId: string } | { ownerPrincipalId: string; roomId: string };
const newList = async (owner: Owner, salesContextId: string | null = null) => (await ctx.db.insert(s.shoppingLists).values({ name: "Prova", salesContextId, ...owner }).returning({ id: s.shoppingLists.id }))[0]!.id;
const mine = (salesContextId: string | null = null) => newList({ ownerPrincipalId: myId }, salesContextId);

type Row = { name: string; food?: string; foodId?: string; needs?: string[]; productId?: string; checked?: boolean; state?: "needed" | "not_needed"; manual?: boolean };
async function addRow(listId: string, { name, food, foodId, needs, productId, checked = false, state = "needed", manual = false }: Row): Promise<string> {
  const content: ProposedItem = {
    key: name,
    requirementIds: needs ?? [],
    ingredientId: foodId ?? (food ? await idOf(food) : null),
    name,
    department: "altro",
    required: { value: "100", unit: "g" },
    missing: { value: "100", unit: "g" },
    hasUnknownPart: false,
    product: productId ? ({ productId, name, packageLabel: "1 kg", packages: 1 } as unknown as ProposedItem["product"]) : null,
    uncertainty: null,
    recipes: [],
  };
  const [row] = await ctx.db
    .insert(s.shoppingItems)
    .values({ listId, origin: manual ? "manual" : "recipe", itemKey: manual ? null : name, content: manual ? null : content, name, department: "altro", checked, state })
    .returning({ id: s.shoppingItems.id });
  return row!.id;
}
async function addProduct(gtin: string): Promise<string> {
  const [row] = await ctx.db.insert(s.products).values({ name: "Prodotto di prova", packageLabel: "1 kg", usableQuantity: "1000", usableUnit: "g", scope: "public", gtin }).returning({ id: s.products.id });
  return row!.id;
}
async function scan(listId: string, body: Record<string, unknown> = {}, c = me): Promise<ScanMatches> {
  const res = await c.req("POST", `/shopping-lists/${listId}/scan-matches`, { gtin: code, ...body });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as ScanMatches;
}
const codeOf = async (itemId: string) => (await ctx.db.select({ gtin: s.shoppingItems.purchasedGtin }).from(s.shoppingItems).where(eq(s.shoppingItems.id, itemId)))[0]!.gtin;

describe("which rows a product is", () => {
  it("the row that asks for this very product wins, then the rows of its food", async () => {
    const list = await mine();
    const exact = await addRow(list, { name: "spaghetti", food: "spaghetti", productId: await addProduct(code) });
    const other = await addRow(list, { name: "spaghetti per giovedì", food: "spaghetti" });
    await addRow(list, { name: "sale", food: "sale-fino" });
    const ingredientId = await idOf("spaghetti");
    expect(await scan(list, { ingredientId })).toEqual({ toBuy: [exact], taken: [] });
    // Its own row is done: a second pack is for the other one.
    await ctx.db.update(s.shoppingItems).set({ checked: true }).where(eq(s.shoppingItems.id, exact));
    expect(await scan(list, { ingredientId })).toEqual({ toBuy: [other], taken: [exact] });
    expect(await scan(list)).toEqual({ toBuy: [], taken: [exact] });
  });

  it("takes a row whose food accepts this one, and not the other way round", async () => {
    const [parent] = await ctx.db.insert(s.ingredients).values({ key: `prova-largo-${n}`, canonicalName: `alimento largo ${n}`, baseDimension: "mass", department: "altro" }).returning();
    const [child] = await ctx.db
      .insert(s.ingredients)
      .values({ key: `prova-stretto-${n}`, canonicalName: `alimento stretto ${n}`, baseDimension: "mass", department: "altro", parentId: parent!.id, acceptedByParent: true })
      .returning();
    const list = await mine();
    const wide = await addRow(list, { name: "largo", foodId: parent!.id });
    const narrow = await addRow(list, { name: "stretto", foodId: child!.id });
    expect((await scan(list, { ingredientId: child!.id })).toBuy.sort()).toEqual([wide, narrow].sort());
    expect(await scan(list, { ingredientId: parent!.id })).toEqual({ toBuy: [wide], taken: [] });
  });

  it("what the row says to buy instead ticks it, that food only", async () => {
    const list = await mine();
    const row = await addRow(list, { name: "macinato di manzo", food: "macinato-manzo" });
    const [saved] = await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.id, row));
    const ingredientId = await idOf("hamburger");
    expect(await scan(list, { ingredientId })).toEqual({ toBuy: [], taken: [] });
    const content = { ...(saved!.content as ProposedItem), requirementIds: [`ing:${await idOf("macinato-manzo")}:mass`], product: { name: "Hamburger finti", substitutes: [{ ingredientId, name: "hamburger" }] } } as unknown as ProposedItem;
    await ctx.db.update(s.shoppingItems).set({ content }).where(eq(s.shoppingItems.id, row));
    expect(await scan(list, { ingredientId })).toEqual({ toBuy: [row], taken: [] });
  });

  it("a box of eggs is the row of the yolks too", async () => {
    const list = await mine();
    const yolks = await addRow(list, { name: "tuorlo", food: "tuorlo" });
    expect(await scan(list, { ingredientId: await idOf("uovo") })).toEqual({ toBuy: [yolks], taken: [] });
  });

  it("reads a row without a food only when its text is exactly one of the names", async () => {
    const list = await mine();
    const plain = await addRow(list, { name: " Spaghetti ", manual: true });
    const unread = await addRow(list, { name: "spaghetti" });
    await addRow(list, { name: "spaghetti integrali della nonna", manual: true });
    const ingredientId = await idOf("spaghetti");
    expect((await scan(list, { ingredientId })).toBuy.sort()).toEqual([plain, unread].sort());
    // Nothing known of the code: nothing matches by chance.
    expect(await scan(list)).toEqual({ toBuy: [], taken: [] });
  });

  it("knows what you said of the code, and only you", async () => {
    const list = await mine();
    const soap = await addRow(list, { name: "Detersivo piatti", manual: true });
    expect((await me.req("PUT", "/barcode-foods", { code, isFood: false, name: "detersivo piatti" })).status).toBe(200);
    expect(await scan(list)).toEqual({ toBuy: [soap], taken: [] });
    const other = await ctx.account();
    const theirs = await newList({ ownerPrincipalId: await principalOf(other) });
    await addRow(theirs, { name: "Detersivo piatti", manual: true });
    expect(await scan(theirs, {}, other)).toEqual({ toBuy: [], taken: [] });
  });

  it("reads a shop's own code only in its chain", async () => {
    code = testShopCode(++n);
    expect((await me.req("PUT", "/barcode-foods", { code, ingredientId: await idOf("spaghetti"), salesContextId: DEMO_IDS.contextAlfa })).status).toBe(200);
    const [here, nowhere] = [await mine(DEMO_IDS.contextAlfa), await mine()];
    const row = await addRow(here, { name: "spaghetti", food: "spaghetti" });
    await addRow(nowhere, { name: "spaghetti", food: "spaghetti" });
    expect(await scan(here)).toEqual({ toBuy: [row], taken: [] });
    expect(await scan(nowhere)).toEqual({ toBuy: [], taken: [] });
  });

  it("leaves out what is at home, and changes nothing", async () => {
    const list = await mine();
    await addRow(list, { name: "spaghetti", food: "spaghetti", state: "not_needed" });
    const before = await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list));
    expect(await scan(list, { ingredientId: await idOf("spaghetti") })).toEqual({ toBuy: [], taken: [] });
    expect(await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list))).toEqual(before);
  });

  it("refuses wrong codes, books and foods that are not yours", async () => {
    const list = await mine();
    const post = (body: Record<string, unknown>, c = me) => c.req("POST", `/shopping-lists/${list}/scan-matches`, body);
    for (const gtin of ["123", "9780000000002"]) expect((await post({ gtin })).status).toBe(422);
    const other = await ctx.account();
    const [secret] = await ctx.db
      .insert(s.ingredients)
      .values({ key: `prova-segreto-${n}`, canonicalName: `segreto ${n}`, baseDimension: "mass", department: "altro", ownerPrincipalId: await principalOf(other) })
      .returning();
    expect((await post({ gtin: code, ingredientId: secret!.id })).status).toBe(404);
    expect((await post({ gtin: code }, other)).status).toBe(404);
  });
});

describe("the code of what was taken", () => {
  const check = (list: string, item: string, body: Record<string, unknown>) => me.req("PUT", `/shopping-lists/${list}/items/${item}/check`, body);

  it("stays with the tick, and goes with it", async () => {
    const list = await mine();
    const item = await addRow(list, { name: "spaghetti", food: "spaghetti" });
    expect((await check(list, item, { checked: true, gtin: "123" })).status).toBe(422);
    const ticked = await check(list, item, { checked: true, gtin: code });
    expect(ticked.json).toMatchObject({ checked: true, checkVersion: 1 });
    expect(await codeOf(item)).toBe(code);
    // A retry, or a tick on what is ticked, changes nothing.
    await check(list, item, { checked: true });
    expect(await codeOf(item)).toBe(code);
    // Taken back and ticked with another code before the first answer: the last code counts.
    const other = testGtin(++n);
    expect((await check(list, item, { checked: true, gtin: other })).json).toMatchObject({ checked: true, checkVersion: 1 });
    expect(await codeOf(item)).toBe(other);
    await check(list, item, { checked: false });
    expect(await codeOf(item)).toBeNull();
    // By hand, no code.
    await check(list, item, { checked: true });
    expect(await codeOf(item)).toBeNull();
  });

  it("is not kept in a house's list, nor brought there", async () => {
    const house = (await me.req("POST", "/houses", { name: "Casa", displayName: "Anna" })).json as HouseDetail;
    const theirs = await newList({ houseId: house.id });
    const shared = await addRow(theirs, { name: "spaghetti", food: "spaghetti" });
    expect((await check(theirs, shared, { checked: true, gtin: code })).json).toMatchObject({ checked: true });
    expect(await codeOf(shared)).toBeNull();
    const added = await me.req("POST", `/shopping-lists/${theirs}/items`, { name: "Pane", checked: true, gtin: code });
    expect(await codeOf((added.json as ShoppingList).items.find((i) => i.name === "Pane")!.id)).toBeNull();

    const list = await mine();
    const [item, byHand] = [await addRow(list, { name: "spaghetti", food: "spaghetti" }), await addRow(list, { name: "Pane", manual: true })];
    for (const i of [item, byHand]) await check(list, i, { checked: true, gtin: code });
    const moved = await me.req("POST", `/shopping-lists/${list}/move-to-house`, { houseId: house.id });
    expect(moved.status).toBe(200);
    expect((moved.json as ShoppingList).items.every((i) => i.checked)).toBe(true);
    expect([await codeOf(item), await codeOf(byHand)]).toEqual([null, null]);
  });

  it("goes with a row added as already taken", async () => {
    const list = await mine();
    const add = async (body: Record<string, unknown>) => {
      const res = await me.req("POST", `/shopping-lists/${list}/items`, body);
      expect(res.status).toBe(201);
      return (res.json as ShoppingList).items.find((i) => i.name === body.name)!;
    };
    const taken = await add({ name: "Biscotti", checked: true, gtin: code });
    expect(taken).toMatchObject({ checked: true, checkVersion: 1, state: "needed" });
    expect(taken.checkedAt).not.toBeNull();
    expect(await codeOf(taken.id)).toBe(code);
    const toBuy = await add({ name: "Pane", gtin: code });
    expect(toBuy).toMatchObject({ checked: false, checkVersion: 0 });
    expect(await codeOf(toBuy.id)).toBeNull();
  });
});

describe("in a room", () => {
  it("is for members with an account, and the room never gets the code or its name", async () => {
    const roomId = (await me.req("POST", "/rooms", { displayName: "Anna" })).json.room.id as string;
    const list = await newList({ ownerPrincipalId: myId, roomId });
    const item = await addRow(list, { name: "spaghetti", food: "spaghetti" });
    await me.req("PUT", "/barcode-foods", { code, ingredientId: await idOf("spaghetti"), name: "Nome segreto" });
    const path = `/rooms/${roomId}/list`;
    const found = await me.req("POST", `${path}/scan-matches`, { gtin: code });
    expect(found.json).toEqual({ toBuy: [item], taken: [] });

    expect((await (await ctx.account()).req("POST", `${path}/scan-matches`, { gtin: code })).status).toBe(404);
    const guest = new Client(ctx.app);
    await guest.guest();
    expect((await guest.req("POST", `${path}/scan-matches`, { gtin: code })).json.error.code).toBe("ACCOUNT_REQUIRED");
    expect((await new Client(ctx.app).req("POST", `${path}/scan-matches`, { gtin: code })).status).toBe(401);

    // Sent anyway, the code is not written.
    expect((await me.req("PUT", `${path}/items/${item}/check`, { checked: true, gtin: code })).json).toMatchObject({ checked: true } satisfies Partial<ShoppingItem>);
    const added = await me.req("POST", `${path}/items`, { name: "Biscotti", checked: true, gtin: code });
    expect((added.json as ShoppingList).items.find((i) => i.name === "Biscotti")).toMatchObject({ checked: true, checkVersion: 1 });
    const rows = await ctx.db.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, list)));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.purchasedGtin)).toEqual([null, null]);
    expect(JSON.stringify(added.json)).not.toContain("segreto");
  });
});
