import { randomUUID } from "node:crypto";
import type { ShoppingList, StoreComparison } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { get, input, recipe, row } from "./week.ts";

/** «Altri negozi» (docs/algoritmi/spesa.md §7.1, S6). Spaghetti are cheaper at Beta, which has no price for saffron. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

async function listOf(c: Client, ingredients: string, salesContextId: string | null): Promise<ShoppingList> {
  const r = await recipe(c, input("Cena da confrontare", 2, ingredients));
  const made = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], ...(salesContextId ? { salesContextId } : {}) });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json as ShoppingList;
}
async function stores(c: Client, id: string): Promise<StoreComparison> {
  const res = await c.req("GET", `/shopping-lists/${id}/stores`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as StoreComparison;
}
const short = (x: StoreComparison) => x.stores.map((t) => [t.context.id === DEMO_IDS.contextAlfa ? "alfa" : t.context.id === DEMO_IDS.contextBeta ? "beta" : "?", t.current, t.rows, t.unpricedRows]);

describe("the list in other stores (S6)", () => {
  it("a store with every price comes before a cheaper one with a hole, and nothing of the list changes", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti\n0,1 g di zafferano", DEMO_IDS.contextBeta);
    const before = await get(a, list.id);
    const seen = await stores(a, list.id);
    expect(short(seen)).toEqual([["alfa", false, 2, 0], ["beta", true, 2, 1]]);
    // The store of the list says what the list says.
    expect(seen.stores[1]!.estimatedCents).toBe(before.totals.estimatedCents);
    expect(await get(a, list.id)).toEqual(before);
  });

  it("what is ticked is not counted; with nothing left there is nothing to compare", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti\n0,1 g di zafferano", DEMO_IDS.contextBeta);
    const tick = async (name: string) => {
      const item = row(await get(a, list.id), name);
      const res = await a.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/check`, { checked: true, expectedCheckVersion: item.checkVersion, operationId: randomUUID() });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    };
    await tick("zafferano");
    const seen = await stores(a, list.id);
    expect(seen.stores.map((x) => [x.rows, x.unpricedRows])).toEqual([[1, 0], [1, 0]]);
    expect(seen.stores[0]!.estimatedCents!).toBeLessThanOrEqual(seen.stores[1]!.estimatedCents!);
    await tick("spaghetti");
    expect(await stores(a, list.id)).toMatchObject({ stores: [], toCheck: 0, split: null, elsewhere: [] });
  });

  it("each store with its own card, and a list with no store too", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti", null);
    const beta = async () => (await stores(a, list.id)).stores.find((x) => x.context.id === DEMO_IDS.contextBeta)!;
    expect(await beta()).toMatchObject({ current: false, estimatedCents: 109 });
    await a.req("PUT", `/sales-contexts/${DEMO_IDS.contextBeta}/loyalty-card`, { has: true });
    expect(await beta()).toMatchObject({ estimatedCents: 87 });
  });

  it("an online store comes after, however cheap", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti", DEMO_IDS.contextAlfa);
    await ctx.db.update(s.salesContexts).set({ channel: "online", fulfillment: "delivery" }).where(eq(s.salesContexts.id, DEMO_IDS.contextBeta));
    try {
      const seen = await stores(a, list.id);
      expect(short(seen).map((x) => x[0])).toEqual(["alfa", "beta"]);
    } finally {
      await ctx.db.update(s.salesContexts).set({ channel: "physical", fulfillment: "in_store" }).where(eq(s.salesContexts.id, DEMO_IDS.contextBeta));
    }
  });

  it("two stores, when the person asks for so little: what to buy where, and how far (S7)", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti\n0,1 g di zafferano", DEMO_IDS.contextBeta);
    const seen = await stores(a, list.id);
    // 10 cents are not worth a second shop.
    expect(seen).toMatchObject({ split: null, twoStores: { enabled: true, minSavingCents: 500, maxDistanceMeters: 1000 } });
    expect(seen.stores.map((x) => x.distanceMeters)).toEqual([600, null]);
    const alfa = seen.stores[0]!;
    expect(seen.elsewhere).toEqual([{ name: expect.stringMatching(/zafferano/i), contextId: DEMO_IDS.contextAlfa, estimatedCents: alfa.estimatedCents! - 119, exact: true }]);

    const save = (body: unknown) => a.req("PUT", "/me/two-stores", body);
    expect((await save({ enabled: true, minSavingCents: -1, maxDistanceMeters: 1000 })).status).toBe(422);
    expect((await save({ enabled: true, minSavingCents: 0, maxDistanceMeters: 1000 })).status).toBe(200);
    const split = (await stores(a, list.id)).split!;
    expect(split).toMatchObject({ savingCents: 10, distanceMeters: 600, bestContextId: DEMO_IDS.contextAlfa });
    expect(split.parts.map((p) => [p.contextId, p.totalCents, p.rows.length])).toEqual([[DEMO_IDS.contextAlfa, alfa.estimatedCents! - 119, 1], [DEMO_IDS.contextBeta, 109, 1]]);

    await save({ enabled: true, minSavingCents: 0, maxDistanceMeters: 500 });
    expect((await stores(a, list.id)).split).toBeNull();
    await save({ enabled: false, minSavingCents: 0, maxDistanceMeters: 1000 });
    expect(await stores(a, list.id)).toMatchObject({ split: null, twoStores: { enabled: false } });
    // Somebody else's choice is their own.
    const b = await ctx.operator();
    expect((await stores(b, (await listOf(b, "200 g di spaghetti", DEMO_IDS.contextBeta)).id)).twoStores).toEqual({ enabled: true, minSavingCents: 500, maxDistanceMeters: 1000 });
  });

  it("is only of who sees the list", async () => {
    const a = await ctx.operator();
    const list = await listOf(a, "200 g di spaghetti", DEMO_IDS.contextAlfa);
    expect((await (await ctx.operator()).req("GET", `/shopping-lists/${list.id}/stores`)).status).toBe(404);
    expect((await a.req("GET", "/shopping-lists/boh/stores")).status).toBe(404);
    expect((await new Client(ctx.app).req("GET", `/shopping-lists/${list.id}/stores`)).status).toBe(401);
  });
});
