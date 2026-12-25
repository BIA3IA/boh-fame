import type { RecipeDetail, RecipeList } from "@boh/contracts";
import { DEMO_IDS } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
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
  ["GET", `/shopping-lists/${ID}/items/${ID}/products`],
  ["PUT", `/shopping-lists/${ID}/items/${ID}/product`, { productId: ID }],
  ["DELETE", `/shopping-lists/${ID}/items/${ID}/product`],
  ["DELETE", `/shopping-lists/${ID}/items/${ID}`],
  ["POST", `/shopping-lists/${ID}/recalculate`, {}],
  ["POST", `/shopping-lists/${ID}/apply-recalculation`, {}],
  ["POST", `/shopping-lists/${ID}/recalculate-from-calendar`],
  // Private stores and manual prices
  ["POST", "/sales-contexts/manual", {}],
  ["GET", "/me/loyalty-cards"],
  ["PUT", `/sales-contexts/${ID}/loyalty-card`, { has: true }],
  ["PUT", "/me/two-stores", { enabled: false, minSavingCents: 500, maxDistanceMeters: 1000 }],
  ["POST", "/price-observations/manual", {}],
  // Own recipes and favorites
  ["GET", "/recipes?mine=true"],
  ["POST", "/recipes", ownRecipe],
  ["POST", `/recipes/${ID}/versions`, {}],
  ["PUT", `/recipes/${ID}/visibility`, { expectedVersion: 0, visibility: "public" }],
  ["PUT", `/recipes/${ID}/lines/${ID}/review`, { ingredientId: null }],
  ["PUT", `/recipes/${ID}/lines/${ID}/correction`, { ingredientId: ID }],
  ["DELETE", `/recipes/${ID}/lines/${ID}/correction`],
  ["POST", "/ingredients/proposals", { name: "fregola" }],
  ["GET", "/ingredients/own"],
  ["PUT", "/ingredients/own/duplicates", { aId: ID, bId: ID, decision: "distinct" }],
  ["GET", "/ingredients/own/merges"],
  ["GET", `/ingredients/own/merges/preview?sourceId=${ID}&targetId=${ID}`],
  ["POST", "/ingredients/own/merges", {}],
  ["GET", `/ingredients/own/merges/${ID}/undo`],
  ["POST", `/ingredients/own/merges/${ID}/undo`, {}],
  ["DELETE", `/recipes/${ID}`],
  ["GET", "/favorites"],
  ["PUT", `/favorites/${ID}`],
  ["DELETE", `/favorites/${ID}`],
  // Imports and drafts
  ["GET", "/recipe-imports"],
  ["GET", "/recipe-imports/recipes"],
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
  // The calendar (docs/algoritmi/calendario.md §12, A.2): before any id is looked at
  ["GET", "/calendars"],
  ["PATCH", `/calendars/${ID}`, { expectedVersion: 0, pinnedSlots: [] }],
  ["GET", `/calendars/${ID}/days?from=2026-12-21&to=2026-12-27`],
  ["GET", `/calendars/${ID}/shopping-list/preview?from=2026-12-21&to=2026-12-27`],
  ["POST", `/calendars/${ID}/shopping-list`, { from: "2026-12-21", to: "2026-12-27" }],
  ["POST", `/calendars/${ID}/suggestions`, { date: "2026-12-21", slot: "dinner" }],
  ["POST", `/calendars/${ID}/meals`, { kind: "free", date: "2026-12-21", slot: "lunch", text: "pizza" }],
  ["PATCH", `/meals/${ID}`, { expectedVersion: 0, note: "x" }],
  ["POST", "/meals/swap", {}],
  ["POST", `/meals/${ID}/copy`, {}],
  ["DELETE", `/meals/${ID}?expectedVersion=0`],
  ["POST", `/meals/${ID}/restore`],
  ["POST", `/meals/${ID}/options`, { option: { kind: "free", text: "pizza" } }],
  ["DELETE", `/meals/${ID}/options/${ID}`],
  ["POST", `/meals/${ID}/options/${ID}/restore`],
  ["PUT", `/meals/${ID}/options/${ID}/vote`, { approve: true }],
  ["POST", `/meals/${ID}/alternatives`, { expectedVersion: 0, option: { kind: "free", text: "pizza" } }],
  ["POST", `/meals/${ID}/decision`, { optionId: ID, expectedRound: 1 }],
  ["DELETE", `/meals/${ID}/decision?round=1&decidedVersion=1`],
  ["GET", `/meals/${ID}/options/history`],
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
});

