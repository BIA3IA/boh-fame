import type { Quote, RecipeDetail, RecipeEstimateResponse, RecipeList, RecipeSearchResponse, RoomCreated, RoomView, SalesContext, ShoppingList, SuggestionsResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, afterAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * A source with `policy.accountOnly` (docs/decisions.md «I prezzi letti dai siti delle catene solo a
 * chi ha un account»): its stores and prices answer only to people with an account, and never in a
 * room. In the registry only Esselunga has it, still off (its own test is in `esselunga.test.ts`): here the
 * synthetic demo source gets it, since it already has stores, products and prices.
 */
const ALFA = DEMO_IDS.contextAlfa;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

const flag = (on: boolean) =>
  ctx.db
    .update(s.priceProviders)
    .set({ policy: on ? sql`${s.priceProviders.policy} || '{"accountOnly": true}'::jsonb` : sql`${s.priceProviders.policy} - 'accountOnly'` })
    .where(eq(s.priceProviders.key, "demo"));
afterEach(() => flag(false));

async function guest(): Promise<Client> {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function carbonara(c: Client): Promise<RecipeDetail> {
  const { items } = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  return (await c.req("GET", `/recipes/${items[0]!.id}`)).json as RecipeDetail;
}

/** Everything a person can ask about the store, with one status or price each. */
async function reads(c: Client, recipe: RecipeDetail) {
  const stores = (await c.req("GET", "/sales-contexts")).json.items as SalesContext[];
  const quote = await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: ALFA });
  const estimates = await c.req("POST", "/recipe-estimates", { recipeIds: [recipe.id], salesContextId: ALFA });
  const search = await c.req("POST", "/recipe-search", { salesContextId: ALFA });
  const { results = [], indicative = [] } = search.json as Partial<RecipeSearchResponse>;
  return {
    listed: stores.some((x) => x.id === ALFA),
    detail: (await c.req("GET", `/sales-contexts/${ALFA}`)).status,
    products: (await c.req("GET", `/products?contextId=${ALFA}`)).status,
    quote: quote.status,
    estimates: estimates.status,
    estimated: (estimates.json as Partial<RecipeEstimateResponse>).items?.[0]?.estimate != null,
    search: search.status,
    searchEstimated: [...results, ...indicative].some((x) => x.evaluation.estimate !== null),
  };
}

const OPEN = { listed: true, detail: 200, products: 200, quote: 201, estimates: 200, estimated: true, search: 200, searchEstimated: true };
const CLOSED = { listed: false, detail: 404, products: 404, quote: 404, estimates: 404, estimated: false, search: 404, searchEstimated: false };

describe("stores and prices for accounts only", () => {
  it("without the flag, a source answers everybody as before", async () => {
    const g = await guest();
    const recipe = await carbonara(g);
    expect(await reads(g, recipe)).toEqual(OPEN);
    const store = (await g.req("GET", `/sales-contexts/${ALFA}`)).json as SalesContext;
    expect(store).not.toHaveProperty("accountOnly");
  });

  it("with it, only an account sees store, products, prices and estimates", async () => {
    const [nobody, g, a, op] = [new Client(ctx.app), await guest(), await ctx.account(), await ctx.operator()];
    const recipe = await carbonara(g);
    await flag(true);

    expect(await reads(g, recipe)).toEqual(CLOSED);
    expect(await reads(a, recipe)).toEqual(OPEN);
    expect(await reads(op, recipe)).toEqual(OPEN);

    // Nobody signed in at all: the routes that need no session.
    const list = await nobody.req("GET", "/sales-contexts");
    expect(list.json.items).toEqual([]);
    expect((await nobody.req("GET", `/sales-contexts/${ALFA}`)).status).toBe(404);
    expect((await nobody.req("GET", `/products?contextId=${ALFA}`)).status).toBe(404);

    // An account's answers are never kept by a cache in between.
    const mine = await a.req("GET", "/sales-contexts");
    expect(mine.headers.get("cache-control")).toBe("private, no-store");
    expect((mine.json.items as SalesContext[]).find((x) => x.id === ALFA)).toMatchObject({ accountOnly: true, coverage: { pricedProducts: expect.any(Number) } });
  });

  it("a price of such a source inside a store of another one is not used for a guest", async () => {
    const [g, a] = [await guest(), await ctx.account()];
    const recipe = await carbonara(g);
    const [ingest] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "ingest"));
    const [demo] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "demo"));
    await ctx.db.update(s.salesContexts).set({ providerId: ingest!.id }).where(eq(s.salesContexts.id, ALFA));
    try {
      await flag(true);
      const priced = async (c: Client) => ((await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: ALFA })).json as Quote).costs.fullPurchase;
      expect((await priced(a)).coveredGroups).toBeGreaterThan(0);
      // Not a cost of 0 €: no known cost.
      expect(await priced(g)).toMatchObject({ totalCents: null, coveredGroups: 0 });
      expect((await g.req("GET", `/products?contextId=${ALFA}`)).json.items).toEqual([]);
    } finally {
      await ctx.db.update(s.salesContexts).set({ providerId: demo!.id }).where(eq(s.salesContexts.id, ALFA));
    }
  });

  it("a shopping list of an account keeps its store and its prices", async () => {
    const a = await ctx.account();
    const recipe = await carbonara(a);
    await flag(true);
    const made = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: ALFA });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = (await a.req("GET", `/shopping-lists/${(made.json as ShoppingList).id}`)).json as ShoppingList;
    expect(list.context).toMatchObject({ salesContextId: ALFA, storeName: expect.any(String) });
  });
});

