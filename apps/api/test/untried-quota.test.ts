import type { RecipeDetail, RecipeList, RecipeSearchResponse, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadTried } from "../src/recommend/load.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * The quota of recipes never cooked (docs/algoritmi/consigli.md §7, decision 8), through the real
 * routes: with an account, at least one proposal in three in Sorprendimi, the home and the wheel
 * is a recipe the person never cooked, as long as there are some. «Never» means in the whole
 * history: a recipe cooked three months ago without a feedback, which the taste profile (60 days)
 * no longer reads, is tried (`loadTried`). The 18 sample recipes are the catalogue.
 */

// 20/12/2026 at 20:00 in Rome: dinner.
const now = new Date("2026-12-20T19:00:00Z");
const THREE_MONTHS_AGO = new Date("2026-09-20T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
});
afterAll(async () => ctx?.dispose());

const surprise = async (c: Client, seed: string, limit: number, history = { exclude: [] as string[], onScreen: [] as string[] }) => {
  const res = await c.req("POST", "/recipe-search", { mode: "quick", shuffle: { seed }, limit, ...history });
  expect(res.status).toBe(200);
  return res.json as RecipeSearchResponse;
};

/**
 * An account that cooked every recipe but two of Sorprendimi's pool, three months ago, without a
 * feedback, and saved them all (×1.8: without the quota they would crowd the untried ones out).
 * One of them, the last, it would never make again.
 */
async function veteran() {
  const a = await ctx.account();
  const pool = (await surprise(a, "before", 48)).results.map((r) => r.recipe.id);
  expect(pool.length).toBeGreaterThan(9);
  // Every recipe the account can see (the home and the wheel read them all), but two of the pool.
  const all = ((await a.req("GET", "/recipes?limit=48")).json as RecipeList).items.map((r) => r.id);
  const untried = pool.slice(0, 2);
  const tried = all.filter((id) => !untried.includes(id));
  const vetoed = tried.at(-1)!;
  for (const [i, id] of tried.entries()) {
    const version = ((await a.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    const res = await a.req("POST", "/cooking-records", { operationId: `veteran-${id}-${i}`, recipeVersionId: version, ...(id === vetoed ? { feedback: "never" } : {}) });
    expect(res.status).toBe(201);
    expect((await a.req("PUT", `/favorites/${id}`)).status).toBe(204);
  }
  const ops = tried.map((id, i) => `veteran-${id}-${i}`);
  await ctx.db.update(s.cookingRecords).set({ cookedAt: THREE_MONTHS_AGO }).where(inArray(s.cookingRecords.operationId, ops));
  const [row] = await ctx.db.select({ owner: s.cookingRecords.ownerPrincipalId }).from(s.cookingRecords).where(eq(s.cookingRecords.operationId, ops[0]!));
  return { a, pool, untried, tried, vetoed, principalId: row!.owner };
}

describe("the quota of recipes never cooked", () => {
  it("loadTried reads the whole history, only the principal's own", async () => {
    const { tried, principalId } = await veteran();
    const other = await veteran();
    expect((await loadTried(ctx.db, principalId)).sort()).toEqual([...tried].sort());
    expect((await loadTried(ctx.db, other.principalId)).sort()).toEqual([...other.tried].sort());
  });

  it("Sorprendimi: an untried card on every page while the round has some; the veto holds", async () => {
    const { a, pool, untried, vetoed } = await veteran();
    let exclude: string[] = [];
    let onScreen: string[] = [];
    const shown = new Set<string>();
    for (let page = 1; page <= 2 * pool.length; page++) {
      const res = await surprise(a, `quota:${page}`, 3, { exclude, onScreen });
      const ids = res.results.map((r) => r.recipe.id);
      expect(ids).toHaveLength(3);
      expect(ids).not.toContain(vetoed);
      // Both untried come out in the first two pages of the first round, one each at least.
      if (page <= 2) expect(ids.some((id) => untried.includes(id))).toBe(true);
      if (page === 2) expect(untried.every((id) => shown.has(id) || ids.includes(id))).toBe(true);
      for (const id of ids) shown.add(id);
      exclude = res.newRound ? ids : [...exclude, ...ids];
      onScreen = ids;
    }
  });

  it("the home: both untried among the nine, every day; the veto holds", async () => {
    const { a, untried, vetoed } = await veteran();
    const nine = (await a.req("GET", "/recommendations/today?limit=9")).json as TodayRecommendations;
    expect(nine.personal).toBe(true);
    expect(nine.picks).toHaveLength(9);
    const ids = nine.picks.map((p) => p.recipe.id);
    for (const id of untried) expect(ids).toContain(id);
    expect(ids).not.toContain(vetoed);
  });

  it("the wheel: both untried among eight; the veto holds", async () => {
    const { a, untried, vetoed } = await veteran();
    for (const seed of ["one", "two", "three"]) {
      const res = (await a.req("POST", "/wheel-fill", { count: 8, seed })).json as WheelFillResponse;
      const ids = res.items.map((i) => i.recipeId);
      expect(ids).toHaveLength(8);
      for (const id of untried) expect(ids).toContain(id);
      expect(ids).not.toContain(vetoed);
    }
  });

  it("with nothing left untried, every page is still full", async () => {
    const { a, untried } = await veteran();
    for (const [i, id] of untried.entries()) {
      const version = ((await a.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
      expect((await a.req("POST", "/cooking-records", { operationId: `all-${id}-${i}`, recipeVersionId: version })).status).toBe(201);
    }
    await ctx.db.update(s.cookingRecords).set({ cookedAt: THREE_MONTHS_AGO }).where(inArray(s.cookingRecords.operationId, untried.map((id, i) => `all-${id}-${i}`)));
    expect((await surprise(a, "none-left", 3)).results).toHaveLength(3);
    expect(((await a.req("GET", "/recommendations/today?limit=9")).json as TodayRecommendations).picks).toHaveLength(9);
    expect(((await a.req("POST", "/wheel-fill", { count: 8, seed: "none-left" })).json as WheelFillResponse).items).toHaveLength(8);
  });
});
