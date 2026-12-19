import type { RecipeDetail, RecipeList, RecipeSearchResponse, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * «Appena cucinata» in coda (docs/algoritmi/consigli.md §5.1, decision 3), through the real
 * routes: a recipe cooked today, yesterday or the day before comes out in Sorprendimi, the home
 * and the wheel only when the others can't fill the page, and then after them. The 18 sample
 * recipes are the catalogue.
 */

// 19/12/2026 at 20:00 in Rome.
const now = new Date("2026-12-19T19:00:00Z");
const YESTERDAY = new Date("2026-12-18T19:00:00Z");
const LAST_WEEK = new Date("2026-12-12T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
});
afterAll(async () => ctx?.dispose());

/** Cooks `ids` (the first one liked and saved: without the queue it would be pushed up), then dates the records. */
async function cook(c: Client, ids: readonly string[], prefix: string, at: Date) {
  for (const [i, id] of ids.entries()) {
    const version = ((await c.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    const res = await c.req("POST", "/cooking-records", { operationId: `${prefix}-${i}-queue`, recipeVersionId: version, ...(i === 0 ? { feedback: "again" } : {}) });
    expect(res.status).toBe(201);
    if (i === 0) expect((await c.req("PUT", `/favorites/${id}`)).status).toBe(204);
  }
  await ctx.db.update(s.cookingRecords).set({ cookedAt: at }).where(inArray(s.cookingRecords.operationId, ids.map((_, i) => `${prefix}-${i}-queue`)));
}

const surprise = async (c: Client, seed: string, limit: number, history = { exclude: [] as string[], onScreen: [] as string[] }) => {
  const res = await c.req("POST", "/recipe-search", { mode: "quick", shuffle: { seed }, limit, ...history });
  expect(res.status).toBe(200);
  return res.json as RecipeSearchResponse;
};

describe("what was just cooked is queued", () => {
  it("Sorprendimi: out of the rounds while the others fill a page, then last, and never praised", async () => {
    const a = await ctx.account();
    const pool = (await surprise(a, "before", 48)).results.map((r) => r.recipe.id);
    expect(pool.length).toBeGreaterThan(6);
    const recent = pool.slice(0, 3);
    await cook(a, recent, "sorprendimi", YESTERDAY);
    // Cooked a week ago: no longer recent, back in the rounds.
    await cook(a, [pool[3]!], "sorprendimi-old", LAST_WEEK);

    // Page after page, round after round: the others are enough for three cards.
    let exclude: string[] = [];
    let onScreen: string[] = [];
    let rounds = 0;
    const seen = new Set<string>();
    for (let page = 1; page <= 3 * pool.length; page++) {
      const res = await surprise(a, `queue:${page}`, 3, { exclude, onScreen });
      const ids = res.results.map((r) => r.recipe.id);
      expect(ids).toHaveLength(3);
      for (const id of recent) expect(ids).not.toContain(id);
      for (const id of ids) seen.add(id);
      if (res.newRound) rounds++;
      exclude = res.newRound ? ids : [...exclude, ...ids];
      onScreen = ids;
    }
    expect(rounds).toBeGreaterThan(1);
    expect(seen.has(pool[3]!)).toBe(true);

    // A page bigger than the others: they complete it, after every other one.
    const all = await surprise(a, "all", 48);
    const ids = all.results.map((r) => r.recipe.id);
    expect(ids).toHaveLength(pool.length);
    expect(all.roundSize).toBe(pool.length);
    expect(ids.slice(-3).sort()).toEqual([...recent].sort());
    // Liked and saved, but just eaten: no «Ti era piaciuta», no «Tra i tuoi preferiti».
    const liked = all.results.find((r) => r.recipe.id === recent[0])!;
    expect(liked.reasons.some((x) => x.kind === "taste")).toBe(false);
  });

  it("the home: never on the page while the others fill it, then in the last places", async () => {
    const a = await ctx.account();
    const list = (await a.req("GET", "/recipes?limit=48")).json as RecipeList;
    const ready = list.items.filter((r) => r.status === "ready").map((r) => r.id);
    // Leave eleven fresh ones for a page of twelve: one place for the queue.
    expect(ready.length).toBeGreaterThan(12);
    const recent = ready.slice(0, ready.length - 11);
    await cook(a, recent, "home", YESTERDAY);

    const nine = (await a.req("GET", "/recommendations/today?limit=9")).json as TodayRecommendations;
    expect(nine.picks).toHaveLength(9);
    for (const p of nine.picks) expect(recent).not.toContain(p.recipe.id);

    const twelve = (await a.req("GET", "/recommendations/today?limit=12")).json as TodayRecommendations;
    expect(twelve.picks).toHaveLength(12);
    const ids = twelve.picks.map((p) => p.recipe.id);
    for (const id of ids.slice(0, 11)) expect(recent).not.toContain(id);
    expect(recent).toContain(ids[11]);
    // Whichever of them came last, its taste says nothing in its favour.
    expect(twelve.picks[11]!.reason?.kind).not.toBe("taste");
  });

  it("the wheel: only for the places the others leave empty, after them", async () => {
    const a = await ctx.account();
    const list = (await a.req("GET", "/recipes?limit=48")).json as RecipeList;
    const all = list.items.map((r) => r.id);
    expect(all.length).toBeGreaterThan(12);
    // Ten fresh ones for a wheel of twelve: the queue fills the last two places.
    const recent = all.slice(0, all.length - 10);
    await cook(a, recent, "wheel", YESTERDAY);

    const eight = (await a.req("POST", "/wheel-fill", { count: 8, seed: "queue" })).json as WheelFillResponse;
    expect(eight.items).toHaveLength(8);
    for (const i of eight.items) expect(recent).not.toContain(i.recipeId);

    const full = (await a.req("POST", "/wheel-fill", { count: 12, seed: "queue" })).json as WheelFillResponse;
    const ids = full.items.map((i) => i.recipeId);
    expect(ids).toHaveLength(12);
    for (const id of ids.slice(0, 10)) expect(recent).not.toContain(id);
    for (const id of ids.slice(10)) expect(recent).toContain(id);
    // Just eaten: no taste reason praises them (the first one was liked and saved).
    for (const i of full.items.slice(10)) expect(i.reason).toBeNull();
  });
});