describe("rooms, where one enters without an account", () => {
  const settings = { people: 2, salesContextId: ALFA };

  it("refuse the store, also from a host with an account", async () => {
    const a = await ctx.account();
    await flag(true);
    const refused = await a.req("POST", "/rooms", { displayName: "Anna", settings });
    expect(refused.status).toBe(422);
    expect(refused.json.error.fieldErrors["settings.salesContextId"]).toHaveLength(1);

    const { room } = (await a.req("POST", "/rooms", { displayName: "Anna" })).json as RoomCreated;
    expect((await a.req("PATCH", `/rooms/${room.id}`, { expectedVersion: room.version, settings })).status).toBe(422);
  });

  it("a room that already had it shows neither its name nor its prices", async () => {
    const [a, g] = [await ctx.account(), await guest()];
    const created = (await a.req("POST", "/rooms", { displayName: "Anna", settings })).json as RoomCreated;
    const id = created.room.id;
    expect((await g.req("POST", "/rooms/join", { token: created.inviteToken, displayName: "Gino" })).status).toBe(200);
    const suggest = async () => ((await a.req("POST", `/rooms/${id}/suggestions`, {})).json as SuggestionsResponse).items;
    const before = await suggest();
    expect(created.room.settings.storeName).toBeTruthy();
    expect(before.some((x) => x.estimateCents !== null)).toBe(true);

    await flag(true);
    for (const c of [a, g]) expect(((await c.req("GET", `/rooms/${id}`)).json as RoomView).settings.storeName).toBeNull();
    // Without the store in the answer, the host can go on saving the other settings.
    const hidden = ((await a.req("GET", `/rooms/${id}`)).json as RoomView);
    expect(hidden.settings.salesContextId).toBeNull();
    const saved = await a.req("PATCH", `/rooms/${id}`, { expectedVersion: hidden.version, settings: { people: 3, salesContextId: hidden.settings.salesContextId } });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);

    const after = await suggest();
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((x) => x.estimateCents === null)).toBe(true);

    const { version } = (await a.req("GET", `/rooms/${id}`)).json as RoomView;
    const round = await a.req("POST", `/rooms/${id}/rounds`, { expectedVersion: version, recipeIds: [after[0]!.recipeId] });
    expect(round.status, JSON.stringify(round.json)).toBe(201);
    const seen = (await g.req("GET", `/rooms/${id}`)).json as RoomView;
    expect(seen.round!.snapshot.storeName).toBeNull();
    const candidate = seen.round!.candidates[0]!;
    expect(candidate).toMatchObject({ estimate: null, quoteId: null });

    // The round goes on to the end: chosen, with a shopping list that has no store.
    for (const c of [a, g]) expect((await c.req("PUT", `/rounds/${seen.round!.id}/votes/${candidate.id}`, { value: "yes", expectedVoteVersion: 0 })).status).toBe(200);
    const last = (await a.req("GET", `/rooms/${id}`)).json as RoomView;
    const chosen = await a.req("POST", `/rooms/${id}/choose`, { roundId: seen.round!.id, candidateId: candidate.id, quoteId: null, expectedVersion: last.version });
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);
  });
});
