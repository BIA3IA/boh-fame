import type { RecipeDetail, RecipeList, RecipeSearchResponse, RecipeStatus, RoomCreated, SuggestionsResponse, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Only ready recipes are proposed (docs/algoritmi/consigli.md §4, filter 2), through the real
 * routes: Sorprendimi, «Altre idee», the home, the wheel and the rooms' suggestions never bring
 * a draft, a recipe to review or an archived one, the account's own included, not even to fill a
 * page the ready ones leave short. The catalogue still lists them to their owner.
 *
 * The catalogue is kept small on purpose: four public sample recipes stay ready (the others are
 * archived, out of everybody's sight already), so every page has room the drafts could fill.
 */

// 19/12/2026 at 20:00 in Rome: Natale is near.
let now = new Date("2026-12-19T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let publicReady: string[] = [];
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
  const sample = await ctx.db.select({ id: s.recipes.id }).from(s.recipes).where(isNull(s.recipes.ownerPrincipalId)).orderBy(s.recipes.id);
  expect(sample.length).toBeGreaterThan(8);
  publicReady = sample.slice(0, 4).map((r) => r.id);
  await ctx.db
    .update(s.recipes)
    .set({ status: "archived" })
    .where(and(isNull(s.recipes.ownerPrincipalId), notInArray(s.recipes.id, publicReady)));
});
afterAll(async () => ctx?.dispose());

const recipe = (title: string, ingredients = "200 g di spaghetti\nsale q.b.") => ({
  title,
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
  difficulty: "easy",
  categories: ["primi"],
  // Christmas is near: without the filter, the home would push them ×3.
  occasions: ["natale"],
  attributes: [],
  ingredients: parseIngredientsText(ingredients),
  steps: parseStepsText("Cuocete la pasta."),
});

const NOT_READY = ["draft", "needs_review", "archived"] as const satisfies readonly RecipeStatus[];

/** An account with one ready recipe of its own and one for each status that is not ready, all saved as favourites. */
async function owner() {
  const c = await ctx.account();
  const create = async (title: string, status: RecipeStatus) => {
    const res = await c.req("POST", "/recipes", recipe(title));
    expect(res.status).toBe(201);
    const id = (res.json as RecipeDetail).id;
    await ctx.db.update(s.recipes).set({ status }).where(eq(s.recipes.id, id));
    expect((await c.req("PUT", `/favorites/${id}`)).status).toBe(204);
    return id;
  };
  const ready = await create("Provaccia pronta", "ready");
  const hidden: string[] = [];
  for (const status of NOT_READY) hidden.push(await create(`Provaccia ${status}`, status));
  return { c, ready, hidden, all: [...publicReady, ready] };
}

const search = async (c: Client, body: Record<string, unknown>) => {
  const res = await c.req("POST", "/recipe-search", { mode: "quick", limit: 12, ...body });
  expect(res.status).toBe(200);
  return res.json as RecipeSearchResponse;
};
const sorted = (list: ReadonlyArray<string | null>) => [...list].sort();

describe("only ready recipes are proposed", () => {
  it("the catalogue still lists the owner's drafts, with their status", async () => {
    const { c, hidden } = await owner();
    const list = (await c.req("GET", "/recipes?q=Provaccia")).json as RecipeList;
    expect(list.items.map((r) => r.status).sort()).toEqual(["archived", "draft", "needs_review", "ready"]);
    for (const id of hidden) expect((await c.req("GET", `/recipes/${id}`)).status).toBe(200);
  });

  it("Sorprendimi and «Altre idee»: never, and not counted", async () => {
    const { c, ready, all } = await owner();
    // Sorprendimi: one page bigger than what is ready, page after page.
    for (let draw = 1; draw <= 5; draw++) {
      const res = await search(c, { shuffle: { seed: `ready:${draw}` } });
      expect(sorted(res.results.map((r) => r.recipe.id))).toEqual(sorted(all));
      expect(res.roundSize).toBe(all.length);
      expect(res.candidateCount).toBe(all.length);
    }
    // «Altre idee», with the maybe-fine ones asked for too.
    const ranked = await search(c, { allowIndicativeResults: true });
    expect(sorted([...ranked.results, ...ranked.indicative].map((r) => r.recipe.id))).toEqual(sorted(all));
    // Looking for them by name finds only the ready one.
    const named = await search(c, { query: "Provaccia", shuffle: { seed: "name" } });
    expect(named.results.map((r) => r.recipe.id)).toEqual([ready]);
    expect(named.candidateCount).toBe(1);
  });

  it("«Forse vanno bene»: a draft to check for the allergies never lands there either", async () => {
    const c = await ctx.account();
    expect((await c.req("PUT", "/me/dietary", { allergens: ["latte"] })).status).toBe(200);
    // An ingredient nobody knows: with an allergy to check, the recipe is «da controllare».
    const res = await c.req("POST", "/recipes", recipe("Provaccia misteriosa", "200 g di frobnicella\nsale q.b."));
    expect(res.status).toBe(201);
    const id = (res.json as RecipeDetail).id;
    const ask = () => search(c, { query: "Provaccia misteriosa", shuffle: { seed: "maybe" }, allowIndicativeResults: true });
    // Ready: it is among the maybe-fine ones, never a safe proposal.
    const before = await ask();
    expect(before.results).toEqual([]);
    expect(before.indicative.map((r) => r.recipe.id)).toEqual([id]);
    expect(before.indicativeCount).toBe(1);
    // A draft: nowhere.
    await ctx.db.update(s.recipes).set({ status: "draft" }).where(eq(s.recipes.id, id));
    const after = await ask();
    expect(after.indicative).toEqual([]);
    expect(after.indicativeCount).toBe(0);
    expect(after.candidateCount).toBe(0);
  });

  it("filter 2 comes before the allergies: a draft that contains them is not counted among the excluded", async () => {
    const c = await ctx.account();
    expect((await c.req("PUT", "/me/dietary", { allergens: ["latte"] })).status).toBe(200);
    const res = await c.req("POST", "/recipes", recipe("Provaccia al latte", "200 g di spaghetti\n200 ml di latte"));
    expect(res.status).toBe(201);
    const id = (res.json as RecipeDetail).id;
    const ask = () => search(c, { query: "Provaccia al latte", shuffle: { seed: "milk" } });
    // Ready: the allergy filter takes it out, and says so.
    const before = await ask();
    expect(before.results).toEqual([]);
    expect(before.dietaryExcludedCount).toBe(1);
    expect(before.candidateCount).toBe(1);
    // A draft: it is no candidate at all.
    await ctx.db.update(s.recipes).set({ status: "draft" }).where(eq(s.recipes.id, id));
    const after = await ask();
    expect(after.dietaryExcludedCount).toBe(0);
    expect(after.candidateCount).toBe(0);
  });

  it("the home: never, even when the ready ones don't fill it", async () => {
    const { c, all } = await owner();
    const before = now;
    try {
      for (let d = 15; d <= 31; d++) {
        now = new Date(Date.UTC(2026, 11, d, 19));
        const res = (await c.req("GET", "/recommendations/today?limit=12")).json as TodayRecommendations;
        expect(sorted(res.picks.map((p) => p.recipe.id))).toEqual(sorted(all));
      }
    } finally {
      now = before;
    }
  });

  it("the wheel: never, even with empty places", async () => {
    const { c, all } = await owner();
    for (const seed of ["w1", "w2", "w3"]) {
      const res = (await c.req("POST", "/wheel-fill", { count: 12, seed })).json as WheelFillResponse;
      expect(sorted(res.items.map((i) => i.recipeId))).toEqual(sorted(all));
    }
  });

  it("the rooms' suggestions: never the host's own drafts", async () => {
    const { c, ready, all } = await owner();
    const created = await c.req("POST", "/rooms", { displayName: "Anna" });
    expect(created.status).toBe(201);
    const roomId = (created.json as RoomCreated).room.id;
    const res = await c.req("POST", `/rooms/${roomId}/suggestions`, {});
    expect(res.status).toBe(200);
    expect(sorted((res.json as SuggestionsResponse).items.map((x) => x.recipeId))).toEqual(sorted(all));
    const named = (await c.req("POST", `/rooms/${roomId}/suggestions`, { query: "Provaccia" })).json as SuggestionsResponse;
    expect(named.items.map((x) => x.recipeId)).toEqual([ready]);
  });

  it("guests: the four public ones, as before (another account's drafts were private anyway)", async () => {
    await owner();
    const guest = new Client(ctx.app);
    await guest.guest();
    const res = await search(guest, { shuffle: { seed: "guest" } });
    expect(sorted(res.results.map((r) => r.recipe.id))).toEqual(sorted(publicReady));
    const home = (await guest.req("GET", "/recommendations/today?limit=12")).json as TodayRecommendations;
    expect(sorted(home.picks.map((p) => p.recipe.id))).toEqual(sorted(publicReady));
  });
});