const OPERATOR_ONLY: Array<[string, string, unknown?]> = [
  ["GET", "/operator/catalog/queue"],
  ["POST", "/operator/catalog/aliases", { alias: "zuchine", ingredientId: ID, kind: "refuso" }],
  ["POST", `/operator/catalog/ingredients/${ID}/approve`, {}],
  ["POST", `/operator/catalog/ingredients/${ID}/reject`, {}],
  ["PUT", `/operator/catalog/corrections/${ID}`, { decision: "reject" }],
  ["PUT", `/operator/catalog/curated-lines/${ID}/review`, { ingredientId: null }],
];

describe("operator-only catalogue routes", () => {
  it.each(OPERATOR_ONLY)("%s %s: 401 without session, 403 for guest and account", async (method, path, body) => {
    const anon = await new Client(ctx.app).req(method, path, body);
    expect([anon.status, anon.json.error.code]).toEqual([401, "SESSION_REQUIRED"]);

    const asGuest = await (await guest()).req(method, path, body);
    expect([asGuest.status, asGuest.json.error.code]).toEqual([403, "FORBIDDEN"]);

    const asAccount = await (await ctx.account()).req(method, path, body);
    expect([asAccount.status, asAccount.json.error.code]).toEqual([403, "FORBIDDEN"]);
  });

  it("allows operator on queue and keeps normal account features working for operators", async () => {
    const op = await ctx.operator();
    expect((await op.req("GET", "/operator/catalog/queue")).status).toBe(200);
    expect((await op.req("GET", "/pantries")).status).toBe(200);
    expect((await op.req("GET", "/me/dietary")).status).toBe(200);
  });
});

describe("operator account capabilities", () => {
  it("uses its private sales context for quotes and rooms, shares own recipes and lends taste", async () => {
    const op = await ctx.operator();
    const other = await ctx.account();
    const priced = await op.req("POST", "/price-observations/manual", {
      newContext: { storeName: "Negozio operatrice", city: "Milano", postalCode: "20121" },
      newProduct: { ingredientId: (await op.req("GET", "/ingredients/suggest?q=spaghetti")).json.items[0].id,
        name: "Spaghetti", brand: null, packageQuantity: { value: "500", unit: "g" } },
      priceCents: 99, observedOn: new Date().toISOString().slice(0, 10),
    });
    expect(priced.status).toBe(201);
    const contextId = priced.json.context.id;
    const recipe = await op.req("POST", "/recipes", ownRecipe);
    expect(recipe.status).toBe(201);
    const quote = { recipes: [{ recipeVersionId: recipe.json.shownVersion.id }], salesContextId: contextId };
    expect((await op.req("POST", "/quotes", quote)).status).toBe(201);
    expect((await other.req("POST", "/quotes", quote)).status).toBe(404);
    const created = await op.req("POST", "/rooms", { displayName: "Operatrice", settings: { salesContextId: contextId } });
    expect(created.status).toBe(201);
    const roomId = created.json.room.id;
    const round = await op.req("POST", `/rooms/${roomId}/rounds`, {
      expectedVersion: (await op.req("GET", `/rooms/${roomId}`)).json.version, recipeIds: [recipe.json.id],
    });
    expect(round.status, JSON.stringify(round.json)).toBe(201);
    expect((await op.req("POST", `/rooms/${roomId}/recipes`, { recipeId: recipe.json.id })).status).toBe(201);
    const host = await other.req("POST", "/rooms", { displayName: "Ospitante" });
    const joined = await op.req("POST", "/rooms/join", { token: host.json.inviteToken, displayName: "Operatrice", useTaste: true });
    expect(joined.status).toBe(200);
    expect(joined.json.me.useTaste).toBe(true);
  });
});
