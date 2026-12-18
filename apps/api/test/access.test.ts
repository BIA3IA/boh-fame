import type { RecipeDetail, RecipeList, RecipeSearchResponse, RoomView, ShoppingList, SuggestionsResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * What needs an account (docs/decisions.md, «Cosa serve l'account»): pantries,
 * personal lists, private stores and manual prices, own recipes, imports,
 * favorites and cooking history. Everything else, group rooms included, stays
 * open to guests and to visitors without a session.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

const ID = "00000000-0000-4000-8000-00000000abcd";
const today = new Date().toISOString().slice(0, 10);

async function guest() {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function publicRecipe(c: Client): Promise<RecipeDetail> {
  const list = (await c.req("GET", "/recipes?q=carbonara")).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

const ownRecipe = {
  title: "Pasta di casa",
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
  difficulty: "easy",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText("200 g di spaghetti\nsale q.b."),
  steps: parseStepsText("Cuocete la pasta."),
};

async function spaghetti(c: Client): Promise<string> {
  return (await c.req("GET", "/ingredients/suggest?q=spaghetti")).json.items[0].id;
}

/** Start a round in a room with the given recipes, at the room's current version. */
async function startRound(c: Client, roomId: string, recipeIds: string[]) {
  const { version } = (await c.req("GET", `/rooms/${roomId}`)).json as RoomView;
  return c.req("POST", `/rooms/${roomId}/rounds`, { expectedVersion: version, recipeIds });
}

const searchIds = (res: RecipeSearchResponse) => [...res.results, ...res.indicative].map((x) => x.recipe.id);

/** Every endpoint of the account-only features, with a body that would otherwise be read. */
const GATED: Array<[string, string, unknown?]> = [
  // Pantries
  ["GET", "/pantries"],
  ["POST", "/pantries", { name: "Casa" }],
  ["GET", `/pantries/${ID}`],
  ["PATCH", `/pantries/${ID}`, { name: "Casa", expectedVersion: 0 }],
  ["DELETE", `/pantries/${ID}`],
  ["POST", `/pantries/${ID}/lots`, {}],
  ["PATCH", `/pantries/${ID}/lots/${ID}`, {}],
  ["DELETE", `/pantries/${ID}/lots/${ID}`],
  ["POST", `/pantries/${ID}/inventory-events`, {}],
  // Personal shopping lists
  ["GET", "/shopping-lists"],
  ["POST", "/shopping-lists", {}],
  ["GET", `/shopping-lists/${ID}`],
  ["PATCH", `/shopping-lists/${ID}`, {}],
  ["DELETE", `/shopping-lists/${ID}`],
  ["POST", `/shopping-lists/${ID}/items`, {}],
  ["PATCH", `/shopping-lists/${ID}/items/${ID}`, {}],
  ["PUT", `/shopping-lists/${ID}/items/${ID}/check`, { checked: true }],
  ["DELETE", `/shopping-lists/${ID}/items/${ID}`],
  ["POST", `/shopping-lists/${ID}/recalculate`, {}],
  ["POST", `/shopping-lists/${ID}/apply-recalculation`, {}],
  // Private stores and manual prices
  ["POST", "/sales-contexts/manual", {}],
  ["POST", "/price-observations/manual", {}],
  // Own recipes and favorites
  ["GET", "/recipes?mine=true"],
  ["POST", "/recipes", ownRecipe],
  ["POST", `/recipes/${ID}/versions`, {}],
  ["DELETE", `/recipes/${ID}`],
  ["GET", "/favorites"],
  ["PUT", `/favorites/${ID}`],
  ["DELETE", `/favorites/${ID}`],
  // Imports and drafts
  ["GET", "/recipe-imports"],
  ["POST", "/recipe-imports", { urls: ["https://www.giallozafferano.it/ricette/Prova.html"] }],
  ["GET", `/recipe-imports/${ID}`],
  ["POST", `/recipe-imports/${ID}/cancel`, {}],
  ["POST", `/recipe-imports/${ID}/retry`, {}],
  ["GET", `/recipe-drafts/${ID}`],
  ["PATCH", `/recipe-drafts/${ID}`, {}],
  ["POST", `/recipe-drafts/${ID}/commit`, {}],
  // Cooking history ("Sì, ho cucinato")
  ["POST", "/cooking-records/preview", {}],
  ["POST", "/cooking-records", {}],
  ["GET", "/cooking-records"],
  ["PATCH", `/cooking-records/${ID}`, {}],
  ["DELETE", `/cooking-records/${ID}`],
];

describe("account-only features", () => {
  it.each(GATED)("%s %s: 401 without a session, 403 for a guest, both ACCOUNT_REQUIRED", async (method, path, body) => {
    const anon = await new Client(ctx.app).req(method, path, body);
    expect([anon.status, anon.json.error.code]).toEqual([401, "ACCOUNT_REQUIRED"]);
    const asGuest = await (await guest()).req(method, path, body);
    expect([asGuest.status, asGuest.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    expect(asGuest.json.error.message).toMatch(/accedi/);
  });

  it("work for an account, and foreign ids still answer 404", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    expect((await a.req("GET", "/pantries")).status).toBe(200);
    const pantry = await a.req("POST", "/pantries", { name: "Casa" });
    expect(pantry.status).toBe(201);
    expect((await b.req("GET", `/pantries/${pantry.json.id}`)).status).toBe(404);
    expect((await a.req("GET", "/shopping-lists")).status).toBe(200);
    expect((await a.req("GET", "/favorites")).status).toBe(200);
    expect((await a.req("GET", "/recipe-imports")).status).toBe(200);
    expect((await a.req("GET", "/cooking-records")).status).toBe(200);
    const own = await a.req("POST", "/recipes", ownRecipe);
    expect(own.status).toBe(201);
    expect(((await a.req("GET", "/recipes?mine=true")).json as RecipeList).items.map((r) => r.id)).toEqual([own.json.id]);
    expect((await b.req("GET", `/recipes/${own.json.id}`)).status).toBe(404);
    const carbonara = await publicRecipe(a);
    expect((await a.req("PUT", `/favorites/${carbonara.id}`)).status).toBe(204);
    const v = carbonara.shownVersion.id;
    expect((await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: DEMO_IDS.contextAlfa, pantryId: pantry.json.id })).status).toBe(201);
    expect((await a.req("POST", "/recipe-search", { pantryId: pantry.json.id })).status).toBe(200);
    expect((await b.req("POST", "/recipe-search", { pantryId: pantry.json.id })).status).toBe(404);
  });

  it("another account's lists, imports, drafts, cooking records and private stores answer 404", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const v = (await publicRecipe(a)).shownVersion.id;

    const list = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: v }] });
    expect(list.status).toBe(201);
    const listId = list.json.id as string;
    expect((await b.req("GET", `/shopping-lists/${listId}`)).status).toBe(404);
    expect((await b.req("POST", `/shopping-lists/${listId}/items`, { name: "Pane" })).status).toBe(404);
    expect((await b.req("DELETE", `/shopping-lists/${listId}`)).status).toBe(404);
    expect(((await b.req("GET", "/shopping-lists")).json.items as Array<{ id: string }>).map((l) => l.id)).not.toContain(listId);
    expect((await a.req("GET", `/shopping-lists/${listId}`)).json.items.length).toBeGreaterThan(0);

    // An import batch stays queued here (no worker runs in this file).
    const batch = await a.req("POST", "/recipe-imports", { urls: ["https://www.giallozafferano.it/ricette/Prova.html"] });
    expect(batch.status).toBe(202);
    expect((await b.req("GET", `/recipe-imports/${batch.json.id}`)).status).toBe(404);
    expect((await b.req("POST", `/recipe-imports/${batch.json.id}/cancel`, {})).status).toBe(404);
    expect((await a.req("GET", `/recipe-imports/${batch.json.id}`)).status).toBe(200);

    // A draft as the import worker would leave it.
    const me = (await a.req("GET", "/me")).json;
    const [source] = await ctx.db.select({ id: s.recipeSources.id }).from(s.recipeSources).where(eq(s.recipeSources.key, "own"));
    const [draft] = await ctx.db
      .insert(s.recipeDrafts)
      .values({ ownerPrincipalId: me.principalId, sourceId: source!.id, canonicalUrl: "https://example.org/pasta", extracted: {}, recipe: ownRecipe, sourceContentHash: "test" })
      .returning({ id: s.recipeDrafts.id, version: s.recipeDrafts.version });
    expect((await a.req("GET", `/recipe-drafts/${draft!.id}`)).status).toBe(200);
    expect((await b.req("GET", `/recipe-drafts/${draft!.id}`)).status).toBe(404);
    expect((await b.req("PATCH", `/recipe-drafts/${draft!.id}`, { expectedVersion: draft!.version, recipe: ownRecipe })).status).toBe(404);
    expect((await b.req("POST", `/recipe-drafts/${draft!.id}/commit`, { expectedVersion: draft!.version, recipe: ownRecipe })).status).toBe(404);

    const cooked = await a.req("POST", "/cooking-records", { operationId: "access-foreign-1", recipeVersionId: v, feedback: "again" });
    expect(cooked.status).toBe(201);
    const record = cooked.json.record as { id: string; version: number };
    expect((await b.req("PATCH", `/cooking-records/${record.id}`, { expectedVersion: record.version, feedback: "meh" })).status).toBe(404);
    expect((await b.req("DELETE", `/cooking-records/${record.id}`)).status).toBe(404);
    expect(((await b.req("GET", "/cooking-records")).json.items as Array<{ id: string }>).map((r) => r.id)).not.toContain(record.id);

    const priced = await a.req("POST", "/price-observations/manual", {
      newContext: { storeName: "Alimentari di A", city: "Milano", postalCode: "20121" },
      newProduct: { ingredientId: await spaghetti(a), name: "Spaghetti di A", brand: null, packageQuantity: { value: "500", unit: "g" } },
      priceCents: 120,
      observedOn: today,
    });
    expect(priced.status).toBe(201);
    const contextId = priced.json.context.id as string;
    expect((await b.req("GET", `/sales-contexts/${contextId}`)).status).toBe(404);
    expect((await b.req("GET", `/products?contextId=${contextId}`)).status).toBe(404);
    expect((await b.req("POST", "/price-observations/manual", { contextId, productId: priced.json.product.id, priceCents: 1, observedOn: today })).status).toBe(404);
    expect((await b.req("POST", "/recipe-search", { salesContextId: contextId })).status).toBe(404);
    expect((await b.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: contextId })).status).toBe(404);
    expect((await a.req("GET", `/sales-contexts/${contextId}`)).status).toBe(200);
  });
});

