import type { Category, RecipeDetail, RecipeSearchResponse, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { seedTags } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Pasto e ora (docs/algoritmi/consigli.md §5.4, decision 5), through the real routes with a fixed
 * clock moved between requests. Sorprendimi and the wheel propose for the next main meal from the
 * clock in Rome (lunch until 15:00, then dinner); on a working-day lunch the quick recipes go up
 * and say so, the slow ones go down. The home proposes for the main meal all day, without the
 * clock: a guest's home is the same from morning to night.
 *
 * The catalogue is six public recipes of one author and nothing else (the tags are seeded, the
 * sample recipes are not), so the draws are between them only.
 */

// Thursday 17/12/2026 in Rome (UTC+1): a working day.
const THURSDAY = (hhmm: string) => new Date(`2026-12-17T${hhmm}:00+01:00`);
// Saturday 19/12/2026 and Friday 25/12/2026 (Christmas): lunch, but not «in settimana».
const SATURDAY_LUNCH = new Date("2026-12-19T12:30:00+01:00");
const CHRISTMAS_LUNCH = new Date("2026-12-25T12:30:00+01:00");

let clock = THURSDAY("12:30");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
const ids: Record<string, string> = {};

const RECIPES: ReadonlyArray<{ key: string; title: string; categories: Category[]; totalMinutes: number | null }> = [
  { key: "quick", title: "Spaghetti al volo", categories: ["primi"], totalMinutes: 15 },
  { key: "slow", title: "Arrosto lento", categories: ["secondi"], totalMinutes: 150 },
  { key: "middle", title: "Minestra di mezzo", categories: ["primi"], totalMinutes: 45 },
  { key: "unknown", title: "Pasta senza tempo", categories: ["piatti_unici"], totalMinutes: null },
  { key: "cake", title: "Torta della nonna", categories: ["dolci"], totalMinutes: 25 },
  { key: "cornetti", title: "Cornetti sintetici", categories: ["colazioni_merende"], totalMinutes: 20 },
];

beforeAll(async () => {
  // Hundreds of draws to count the first cards: the rate limit is not what this file tests.
  ctx = await createTestContext({ now: () => clock, env: { RATE_LIMIT_ENABLED: "false" } });
  // The categories, without the sample recipes.
  await seedTags(ctx.db);
  // The draw mixes the seed with the recipe's id: with random ids the counts below change at every
  // run, and now and then cross their margin by chance. Fixed ids make the same draws every time.
  await ctx.db.execute(sql`create sequence test_recipe_ids`);
  await ctx.db.execute(sql`alter table recipes alter column id set default ('00000000-0000-4000-8000-' || lpad(nextval('test_recipe_ids')::text, 12, '0'))::uuid`);
  const author = await ctx.account();
  for (const r of RECIPES) {
    const res = await author.req("POST", "/recipes", {
      title: r.title,
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: r.totalMinutes, totalIsDerived: false },
      difficulty: "easy",
      categories: r.categories,
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("200 g di pasta\nsale q.b."),
      steps: parseStepsText("Cuocete."),
      visibility: "public",
    });
    expect(res.status).toBe(201);
    ids[r.key] = (res.json as RecipeDetail).id;
  }
});
afterAll(async () => ctx?.dispose());

const keyOf = (id: string) => Object.entries(ids).find(([, v]) => v === id)![0];

