import type { Category, CookFeedback, Occasion, RecipeDetail, RecipeList, RecipeSearchResponse, RecipeStatus, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import {
  justCooked,
  neverCooked,
  nextMainMeal,
  parseIngredientsText,
  parseStepsText,
  pickSurprise,
  picksForToday,
  planWheelFill,
  splitByDietary,
  splitQueued,
  surpriseReason,
  surpriseWeightAt,
  tasteProfile,
  zonedDate,
  type CompatibilityStatus,
  type CookedEntry,
  type TasteProfile,
} from "@boh/domain";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Fotografie through the API (docs/algoritmi/consigli.md §11 step 1). Recipe ids are random in
 * every test database and the draw sorts by id, so the exact picks can't be written down here:
 * the domain's snapshots (packages/domain/src/recommend/golden.test.ts) pin those. These tests
 * pin the wiring instead: what Sorprendimi, the home and the wheel answer is exactly what the
 * domain's functions give on the same catalogue, taste and seed. If moving the code changes what
 * a route passes to the engine (candidates, categories, taste, seed, filters), they fail.
 */

// 18/12/2026 at 20:00 in Rome: Natale is near, zucca is in season.
let now = new Date("2026-12-18T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
});
afterAll(async () => ctx?.dispose());

interface Cand {
  id: string;
  versionId: string;
  category: Category | null;
  categories: Category[];
  totalMinutes: number | null;
  occasions: Occasion[];
  produce: Array<{ months: number[] }>;
  dietary: CompatibilityStatus | null;
  status: RecipeStatus;
}

/** The catalogue as `c` sees it, with what the engine reads of each recipe. */
async function catalogue(c: Client): Promise<Cand[]> {
  const list = (await c.req("GET", "/recipes?limit=48")).json as RecipeList;
  expect(list.items.length).toBeLessThan(48);
  const out: Cand[] = [];
  for (const r of list.items) {
    const detail = (await c.req("GET", `/recipes/${r.id}`)).json as RecipeDetail;
    out.push({ id: r.id, versionId: detail.currentVersion.id, category: r.categories[0] ?? null, categories: r.categories, totalMinutes: r.times.totalMinutes, occasions: detail.occasions, produce: [], dietary: r.dietary?.status ?? null, status: r.status });
  }
  // Seasonal produce of the required lines, read like the home does.
  const lines = await ctx.db
    .select({ versionId: s.recipeIngredients.recipeVersionId, months: s.ingredients.seasonMonths })
    .from(s.recipeIngredients)
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.recipeIngredients.ingredientId))
    .where(and(inArray(s.recipeIngredients.recipeVersionId, out.map((x) => x.versionId)), eq(s.recipeIngredients.optional, false), isNull(s.recipeIngredients.alternativeGroup), isNotNull(s.ingredients.seasonMonths)));
  for (const l of lines) if (l.months?.length) out.find((x) => x.versionId === l.versionId)!.produce.push({ months: l.months });
  return out;
}

/** A signed-in browser whose principal id the test knows (the home's seed contains it). */
async function account(): Promise<{ c: Client; principalId: string }> {
  const c = new Client(ctx.app);
  const principalId = (await c.guest()).json.principalId as string;
  await ctx.db.execute(sql`update principals set kind = 'account' where id = ${principalId}`);
  return { c, principalId };
}

async function cook(c: Client, cand: Cand, operationId: string, feedback: CookFeedback | null, at: Date): Promise<CookedEntry> {
  const res = await c.req("POST", "/cooking-records", { operationId, recipeVersionId: cand.versionId, ...(feedback ? { feedback } : {}) });
  expect(res.status).toBe(201);
  await ctx.db.update(s.cookingRecords).set({ cookedAt: at }).where(eq(s.cookingRecords.operationId, operationId));
  return { recipeId: cand.id, category: cand.category, feedback, cookedAt: at };
}