describe("open to everybody", () => {
  it("catalog, recipe pages, stores, prices and search work without a session and for a guest", async () => {
    for (const c of [new Client(ctx.app), await guest()]) {
      const carbonara = await publicRecipe(c);
      expect(carbonara.title).toMatch(/arbonara/);
      expect((await c.req("GET", "/meta")).status).toBe(200);
      expect((await c.req("GET", "/sources")).status).toBe(200);
      expect((await c.req("GET", "/ingredients/basics")).status).toBe(200);
      expect((await c.req("GET", "/ingredients/suggest?q=pomod")).status).toBe(200);
      expect((await c.req("GET", "/recipe-imports/selections")).status).toBe(200);
      expect((await c.req("GET", "/sales-contexts")).status).toBe(200);
      expect((await c.req("GET", `/sales-contexts/${DEMO_IDS.contextAlfa}`)).status).toBe(200);
      expect((await c.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}`)).status).toBe(200);
      const search = await c.req("POST", "/recipe-search", { people: 2, salesContextId: DEMO_IDS.contextAlfa, budget: { amountCents: 2000, mode: "total", basis: "missing_purchase", strict: false } });
      expect(search.status).toBe(200);
      expect((await c.req("POST", "/recipe-estimates", { recipeIds: [carbonara.id], salesContextId: DEMO_IDS.contextAlfa })).status).toBe(200);
    }
  });

  it("a guest gets cost panels with public stores, and keeps cooking progress; quotes with a pantry need an account", async () => {
    const g = await guest();
    const v = (await publicRecipe(g)).shownVersion.id;
    const quote = await g.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: DEMO_IDS.contextAlfa });
    expect(quote.status).toBe(201);
    expect((await g.req("GET", `/quotes/${quote.json.quoteId}`)).status).toBe(200);
    const withPantry = await g.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: DEMO_IDS.contextAlfa, pantryId: ID });
    expect([withPantry.status, withPantry.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    expect((await g.req("PUT", `/cooking-progress/${v}`, { stepIndex: 2, timers: [] })).status).toBe(200);
    expect((await g.req("GET", `/cooking-progress/${v}`)).json.stepIndex).toBe(2);
    // Without any session a quote still needs one (the site creates a guest first).
    expect((await new Client(ctx.app).req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: DEMO_IDS.contextAlfa })).status).toBe(401);
  });

  it("group rooms: guests create, join and set their constraints; only pantry sharing, own recipes and copying the list need an account", async () => {
    const host = await guest();
    const member = await guest();
    const created = await host.req("POST", "/rooms", { displayName: "Anna", settings: { salesContextId: DEMO_IDS.contextAlfa } });
    expect(created.status).toBe(201);
    const id = created.json.room.id as string;
    expect((await member.req("POST", "/rooms/join", { token: created.json.inviteToken, displayName: "Bruno" })).status).toBe(200);
    expect((await member.req("PUT", `/rooms/${id}/me/constraints`, { constraints: { diet: "vegetariano", excludedIngredientIds: [] } })).status).toBe(200);

    const shared = await member.req("PUT", `/rooms/${id}/me/shared-items`, { pantryId: ID, lotIds: [] });
    expect([shared.status, shared.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    const share = await member.req("POST", `/rooms/${id}/recipes`, { recipeId: ID });
    expect([share.status, share.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    const copy = await member.req("POST", `/rooms/${id}/list/copy`);
    expect([copy.status, copy.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
    expect((await new Client(ctx.app).req("POST", `/rooms/${id}/list/copy`)).status).toBe(401);
  });
});

describe("a guest's data from before accounts were required", () => {
  it("stays in the database, hidden until sign-in; export still includes it", async () => {
    let recipeId = "";
    let versionId = "";
    let contextId = "";
    const { c } = await ctx.legacyGuest(async (g) => {
      await g.req("POST", "/pantries", { name: "Casa di prima" });
      const created = (await g.req("POST", "/recipes", ownRecipe)).json;
      recipeId = created.id;
      versionId = created.shownVersion.id;
      const priced = await g.req("POST", "/price-observations/manual", {
        newContext: { storeName: "Alimentari di prima", city: "Milano", postalCode: "20121" },
        newProduct: { ingredientId: (await g.req("GET", "/ingredients/suggest?q=spaghetti")).json.items[0].id, name: "Spaghetti", brand: null, packageQuantity: { value: "500", unit: "g" } },
        priceCents: 99,
        observedOn: new Date().toISOString().slice(0, 10),
      });
      contextId = priced.json.context.id;
    });

    // Their own recipe and store say "sign in" instead of pretending they are gone.
    expect((await c.req("GET", `/recipes/${recipeId}`)).json.error.code).toBe("ACCOUNT_REQUIRED");
    expect(JSON.stringify((await c.req("GET", "/recipes?q=casa")).json.items)).not.toContain(recipeId);
    expect(((await c.req("GET", "/sales-contexts")).json.items as Array<{ id: string }>).map((x) => x.id)).not.toContain(contextId);
    expect((await c.req("GET", `/sales-contexts/${contextId}`)).json.error.code).toBe("ACCOUNT_REQUIRED");
    expect((await c.req("POST", "/recipe-search", { salesContextId: contextId })).json.error.code).toBe("ACCOUNT_REQUIRED");
    const v = (await publicRecipe(c)).shownVersion.id;
    expect((await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: v }], salesContextId: contextId })).json.error.code).toBe("ACCOUNT_REQUIRED");
    // Cooking mode does not open it either.
    expect((await c.req("GET", `/cooking-progress/${versionId}`)).status).toBe(404);
    expect((await c.req("PUT", `/cooking-progress/${versionId}`, { stepIndex: 1, timers: [] })).status).toBe(404);
    // Somebody else still gets a plain 404.
    expect((await (await guest()).req("GET", `/recipes/${recipeId}`)).status).toBe(404);
    expect((await (await guest()).req("GET", `/sales-contexts/${contextId}`)).status).toBe(404);

    const exported = (await c.req("GET", "/me/export")).json;
    expect(exported.pantries.map((p: { name: string }) => p.name)).toEqual(["Casa di prima"]);
  });

  it("their own recipe is not in recipe search", async () => {
    let recipeId = "";
    const { c } = await ctx.legacyGuest(async (g) => {
      recipeId = (await g.req("POST", "/recipes", ownRecipe)).json.id;
      // With the account it is there: the check below is not vacuous.
      expect(searchIds((await g.req("POST", "/recipe-search", { query: "Pasta di casa" })).json)).toContain(recipeId);
    });
    const res = (await c.req("POST", "/recipe-search", { query: "Pasta di casa" })).json as RecipeSearchResponse;
    expect(searchIds(res)).not.toContain(recipeId);
    expect(res.candidateCount).toBe(0);
  });

  it("does not reach the rooms they host: no own recipe in suggestions or rounds, no manual price, no private store", async () => {
    // What a guest host gets from the public demo store for a fully priced recipe, and a product it buys.
    const ref = await guest();
    const refRoom = (await ref.req("POST", "/rooms", { displayName: "Rita", settings: { people: 2, salesContextId: DEMO_IDS.contextAlfa } })).json.room.id as string;
    const priced = ((await ref.req("POST", `/rooms/${refRoom}/suggestions`, {})).json as SuggestionsResponse).items.find((x) => x.estimateCents !== null)!;
    const dish = { id: priced.recipeId! };
    const refRound = await startRound(ref, refRoom, [dish.id]);
    expect(refRound.status).toBe(201);
    const refCandidate = (refRound.json as RoomView).round!.candidates[0]!;
    const publicCents = refCandidate.estimate!.totalCents;
    expect(publicCents).not.toBeNull();
    const [refQuote] = await ctx.db.select({ out: s.quotes.outputSnapshot }).from(s.quotes).where(eq(s.quotes.id, refCandidate.quoteId!));
    const lines = (refQuote!.out as { purchaseLines: Array<{ productId: string; metric: string; costCents: number | null }> }).purchaseLines;
    const productId = lines.find((l) => l.metric === "missing_purchase" && (l.costCents ?? 0) > 1)!.productId;

    let recipeId = "";
    let roomId = "";
    let privateRoomId = "";
    let oldRound: NonNullable<RoomView["round"]> | null = null;
    const { c: host } = await ctx.legacyGuest(async (g) => {
      recipeId = (await g.req("POST", "/recipes", ownRecipe)).json.id;
      // A 1-cent shelf price in the public store, and a private store of their own.
      expect((await g.req("POST", "/price-observations/manual", { contextId: DEMO_IDS.contextAlfa, productId, priceCents: 1, observedOn: today })).status).toBe(201);
      // A shelf price counts from the start of its day; the demo prices are seeded "now", so move it after them.
      const me = (await g.req("GET", "/me")).json;
      await ctx.db.execute(sql`update price_observations set observed_at = now() + interval '1 minute' where owner_principal_id = ${me.principalId}`);
      const priv = await g.req("POST", "/price-observations/manual", {
        newContext: { storeName: "Bottega di prima", city: "Milano", postalCode: "20121" },
        newProduct: { ingredientId: await spaghetti(g), name: "Spaghetti di prima", brand: null, packageQuantity: { value: "500", unit: "g" } },
        priceCents: 99,
        observedOn: today,
      });
      expect(priv.status).toBe(201);
      roomId = (await g.req("POST", "/rooms", { displayName: "Gina", settings: { people: 2, salesContextId: DEMO_IDS.contextAlfa } })).json.room.id;
      privateRoomId = (await g.req("POST", "/rooms", { displayName: "Gina", settings: { people: 2, salesContextId: priv.json.context.id } })).json.room.id;
      expect((await g.req("GET", `/rooms/${privateRoomId}`)).json.settings.storeName).toBe("Bottega di prima");
      // A round started with the private store, to be chosen after accounts are required.
      const started = await startRound(g, privateRoomId, [dish.id]);
      expect(started.status).toBe(201);
      oldRound = (started.json as RoomView).round!;
      expect(oldRound.candidates[0]!.quoteId).not.toBeNull();
      // With the account, both count: the checks below are not vacuous.
      const sugg = (await g.req("POST", `/rooms/${roomId}/suggestions`, { query: "Pasta di casa" })).json as SuggestionsResponse;
      expect(sugg.items.map((x) => x.recipeId)).toContain(recipeId);
      const round = await startRound(g, roomId, [dish.id]);
      expect(round.status).toBe(201);
      expect((round.json as RoomView).round!.candidates[0]!.estimate!.totalCents).toBeLessThan(publicCents!);
    });

    // As a guest again: their recipe is neither suggested nor accepted as a candidate.
    const sugg = (await host.req("POST", `/rooms/${roomId}/suggestions`, { query: "Pasta di casa" })).json as SuggestionsResponse;
    expect(sugg.items.map((x) => x.recipeId)).not.toContain(recipeId);
    expect((await startRound(host, roomId, [recipeId])).status).toBe(404);
    // Their 1-cent price no longer moves the estimate: it matches any other guest host's.
    const round = await startRound(host, roomId, [dish.id]);
    expect(round.status).toBe(201);
    expect((round.json as RoomView).round!.candidates[0]!.estimate!.totalCents).toBe(publicCents);
    const suggested = ((await host.req("POST", `/rooms/${roomId}/suggestions`, { query: priced.title })).json as SuggestionsResponse).items.find((x) => x.recipeId === dish.id);
    expect(suggested?.estimateCents).toBe(publicCents);

    // A round frozen with that store cannot be chosen any more: it asks for a new round.
    const oldCand = oldRound!.candidates[0]!;
    expect((await host.req("PUT", `/rounds/${oldRound!.id}/votes/${oldCand.id}`, { value: "yes", expectedVoteVersion: 0 })).status).toBe(200);
    const before = (await host.req("GET", `/rooms/${privateRoomId}`)).json as RoomView;
    const stale = await host.req("POST", `/rooms/${privateRoomId}/choose`, { roundId: oldRound!.id, candidateId: oldCand.id, quoteId: oldCand.quoteId, expectedVersion: before.version });
    expect([stale.status, stale.json.error.message]).toEqual([422, expect.stringMatching(/nuovo round/)]);

    // Their private store counts as no store: no name, no prices, rounds still start.
    const view = (await host.req("GET", `/rooms/${privateRoomId}`)).json as RoomView;
    expect([view.settings.salesContextId, view.settings.storeName]).toEqual([null, null]);
    const unpriced = (await host.req("POST", `/rooms/${privateRoomId}/suggestions`, {})).json as SuggestionsResponse;
    expect(unpriced.items.length).toBeGreaterThan(0);
    expect(unpriced.items.every((x) => x.estimateCents === null)).toBe(true);
    const privateRound = await startRound(host, privateRoomId, [dish.id]);
    expect(privateRound.status).toBe(201);
    const r = (privateRound.json as RoomView).round!;
    expect(r.candidates[0]!.estimate).toBeNull();
    expect(r.snapshot.storeName).toBeNull();
    // The room's list is priced without it too.
    const cand = r.candidates[0]!;
    expect((await host.req("PUT", `/rounds/${r.id}/votes/${cand.id}`, { value: "yes", expectedVoteVersion: 0 })).status).toBe(200);
    const { version } = (await host.req("GET", `/rooms/${privateRoomId}`)).json as RoomView;
    expect((await host.req("POST", `/rooms/${privateRoomId}/choose`, { roundId: r.id, candidateId: cand.id, quoteId: null, expectedVersion: version })).status).toBe(200);
    const list = (await host.req("GET", `/rooms/${privateRoomId}/list`)).json as ShoppingList;
    expect([list.context.salesContextId, list.context.storeName]).toEqual([null, null]);
  });
});
