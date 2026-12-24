import type { ItemProducts, RecipeDetail, Recalculation, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, get, houseOf, input, recipe, row } from "./week.ts";

/**
 * The products remembered (docs/algoritmi/spesa.md A.4, S5). Two chains: in the first, A sells Marca X
 * 150 g and a cheaper one, D only Marca X 250 g and the cheaper one; the second, B, has no Marca X.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let op: Client;
const at = {} as Record<"A" | "D" | "B", string>;
const p = {} as Record<"x150" | "x250" | "plain", string>;
let foodId: string;

async function food(name: string): Promise<string> {
  const [made] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, status, allergens)
    values (${`pref-${crypto.randomUUID()}`}, ${name}, 'mass', 'approved', '{}') returning id`);
  return made!.id;
}

beforeAll(async () => {
  ctx = await createTestContext();
  op = await ctx.operator();
  const { db } = ctx;
  const [demo] = await db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "demo"));
  foodId = await food("lampinozza");
  const product = async (name: string, brand: string, grams: number) => {
    const [made] = await db
      .insert(s.products)
      .values({ providerId: demo!.id, externalId: `pref-${name}-${grams}`, name, brand, packageLabel: `${grams} g`, netQuantity: String(grams), netUnit: "g", usableQuantity: String(grams), usableUnit: "g", scope: "public" })
      .returning();
    await db.insert(s.productMatches).values({ productId: made!.id, ingredientId: foodId, scope: "public", status: "approved" });
    return made!;
  };
  const [x150, x250, plain] = [await product("Lampinozza X", "Marca X", 150), await product("Lampinozza X", "Marca X", 250), await product("Lampinozza", "Altra", 150)];
  Object.assign(p, { x150: x150.id, x250: x250.id, plain: plain.id });
  const chains = await db.insert(s.retailers).values([{ name: "Catena Uno" }, { name: "Catena Due" }]).returning();
  const store = async (key: keyof typeof at, chain: number, prices: Array<[typeof x150, number]>) => {
    const [st] = await db.insert(s.stores).values({ name: `Negozio ${key}`, retailerId: chains[chain]!.id }).returning();
    const [c] = await db.insert(s.salesContexts).values({ providerId: demo!.id, storeId: st!.id, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "demo" }).returning();
    at[key] = c!.id;
    for (const [prod, priceCents] of prices) {
      await db.insert(s.priceObservations).values({ productId: prod.id, contextId: c!.id, priceCents, usableQuantity: prod.usableQuantity, usableUnit: "g", observedAt: new Date(), observedAtPrecision: "instant", sourceType: "demo", providerId: demo!.id });
    }
  };
  await store("A", 0, [[x150, 340], [plain, 300]]);
  await store("D", 0, [[x250, 500], [plain, 300]]);
  await store("B", 1, [[plain, 310]]);
});
afterAll(async () => ctx?.dispose());

const dish = (c: Client) => recipe(c, input("Pasta e lampinozza", 2, "150 g di lampinozza"));
async function listOf(c: Client, r: RecipeDetail, store: keyof typeof at, path = "/shopping-lists"): Promise<ShoppingList> {
  const res = await c.req("POST", path, { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: at[store] });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as ShoppingList;
}
const seen = (l: ShoppingList) => {
  const product = row(l, "lampinozza").content!.product!;
  return [Object.entries(p).find(([, id]) => id === product.productId)?.[0], product.choice?.outcome ?? null, product.choice?.extraCents ?? null];
};
const url = (l: ShoppingList, end: "product" | "products") => `/shopping-lists/${l.id}/items/${row(l, "lampinozza").id}/${end}`;
async function choose(c: Client, l: ShoppingList, productId: string): Promise<ShoppingList> {
  const res = await c.req("PUT", url(l, "product"), { productId });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as ShoppingList;
}
const offered = async (c: Client, l: ShoppingList) => (await c.req("GET", url(l, "products"))).json as ItemProducts;

describe("«Cambia prodotto» (S5)", () => {
  it("counts at once in the list, then in the chain, by brand elsewhere, and is taken back everywhere", async () => {
    const c = await ctx.account();
    const r = await dish(c);
    const list = await listOf(c, r, "A");
    expect(seen(list)).toEqual(["plain", null, null]);
    const before = await offered(c, list);
    expect(before.chosen).toBeNull();
    expect(before.options.map((o) => [o.productId, o.costCents, o.unitPrice])).toEqual([[p.plain, 300, { cents: 2000, per: "kg" }], [p.x150, 340, { cents: 2267, per: "kg" }]]);
    expect(before.options[0]).not.toHaveProperty("observationId");

    const chosen = await choose(c, list, p.x150);
    expect(seen(chosen)).toEqual(["x150", "product", 40]);
    expect(chosen.totals.knownCents).toBe(340);
    expect(chosen.version).toBeGreaterThan(list.version);
    expect((await offered(c, chosen)).chosen).toEqual({ productId: p.x150, by: null });

    expect(seen(await listOf(c, r, "A"))).toEqual(["x150", "product", 40]);
    const inD = await listOf(c, r, "D");
    expect(seen(inD)).toEqual(["x250", "brand", 200]);
    expect(seen(await listOf(c, r, "B"))).toEqual(["plain", "brand_missing", 0]);
    // Prices everywhere are of what one buys.
    const quote = await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: at.A });
    expect(quote.json.costs.fullPurchase.totalCents).toBe(340);

    // Another product of the chain replaces the first.
    expect(seen(await choose(c, inD, p.plain))).toEqual(["plain", "product", 0]);
    const again = await listOf(c, r, "A");
    expect(seen(again)).toEqual(["plain", "product", 0]);

    const back = await c.req("DELETE", url(again, "product"));
    expect(back.status).toBe(200);
    expect(seen(back.json)).toEqual(["plain", null, null]);
    expect(await ctx.db.select().from(s.productPreferences)).toEqual([]);
  });

  it("another list takes it at its next «Ricalcola», without a change to announce when only the word is new", async () => {
    const c = await ctx.account();
    const r = await dish(c);
    const [first, second] = [await listOf(c, r, "A"), await listOf(c, r, "A")];
    await choose(c, first, p.x150);
    expect(seen(await get(c, second.id))).toEqual(["plain", null, null]);
    const body = { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: at.A };
    const res = await c.req("POST", `/shopping-lists/${second.id}/recalculate`, body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(seen(await apply(c, second, res.json as Recalculation))).toEqual(["x150", "product", 40]);
    // A preview made before a choice can't undo it.
    const stale = (await c.req("POST", `/shopping-lists/${second.id}/recalculate`, body)).json as Recalculation;
    await choose(c, await get(c, second.id), p.plain);
    expect((await c.req("POST", `/shopping-lists/${second.id}/apply-recalculation`, { recalculationId: stale.recalculationId, expectedVersion: stale.baseListVersion })).status).toBe(409);
  });

  it("refuses what is not on the shelf, and a row already in the cart", async () => {
    const c = await ctx.account();
    const list = await listOf(c, await dish(c), "A");
    expect((await c.req("PUT", url(list, "product"), { productId: p.x250 })).status).toBe(422);
    expect((await c.req("PUT", url(list, "product"), { productId: crypto.randomUUID() })).status).toBe(422);
    await ctx.db.update(s.shoppingItems).set({ checked: true }).where(eq(s.shoppingItems.listId, list.id));
    expect((await c.req("GET", url(list, "products"))).status).toBe(422);
    expect((await c.req("PUT", url(list, "product"), { productId: p.x150 })).status).toBe(422);
    expect(await ctx.db.select().from(s.productPreferences).where(eq(s.productPreferences.productId, p.x150))).toEqual([]);
  });

  it("someone else's list answers 404, whatever is asked", async () => {
    const [c, other] = [await ctx.account(), await ctx.account()];
    const list = await listOf(c, await dish(c), "A");
    for (const [method, end] of [["GET", "products"], ["PUT", "product"], ["DELETE", "product"]] as const) {
      expect((await other.req(method, url(list, end), method === "PUT" ? { productId: p.x150 } : undefined)).status).toBe(404);
      expect((await c.req(method, `/shopping-lists/${list.id}/items/${crypto.randomUUID()}/${end}`, method === "PUT" ? { productId: p.x150 } : undefined)).status).toBe(404);
      expect((await c.req(method, `/shopping-lists/${list.id}/items/nope/${end}`, method === "PUT" ? { productId: p.x150 } : undefined)).status).toBe(404);
    }
    // And one's choices are one's own.
    await choose(c, list, p.x150);
    expect(seen(await listOf(other, await dish(other), "A"))).toEqual(["plain", null, null]);
  });
});

describe("two at once, and shared packages", () => {
  it("two lists of one person choosing together: both go through, one choice is left", async () => {
    const c = await ctx.account();
    const r = await dish(c);
    const lists = [await listOf(c, r, "A"), await listOf(c, r, "A"), await listOf(c, r, "A")];
    const answers = await Promise.all(lists.map((l, i) => c.req("PUT", url(l, "product"), { productId: i % 2 ? p.plain : p.x150 })));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    const [me] = await ctx.db.select({ owner: s.shoppingLists.ownerPrincipalId }).from(s.shoppingLists).where(eq(s.shoppingLists.id, lists[0]!.id));
    expect(await ctx.db.select().from(s.productPreferences).where(eq(s.productPreferences.ownerPrincipalId, me!.owner!))).toHaveLength(1);
    const exported = (await c.req("GET", "/me/export")).json as { chosenProducts: unknown[] };
    expect(exported.chosenProducts).toMatchObject([{ ingredient: "lampinozza", retailerName: "Catena Uno" }]);
  });

  it("a package that serves another row too does not change", async () => {
    const c = await ctx.account();
    const list = await listOf(c, await dish(c), "A");
    const { id, content } = row(list, "lampinozza");
    const other = { ...content!, key: "other", product: null, uncertainty: "in_other_package" as const, pantryCheck: { reason: "unknown_quantity" as const, ifBought: { missing: null, product: null, uncertainty: "in_other_package" as const, inPackageOf: content!.key } } };
    await ctx.db.insert(s.shoppingItems).values({ listId: list.id, origin: "recipe", itemKey: other.key, name: "altra", content: other });
    for (const [method, end] of [["GET", "products"], ["PUT", "product"], ["DELETE", "product"]] as const) {
      expect((await c.req(method, `/shopping-lists/${list.id}/items/${id}/${end}`, method === "PUT" ? { productId: p.x150 } : undefined)).status).toBe(422);
    }
  });
});

describe("whose choice it is", () => {
  it("a house has its own: anyone in it changes it, and it says who did", async () => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const r = await dish(h.bianca);
    const mine = await listOf(h.bianca, r, "A");
    await choose(h.bianca, mine, p.x150);
    const ours = await listOf(h.bianca, r, "A", `/houses/${h.house.id}/shopping-lists`);
    // Hers alone does not count for the house.
    expect(seen(ours)).toEqual(["plain", null, null]);
    expect(seen(await choose(h.giulia, ours, p.x150))).toEqual(["x150", "product", 40]);
    expect((await offered(h.bianca, ours)).chosen).toMatchObject({ productId: p.x150, by: { name: "Giulia" } });
    expect(seen((await h.bianca.req("DELETE", url(ours, "product"))).json)).toEqual(["plain", null, null]);
    // And the other way round.
    expect((await offered(h.bianca, mine)).chosen).toEqual({ productId: p.x150, by: null });
    // Who chose leaves: the choice stays, of nobody.
    await choose(h.giulia, ours, p.x150);
    expect((await h.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBeLessThan(300);
    expect((await offered(h.bianca, ours)).chosen).toEqual({ productId: p.x150, by: null });
  });

  it("a list brought into the house, or copied from it, does not say whose the choice was", async () => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const r = await dish(h.bianca);
    const mine = await choose(h.bianca, await listOf(h.bianca, r, "A"), p.x150);
    const moved = await h.bianca.req("POST", `/shopping-lists/${mine.id}/move-to-house`, { houseId: h.house.id });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect(seen(moved.json)).toEqual(["x150", null, null]);
    const ours = await choose(h.giulia, moved.json, p.plain);
    const copy = await h.bianca.req("POST", `/shopping-lists/${ours.id}/copy`, {}, { "idempotency-key": crypto.randomUUID() });
    expect(copy.status, JSON.stringify(copy.json)).toBe(201);
    expect(seen(copy.json)).toEqual(["plain", null, null]);
    expect(seen(await get(h.bianca, ours.id))).toEqual(["plain", "product", 0]);
  });

  it("what stood in for a food says nothing of its brand in a chain that sells the food", async () => {
    const [mince, burger] = [await food("tritozzo"), await food("burgozzo")];
    await ctx.db.execute(sql`update ingredients set attributes = jsonb_build_object('substitutes', jsonb_build_array(jsonb_build_object('key', (select key from ingredients where id = ${burger}), 'ratio', '1'))) where id = ${mince}`);
    const [demo] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "demo"));
    const sell = async (store: keyof typeof at, ingredientId: string, name: string, brand: string, priceCents: number) => {
      const [made] = await ctx.db.insert(s.products).values({ providerId: demo!.id, externalId: `pref-${name}-${brand}`, name, brand, packageLabel: "150 g", netQuantity: "150", netUnit: "g", usableQuantity: "150", usableUnit: "g", scope: "public" }).returning();
      await ctx.db.insert(s.productMatches).values({ productId: made!.id, ingredientId, scope: "public", status: "approved" });
      await ctx.db.insert(s.priceObservations).values({ productId: made!.id, contextId: at[store], priceCents, usableQuantity: "150", usableUnit: "g", observedAt: new Date(), observedAtPrecision: "instant", sourceType: "demo", providerId: demo!.id });
      return made!.id;
    };
    const patty = await sell("A", burger, "Burgozzo", "Marca X", 500);
    await sell("B", mince, "Tritozzo", "Marca X", 900);
    const cheap = await sell("B", mince, "Tritozzo", "Altra", 400);
    const c = await ctx.account();
    const r = await recipe(c, input("Polpette", 2, "150 g di tritozzo"));
    const list = await listOf(c, r, "A");
    const item = row(list, "tritozzo");
    const chosen = await c.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/product`, { productId: patty });
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);
    expect(row(chosen.json as ShoppingList, "tritozzo").content!.product).toMatchObject({ productId: patty, choice: { outcome: "product" } });
    const there = row(await listOf(c, r, "B"), "tritozzo").content!.product!;
    expect(there.productId).toBe(cheap);
    expect(there).not.toHaveProperty("choice");
  });

  it("goes with the account", async () => {
    const c = await ctx.account();
    await choose(c, await listOf(c, await dish(c), "A"), p.x150);
    const count = async () => (await ctx.db.select().from(s.productPreferences)).length;
    const n = await count();
    expect((await c.req("DELETE", "/me/data", { confirm: true })).status).toBeLessThan(300);
    expect(await count()).toBe(n - 1);
  });

  it("follows a food into the one it was merged with, both ways", async () => {
    const c = await ctx.account();
    const r = await dish(c);
    const list = await listOf(c, r, "A");
    await choose(c, list, p.x150);
    const target = await food("ortugozza");
    const seenMerge = await op.req("GET", `/operator/catalog/merges/preview?sourceId=${foodId}&targetId=${target}`);
    const merged = await op.req("POST", "/operator/catalog/merges", { sourceId: foodId, targetId: target, fingerprint: seenMerge.json.fingerprint });
    expect(merged.status, JSON.stringify(merged.json)).toBe(201);
    const after = (await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: at.A })).json as ShoppingList;
    const item = after.items.find((i) => i.content?.product)!;
    expect(item.content!.product).toMatchObject({ productId: p.x150, choice: { outcome: "product" } });
    // The old row still opens, with the choice.
    const opened = await offered(c, await get(c, list.id));
    expect(opened.chosen).toMatchObject({ productId: p.x150 });
    expect(opened.options).toHaveLength(2);
    // Taken back on the new food, and on a row still written with the old one.
    expect((await c.req("PUT", `/shopping-lists/${after.id}/items/${item.id}/product`, { productId: p.plain })).status).toBe(200);
    const old = await c.req("DELETE", url(await get(c, list.id), "product"));
    expect(old.status, JSON.stringify(old.json)).toBe(200);
    const [me] = await ctx.db.select({ owner: s.shoppingLists.ownerPrincipalId }).from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id));
    expect(await ctx.db.select().from(s.productPreferences).where(eq(s.productPreferences.ownerPrincipalId, me!.owner!))).toEqual([]);
  });
});
