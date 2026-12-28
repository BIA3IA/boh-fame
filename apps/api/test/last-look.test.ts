import type { HouseDetail, HouseInviteCreated, LastLook, PantryDetail, PantrySummary, RecipeDetail, RecipeList, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * «Dai un'occhiata prima di uscire» (docs/decisions.md): the staples that still result in the
 * list's pantry, by when they last came in, and one put in the list with a tap. Facts only.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let carbonara: string;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  const c = new Client(ctx.app);
  const found = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  carbonara = ((await c.req("GET", `/recipes/${found.items[0]!.id}`)).json as RecipeDetail).shownVersion.id;
});
afterAll(async () => {
  await ctx.dispose();
});

let opSeq = 0;
const op = () => `00000000-0000-4000-8000-${String(++opSeq).padStart(12, "0")}`;
const ok = <T>(res: { status: number; json: unknown }, status = 200): T => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json as T;
};
async function food(c: Client, name: string): Promise<string> {
  const hit = ((await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`)).json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}
const LITRE = { value: "1", unit: "l" };
const pantryOf = async (c: Client, path = "/pantries") => ok<PantrySummary>(await c.req("POST", path, { name: "Casa" }), 201);
const keep = async (c: Client, pantryId: string, id: string, body: Record<string, unknown> = {}) => ok(await c.req("PUT", `/pantries/${pantryId}/staples/${id}`, body));
const event = async (c: Client, pantryId: string, body: Record<string, unknown>) => {
  const res = await c.req("POST", `/pantries/${pantryId}/inventory-events`, { operationId: op(), ...body });
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
};
const buy = (c: Client, pantryId: string, ingredientId: string, line: Record<string, unknown> = { quantity: LITRE }) => event(c, pantryId, { type: "purchase", adjustments: [{ ingredientId, ...line }] });
const putIn = async (c: Client, pantryId: string, ingredientId: string, body: Record<string, unknown>) => ok<PantryDetail>(await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId, ...body }), 201);
/** Everything written for these foods so far happened on that day. */
const on = async (day: string, pantryId: string, ...ids: string[]) => {
  for (const id of ids)
    await ctx.db.update(s.inventoryEvents).set({ createdAt: new Date(`${day}T10:00:00Z`) }).where(sql`${s.inventoryEvents.pantryId} = ${pantryId} and ${s.inventoryEvents.adjustments}::text like ${`%${id}%`}`);
};
const listOf = async (c: Client, body: Record<string, unknown>, path = "/shopping-lists") => ok<ShoppingList>(await c.req("POST", path, { recipes: [{ recipeVersionId: carbonara }], ...body }), 201);
const look = async (c: Client, listId: string) => ok<LastLook>(await c.req("GET", `/shopping-lists/${listId}/last-look`)).items;
const names = (items: LastLook["items"]) => items.map((i) => i.ingredient.name);

describe("GET /shopping-lists/:id/last-look", () => {
  it("says the staples still there: the oldest first, what isn't known last and as such", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    const [latte, olio, riso, farina] = [await food(a, "latte intero"), await food(a, "olio extravergine d'oliva"), await food(a, "riso"), await food(a, "farina 00")];
    for (const id of [latte, olio, riso, farina]) await keep(a, p.id, id);
    await buy(a, p.id, latte);
    await on("2026-12-20", p.id, latte);
    await buy(a, p.id, olio);
    await on("2026-12-01", p.id, olio);
    // Put in by hand: that day is known, not the one it was bought. Without an amount too.
    await putIn(a, p.id, riso, { quantityState: "present_unknown" });
    await on("2026-12-10", p.id, riso);
    // From before the history was kept: nothing says when.
    await putIn(a, p.id, farina, { quantityState: "known", quantity: { value: "500", unit: "g" } });
    await ctx.db.delete(s.inventoryEvents).where(sql`${s.inventoryEvents.pantryId} = ${p.id} and ${s.inventoryEvents.adjustments}::text like ${`%${farina}%`}`);

    const list = await listOf(a, { pantryId: p.id });
    expect(await look(a, list.id)).toEqual([
      { ingredient: { id: olio, name: "olio extravergine d'oliva" }, last: { on: "2026-12-01", as: "bought" } },
      { ingredient: { id: riso, name: "riso" }, last: { on: "2026-12-10", as: "added" } },
      { ingredient: { id: latte, name: "latte intero" }, last: { on: "2026-12-20", as: "bought" } },
      { ingredient: { id: farina, name: "farina 00" }, last: null },
    ]);
    // Bought again, only the last time counts. Reading changed nothing.
    await buy(a, p.id, olio);
    expect(names(await look(a, list.id))).toEqual(["riso", "latte intero", "olio extravergine d'oliva", "farina 00"]);
    expect(ok<ShoppingList>(await a.req("GET", `/shopping-lists/${list.id}`)).version).toBe(list.version);
  });

  it("leaves out what «Da ricomprare» proposes, and what is in this list or still to buy in another", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    const [latte, olio, riso, farina, burro] = [await food(a, "latte intero"), await food(a, "olio extravergine d'oliva"), await food(a, "riso"), await food(a, "farina 00"), await food(a, "burro")];
    for (const id of [latte, olio, farina, burro]) await buy(a, p.id, id);
    await buy(a, p.id, riso, { quantity: { value: "200", unit: "g" } });
    for (const id of [latte, olio, farina, burro]) await keep(a, p.id, id);
    await keep(a, p.id, riso, { threshold: { value: "500", unit: "g" } });
    const list = await listOf(a, { pantryId: p.id });
    expect(names(await look(a, list.id)).sort()).toEqual(["burro", "farina 00", "latte intero", "olio extravergine d'oliva"]);

    await event(a, p.id, { type: "finished", adjustments: [{ ingredientId: latte }] });
    ok(await a.req("POST", `/shopping-lists/${list.id}/items`, { name: "Burro", quantityText: null, department: "altro" }), 201);
    const other = await listOf(a, { pantryId: p.id });
    ok(await a.req("PUT", `/shopping-lists/${other.id}/last-look/${farina}`));
    expect(names(await look(a, list.id))).toEqual(["olio extravergine d'oliva"]);
  });

  it("has nothing to say without a pantry, and to a stranger the list isn't there", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    const list = await listOf(a, {});
    expect(await look(a, list.id)).toEqual([]);
    const olio = await food(a, "olio extravergine d'oliva");
    for (const id of [list.id, "non-un-id"]) {
      expect((await b.req("GET", `/shopping-lists/${id}/last-look`)).status).toBe(404);
      expect((await b.req("PUT", `/shopping-lists/${id}/last-look/${olio}`)).status).toBe(404);
    }
    expect((await a.req("PUT", `/shopping-lists/${list.id}/last-look/${olio}`)).status).toBe(404);
    expect((await a.req("PUT", `/shopping-lists/${list.id}/last-look/x`)).status).toBe(404);
  });
});

describe("PUT /shopping-lists/:id/last-look/:ingredientId", () => {
  it("puts it in once, as much as last time, and it goes in the pantry as something bought on one's own", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    const [latte, riso] = [await food(a, "latte intero"), await food(a, "riso")];
    await buy(a, p.id, latte, { quantity: { value: "2", unit: "l" }, packages: 2, packageQuantity: LITRE });
    await keep(a, p.id, latte);
    const list = await listOf(a, { pantryId: p.id });
    // Not a staple: only those are looked at.
    expect((await a.req("PUT", `/shopping-lists/${list.id}/last-look/${riso}`)).status).toBe(404);

    const put = async () => ok<ShoppingList>(await a.req("PUT", `/shopping-lists/${list.id}/last-look/${latte}`));
    const first = await put();
    const rows = first.items.filter((i) => i.origin === "restock");
    expect(rows).toMatchObject([{ name: "latte intero", department: "latticini_uova", content: { ingredientId: latte, required: LITRE, recipes: [] }, restock: { reason: "looked", threshold: null } }]);
    expect(first.items).toHaveLength(list.items.length + 1);
    const again = await put();
    expect(again.version).toBe(first.version);
    expect(again.items).toHaveLength(first.items.length);
    expect(await look(a, list.id)).toEqual([]);

    ok(await a.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: op(), pantryId: p.id, lines: [{ itemId: rows[0]!.id, quantity: LITRE }] }), 201);
    const [bought] = await ctx.db.select().from(s.inventoryEvents).where(sql`${s.inventoryEvents.pantryId} = ${p.id} and ${s.inventoryEvents.operationId} like 'list:%'`);
    expect(bought!.adjustments).toMatchObject([{ ingredientId: latte }]);
    expect((bought!.adjustments as object[])[0]).not.toHaveProperty("fromRestock");
  });

  it("two people of a house press together: one row", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    const house = ok<HouseDetail>(await a.req("POST", "/houses", { name: "Casa nostra", displayName: "Ada" }), 201);
    const { token } = ok<HouseInviteCreated>(await a.req("POST", `/houses/${house.id}/invites`, {}), 201);
    expect((await b.req("POST", "/houses/join", { token, displayName: "Bea" })).status).toBeLessThan(300);
    const p = await pantryOf(a, `/houses/${house.id}/pantries`);
    const latte = await food(a, "latte intero");
    await buy(a, p.id, latte);
    await keep(a, p.id, latte);
    const list = await listOf(a, { pantryId: p.id }, `/houses/${house.id}/shopping-lists`);
    expect(names(await look(b, list.id))).toEqual(["latte intero"]);
    const done = await Promise.all([a, b].map((c) => c.req("PUT", `/shopping-lists/${list.id}/last-look/${latte}`)));
    expect(done.map((r) => r.status)).toEqual([200, 200]);
    const rows = await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
    expect(rows.filter((r) => r.origin === "restock")).toHaveLength(1);
  });
});