async function guest(): Promise<Client> {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function surprise(c: Client, seed: string, limit: number): Promise<RecipeSearchResponse> {
  const res = await c.req("POST", "/recipe-search", { mode: "quick", shuffle: { seed }, limit });
  expect(res.status).toBe(200);
  return res.json as RecipeSearchResponse;
}

/** The meal's sentence of each recipe on a page holding all of them. */
async function mealReasons(c: Client): Promise<Record<string, string | null>> {
  const page = await surprise(c, "all", 12);
  expect(page.results).toHaveLength(RECIPES.length);
  return Object.fromEntries(page.results.map((r) => [keyOf(r.recipe.id), r.reasons.find((x) => x.kind === "meal")?.text ?? null]));
}

/** How often each recipe is the first card over `n` seeds. */
async function firsts(c: Client, n: number): Promise<Record<string, number>> {
  const out: Record<string, number> = Object.fromEntries(RECIPES.map((r) => [r.key, 0]));
  for (let i = 0; i < n; i++) out[keyOf((await surprise(c, `first-${i}`, 1)).results[0]!.recipe.id)]!++;
  return out;
}

describe("Sorprendimi: the next main meal from the clock", () => {
  it("a working-day lunch until 14:59: the quick say so, from 15:00 nobody does", async () => {
    const c = await guest();
    const quickOnly = { quick: "Veloce per un pranzo in settimana", slow: null, middle: null, unknown: null, cake: null, cornetti: null };
    for (const at of ["00:30", "08:00", "12:30", "14:59"]) {
      clock = THURSDAY(at);
      // The cake is quick too, but a dessert at lunch (×0.5 × 1.2) is still held back: no sentence.
      expect(await mealReasons(c)).toEqual(quickOnly);
    }
    const none = { quick: null, slow: null, middle: null, unknown: null, cake: null, cornetti: null };
    for (const at of ["15:00", "20:00", "23:59"]) {
      clock = THURSDAY(at);
      expect(await mealReasons(c)).toEqual(none);
    }
    // Lunch, but on a Saturday or on Christmas day: not «in settimana», no time factor.
    for (const at of [SATURDAY_LUNCH, CHRISTMAS_LUNCH]) {
      clock = at;
      expect(await mealReasons(c)).toEqual(none);
    }
  });

  it("at a working-day lunch the quick come first more often than the slow; at dinner the time doesn't count", async () => {
    const c = await guest();
    clock = THURSDAY("12:30");
    const lunch = await firsts(c, 150);
    // Weights 1.2 (quick) against 0.6 (slow): twice as often.
    expect(lunch.quick!).toBeGreaterThan(lunch.slow! * 1.4);
    clock = THURSDAY("20:00");
    const dinner = await firsts(c, 150);
    expect(dinner.quick!).toBeLessThan(lunch.quick!);
    expect(dinner.slow!).toBeGreaterThan(lunch.slow!);
    // At either meal breakfast (×0.2) comes first far less often than a main course (×1).
    for (const f of [lunch, dinner]) expect(f.cornetti! * 2).toBeLessThan(f.middle!);
  });

  it("an account's favourite (×1.8) speaks before a quick lunch (×1.2)", async () => {
    const a = await ctx.account();
    expect((await a.req("PUT", `/favorites/${ids.quick}`)).status).toBe(204);
    clock = THURSDAY("12:30");
    const page = await surprise(a, "fav", 12);
    const quick = page.results.find((r) => r.recipe.id === ids.quick)!;
    expect(quick.reasons.find((x) => x.kind === "taste")?.text).toBe("Tra i tuoi preferiti");
    expect(quick.reasons.some((x) => x.kind === "meal")).toBe(false);
  });

  it("«Altre idee» keeps its own order and reasons: no meal there", async () => {
    const c = await guest();
    clock = THURSDAY("12:30");
    const res = await c.req("POST", "/recipe-search", { mode: "quick", limit: 12 });
    expect(res.status).toBe(200);
    expect((res.json as RecipeSearchResponse).results.some((r) => r.reasons.some((x) => x.kind === "meal"))).toBe(false);
  });
});

describe("the wheel: the same meal as Sorprendimi", () => {
  it("says it at a working-day lunch, not at dinner", async () => {
    const c = await guest();
    const fill = async () => {
      const res = await c.req("POST", "/wheel-fill", { count: 12, seed: "meal" });
      expect(res.status).toBe(200);
      return Object.fromEntries((res.json as WheelFillResponse).items.map((i) => [keyOf(i.recipeId), i.reason]));
    };
    clock = THURSDAY("12:30");
    expect(await fill()).toEqual({ quick: "Veloce per un pranzo in settimana", slow: null, middle: null, unknown: null, cake: null, cornetti: null });
    clock = THURSDAY("19:30");
    expect(Object.values(await fill()).every((r) => r === null)).toBe(true);
  });
});

describe("the home: the main meal all day, never the clock", () => {
  it("a guest sees the same home at any hour of the day, and the meal never speaks", async () => {
    const c = await guest();
    const pages: TodayRecommendations[] = [];
    for (const at of ["00:05", "08:00", "12:30", "14:59", "15:00", "20:00", "23:55"]) {
      clock = THURSDAY(at);
      const res = await c.req("GET", "/recommendations/today?limit=9");
      expect(res.status).toBe(200);
      pages.push(res.json as TodayRecommendations);
    }
    expect(pages[0]!.picks).toHaveLength(RECIPES.length);
    for (const p of pages) expect(p).toEqual(pages[0]);
    for (const p of pages[0]!.picks) expect(p.reason).toBeNull();
  });

  it("breakfast is the recipe of the day far less often than a main course", async () => {
    const c = await guest();
    const first: Record<string, number> = Object.fromEntries(RECIPES.map((r) => [r.key, 0]));
    // Sixty days from 1 February 2027: San Valentino and Easter fall in it, but these recipes have no occasions and no season data.
    for (let d = 0; d < 60; d++) {
      clock = new Date(Date.UTC(2027, 1, 1 + d, 11));
      const res = (await c.req("GET", "/recommendations/today?limit=1")).json as TodayRecommendations;
      first[keyOf(res.picks[0]!.recipe.id)]!++;
    }
    // Squared weights: 0.04 against 1 for each of the four main courses.
    expect(first.cornetti!).toBeLessThanOrEqual(3);
    expect(first.quick! + first.slow! + first.middle! + first.unknown!).toBeGreaterThan(45);
  });
});