async function surprise(c: Client, seed: string, limit: number, history: { exclude: string[]; onScreen: string[] } = { exclude: [], onScreen: [] }) {
  const res = await c.req("POST", "/recipe-search", { mode: "quick", shuffle: { seed }, limit, ...history });
  expect(res.status).toBe(200);
  return res.json as RecipeSearchResponse;
}

/** Sorprendimi's pool: every strict candidate, from one page as big as the pool (the queued ones complete it). */
async function surprisePool(c: Client, cat: readonly Cand[]): Promise<Cand[]> {
  const all = await surprise(c, "pool", 48);
  expect(all.results.length).toBe(all.roundSize);
  return all.results.map((r) => cat.find((x) => x.id === r.recipe.id)!);
}

/** Runs `body` at the instant `at`, then puts the clock back even if an assertion fails. */
async function at(when: Date, body: () => Promise<void>) {
  const before = now;
  now = when;
  try {
    await body();
  } finally {
    now = before;
  }
}

/** Five pages in a row, like the browser: the API's against the domain's. */
async function checkSurprise(c: Client, pool: readonly Cand[], taste: TasteProfile | null) {
  // What was just cooked is queued, out of the rounds (docs/algoritmi/consigli.md, decision 3).
  const { fresh, queued } = splitQueued(pool, (x) => taste !== null && justCooked(taste, x.id));
  // The next main meal from the route's clock (docs/algoritmi/consigli.md §5.4).
  const meal = nextMainMeal(now);
  let exclude: string[] = [];
  let onScreen: string[] = [];
  for (let draw = 1; draw <= 5; draw++) {
    const seed = `photo:${draw}`;
    const got = await surprise(c, seed, 3, { exclude, onScreen });
    // With an account, the quota of recipes never cooked (§7, decision 8), as in routes/search.ts.
    // Here most of the catalogue is untried, so it rarely bites: untried-quota.test.ts tests it.
    const untried = taste ? (x: Cand) => neverCooked(taste, x.id) : undefined;
    const want = pickSurprise(fresh, seed, { exclude, onScreen }, 3, (x) => surpriseWeightAt(x, taste, meal), queued, untried);
    expect(got.results.map((r) => r.recipe.id)).toEqual(want.picked.map((x) => x.id));
    expect(got.newRound).toBe(want.newRound);
    expect(got.roundSize).toBe(want.poolSize);
    for (const [i, r] of got.results.entries()) {
      const why = surpriseReason(want.picked[i]!, taste, meal);
      expect(r.reasons.find((x) => x.kind === "taste" || x.kind === "meal") ?? null).toEqual(why);
    }
    const ids = got.results.map((r) => r.recipe.id);
    exclude = got.newRound ? ids : [...exclude, ...ids];
    onScreen = ids;
  }
}

describe("fotografia API: the routes give what the domain gives", () => {
  it("guests: Sorprendimi, the home and the wheel", async () => {
    const guest = new Client(ctx.app);
    await guest.guest();
    const cat = await catalogue(guest);

    const pool = await surprisePool(guest, cat);
    await checkSurprise(guest, pool, null);
    // A working-day lunch (Thursday 17/12/2026 at 12:30): the time factor too (§5.4).
    await at(new Date("2026-12-17T11:30:00Z"), () => checkSurprise(guest, pool, null));

    for (const day of [new Date("2026-12-18T19:00:00Z"), new Date("2026-12-28T08:00:00Z"), new Date("2027-07-10T12:00:00Z")]) {
      await at(day, async () => {
        const got = (await guest.req("GET", "/recommendations/today?limit=9")).json as TodayRecommendations;
        const want = picksForToday(cat, zonedDate(day), `today:${zonedDate(day)}`, 9, null);
        expect(got.picks.map((p) => [p.recipe.id, p.reason])).toEqual(want.map((p) => [p.candidate.id, p.reason]));
      });
    }

    const onWheel = cat.slice(0, 4).map((x) => x.id);
    for (const [count, exclude] of [
      [8, []],
      [12, onWheel],
    ] as const) {
      for (const when of [now, new Date("2026-12-17T11:30:00Z")]) {
        await at(when, async () => {
          const got = (await guest.req("POST", "/wheel-fill", { count, seed: "photo", exclude })).json as WheelFillResponse;
          const want = planWheelFill(cat, count, "photo", { onWheel: exclude, taste: null, meal: nextMainMeal(now) });
          expect(got.items.map((i) => [i.recipeId, i.reason, i.category])).toEqual(want.map((p) => [p.candidate.id, p.reason, p.candidate.category]));
        });
      }
    }
  });

  it("an account with allergies and a history: the same, with its taste, its seed and its filter", async () => {
    const { c, principalId } = await account();
    expect((await c.req("PUT", "/me/dietary", { allergens: ["latte"] })).status).toBe(200);
    // An own draft for Christmas: in the catalogue, with its status, but never proposed (filter 2).
    const draft = await c.req("POST", "/recipes", {
      title: "Bozza della vigilia",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
      difficulty: "easy",
      categories: ["primi"],
      occasions: ["natale"],
      attributes: [],
      ingredients: parseIngredientsText("200 g di spaghetti\nsale q.b."),
      steps: parseStepsText("Cuocete la pasta."),
    });
    expect(draft.status).toBe(201);
    await ctx.db.update(s.recipes).set({ status: "draft" }).where(eq(s.recipes.id, (draft.json as RecipeDetail).id));
    const cat = await catalogue(c);
    expect(cat.find((x) => x.id === (draft.json as RecipeDetail).id)?.status).toBe("draft");
    // The filter has something to do: dishes with milk, and some that can't be checked.
    expect(cat.some((x) => x.dietary === "incompatible")).toBe(true);
    const safe = cat.filter((x) => x.status === "ready" && x.dietary !== "incompatible" && x.dietary !== "unverified");
    const [liked, meh, never, fav, recent] = safe;

    const cooked = [
      await cook(c, liked!, "photo-again-1", "again", new Date("2026-12-04T19:00:00Z")),
      await cook(c, meh!, "photo-meh-1", "meh", new Date("2026-12-01T19:00:00Z")),
      await cook(c, never!, "photo-never-1", "never", new Date("2026-11-20T19:00:00Z")),
      await cook(c, recent!, "photo-recent-1", null, new Date("2026-12-17T19:00:00Z")),
    ];
    expect((await c.req("PUT", `/favorites/${fav!.id}`)).status).toBe(204);
    const taste = tasteProfile(cooked, [fav!.id], now);

    await checkSurprise(c, await surprisePool(c, cat), taste);

    for (const day of [new Date("2026-12-18T19:00:00Z"), new Date("2026-12-19T09:00:00Z")]) {
      await at(day, async () => {
        const got = (await c.req("GET", "/recommendations/today?limit=9")).json as TodayRecommendations;
        expect(got.personal).toBe(true);
        const want = picksForToday(splitByDietary(cat, (x) => x.dietary).propose, zonedDate(day), `today:${zonedDate(day)}:${principalId}`, 9, tasteProfile(cooked, [fav!.id], day));
        expect(got.picks.map((p) => [p.recipe.id, p.reason])).toEqual(want.map((p) => [p.candidate.id, p.reason]));
      });
    }

    for (const count of [8, 12]) {
      const got = (await c.req("POST", "/wheel-fill", { count, seed: "photo-mine" })).json as WheelFillResponse;
      const want = planWheelFill(cat, count, "photo-mine", { taste, meal: nextMainMeal(now) });
      expect(got.items.map((i) => [i.recipeId, i.reason, i.dietary?.status ?? null])).toEqual(want.map((p) => [p.candidate.id, p.reason, p.candidate.dietary]));
    }
  });
});
