import type { Category, CookFeedback, Occasion, RecipeStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import type { CompatibilityStatus } from "../rooms/constraints.ts";
import { drawOrder, hash, rng, untriedQuota } from "./draw.ts";
import { gate, isReady, splitQueued } from "./gate.ts";
import { pickSurprise, surpriseWeightAt } from "./surprise.ts";
import { justCooked, neverCooked, surpriseWeight, tasteProfile, type CookedEntry, type TasteProfile } from "./taste.ts";
import { picksForToday } from "./today.ts";
import { planWheelFill } from "./wheel-fill.ts";

/**
 * The quota of recipes never cooked (docs/algoritmi/consigli.md §7, decision 8; appendix A.3
 * step 4): with an account, at least one proposal in three is a recipe the person never cooked,
 * as long as there are some among the safe ones. The quota chooses which recipes are on the
 * page, never where (the recipe of the day stays the first drawn); it never breaks a hard
 * filter, never brings a vetoed, queued or to-check recipe forward, and without untried recipes
 * (or for a guest) it changes nothing.
 */

// 20/12/2026 at 20:00 in Rome, a Sunday: dinner.
const NOW = new Date("2026-12-20T19:00:00Z");
const DAY = "2026-12-20";
const DINNER = { meal: "cena", day: DAY } as const;
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((c) => c.id);
const cooked = (recipeId: string, daysAgo: number, feedback: CookFeedback | null = null): CookedEntry => ({
  recipeId,
  category: null,
  feedback,
  cookedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
});

describe("untriedQuota: one in three, rounded up", () => {
  it("gives the counts of the table in §7", () => {
    expect([3, 9, 8, 12, 14].map(untriedQuota)).toEqual([1, 3, 3, 4, 5]);
    expect([0, 1, 2, -1].map(untriedQuota)).toEqual([0, 1, 1, 0]);
  });
});

describe("tasteProfile: what was ever cooked", () => {
  it("counts the cooking records and the whole history the API passes; a favourite never cooked is untried", () => {
    const p = tasteProfile([cooked("recent", 1), cooked("liked", 40, "again"), { ...cooked("gone", 3), recipeId: null }], ["saved"], NOW, { tried: ["long-ago"] });
    expect([...p.tried].sort()).toEqual(["liked", "long-ago", "recent"]);
    expect(neverCooked(p, "saved")).toBe(true);
    expect(neverCooked(p, "long-ago")).toBe(false);
    // Being tried changes no weight: «long-ago» weighs like a recipe never cooked.
    expect(surpriseWeight({ id: "long-ago", category: null }, p)).toBe(surpriseWeight({ id: "saved-not", category: null }, p));
  });
});

describe("drawOrder with the quota", () => {
  // Twelve recipes: the six tried ones weigh 30 times more, so without the quota they fill a page.
  const items = Array.from({ length: 12 }, (_, i) => ({ id: `r${String(i).padStart(2, "0")}`, category: null as string | null }));
  const tried = new Set(ids(items.filter((_, i) => i % 2 === 0)));
  const weightOf = (c: { id: string }) => (tried.has(c.id) ? 30 : 1);
  const quota = (min: number) => ({ isUntried: (c: { id: string }) => !tried.has(c.id), min });

  it("puts untried ones on the page when the draw left them out, in place of the last picks", () => {
    for (let s = 0; s < 50; s++) {
      const plain = drawOrder(items, 6, rng(s), weightOf);
      const withQuota = drawOrder(items, 6, rng(s), weightOf, [], undefined, quota(2));
      expect(withQuota).toHaveLength(6);
      const untried = withQuota.filter((c) => !tried.has(c.id)).length;
      expect(untried).toBeGreaterThanOrEqual(2);
      // The tried ones that stay are the first of the plain page, in the same order.
      const keptTried = ids(withQuota.filter((c) => tried.has(c.id)));
      expect(keptTried).toEqual(ids(plain.filter((c) => tried.has(c.id))).slice(0, keptTried.length));
    }
  });

  it("leaves a page that already meets it as it was, and draws no numbers of its own", () => {
    let same = 0;
    for (let s = 0; s < 200; s++) {
      const a = rng(s);
      const b = rng(s);
      const plain = drawOrder(items, 3, a, () => 1);
      const withQuota = drawOrder(items, 3, b, () => 1, [], undefined, quota(1));
      expect(a()).toBe(b());
      if (plain.some((c) => !tried.has(c.id))) {
        expect(ids(withQuota)).toEqual(ids(plain));
        same++;
      }
    }
    expect(same).toBeGreaterThan(100);
  });

  it("counts what is already on the page, and asks for no more untried than there are", () => {
    const before = [items[1]!, items[3]!];
    const rest = items.filter((c) => !before.includes(c));
    const page = drawOrder(rest, 4, rng(1), weightOf, before, undefined, quota(2));
    // Two untried already before: the quota is met, the page is the plain one.
    expect(ids(page)).toEqual(ids(drawOrder(rest, 4, rng(1), weightOf, before)));
    const all = drawOrder(items, 12, rng(2), weightOf, [], undefined, quota(10));
    expect(all).toHaveLength(12);
  });

  it("works only inside the first group: an untried one of a later group is never pulled forward", () => {
    const later = new Set(["r01", "r03"]);
    const group = (c: { id: string }) => (later.has(c.id) ? 1 : 0);
    const onlyTried = items.filter((c) => tried.has(c.id) || later.has(c.id));
    for (let s = 0; s < 30; s++) {
      const page = drawOrder(onlyTried, 4, rng(s), weightOf, [], group, quota(2));
      expect(page.filter((c) => later.has(c.id))).toEqual([]);
    }
  });

  it("prefers a new category among the untried it brings in", () => {
    // The tried ones in three categories, the untried in «primi» (first three) and «dolci».
    const TRIED_CATEGORIES = ["primi", "secondi", "contorni"];
    const cats = items.map((c, i) => ({ ...c, category: tried.has(c.id) ? TRIED_CATEGORIES[(i / 2) % 3]! : i < 6 ? "primi" : "dolci" }));
    let brought = 0;
    for (let s = 0; s < 60; s++) {
      const plain = drawOrder(cats, 3, rng(s), weightOf);
      const page = drawOrder(cats, 3, rng(s), weightOf, [], undefined, quota(1));
      if (plain.some((c) => !tried.has(c.id))) continue;
      brought++;
      // The untried one that comes in has a category the rest of the page doesn't have.
      const [entered, ...more] = page.filter((c) => !tried.has(c.id));
      expect(more).toEqual([]);
      expect(page.filter((c) => c !== entered).map((c) => c.category)).not.toContain(entered!.category);
    }
    expect(brought).toBeGreaterThan(10);
  });
});

describe("Sorprendimi: the quota inside the rounds", () => {
  // Fifteen recipes, three never cooked; the tried ones are liked (×2.5), so they lead the draw.
  const pool = Array.from({ length: 15 }, (_, i) => ({ id: `s${String(i).padStart(2, "0")}`, category: null }));
  const untried = new Set(["s03", "s08", "s12"]);
  const taste = tasteProfile(
    pool.filter((c) => !untried.has(c.id)).map((c) => cooked(c.id, 30, "again")),
    [],
    NOW,
  );
  const weightOf = (c: { id: string; category: string | null }) => surpriseWeight(c, taste);
  const isUntried = (c: { id: string }) => neverCooked(taste, c.id);

  it("an untried card on every page while the round has some, and every recipe still once per round", () => {
    let exclude: string[] = [];
    let onScreen: string[] = [];
    const round: string[] = [];
    for (let page = 1; page <= 5; page++) {
      const r = pickSurprise(pool, `sess:${page}`, { exclude, onScreen }, 3, weightOf, [], isUntried);
      const got = ids(r.picked);
      expect(got).toHaveLength(3);
      expect(r.newRound).toBe(false);
      const left = [...untried].filter((id) => !round.includes(id)).length;
      if (left > 0) expect(got.filter((id) => untried.has(id)).length).toBeGreaterThanOrEqual(1);
      round.push(...got);
      // At least one per page: the three untried are all out by the third page.
      if (page === 3) expect([...untried].every((id) => round.includes(id))).toBe(true);
      exclude = [...exclude, ...got];
      onScreen = got;
    }
    expect(round.sort()).toEqual(ids(pool).sort());
  });

  it("never takes an untried one from the queue: what was just cooked is tried", () => {
    const queued = [{ id: "q", category: null }];
    const r = pickSurprise(pool.slice(0, 2), "s", { exclude: [], onScreen: [] }, 3, weightOf, queued, isUntried);
    expect(ids(r.picked).at(-1)).toBe("q");
  });

  it("without untried recipes, or for a guest, the pages are the ones without the quota", () => {
    const all = tasteProfile(pool.map((c) => cooked(c.id, 30, "again")), [], NOW);
    const w = (c: { id: string; category: string | null }) => surpriseWeight(c, all);
    for (let s = 0; s < 20; s++) {
      const history = { exclude: [], onScreen: [] };
      expect(ids(pickSurprise(pool, `x${s}`, history, 3, w, [], (c) => neverCooked(all, c.id)).picked)).toEqual(ids(pickSurprise(pool, `x${s}`, history, 3, w).picked));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Property tests (docs/algoritmi/consigli.md §10.2, appendix A.6): 2,000 random cases with a
// seed, the case in the message when one fails.

const CATEGORIES: ReadonlyArray<Category | null> = ["primi", "secondi", "dolci", "contorni", "colazioni_merende", null];
const STATUSES: readonly RecipeStatus[] = ["ready", "ready", "ready", "ready", "ready", "ready", "draft", "needs_review", "archived"];
const DIETARY: ReadonlyArray<CompatibilityStatus | null> = [null, null, "compatible", "compatible", "unverified", "incompatible"];
const FEEDBACK: ReadonlyArray<CookFeedback | null> = [null, null, "again", "meh", "never"];
const OCCASIONS: readonly Occasion[] = ["natale", "capodanno", "tutti_i_giorni"];

interface Cand {
  id: string;
  category: Category | null;
  categories: Category[];
  totalMinutes: number | null;
  occasions: Occasion[];
  produce: Array<{ months: number[] }>;
  dietary: CompatibilityStatus | null;
  status: RecipeStatus;
}

interface Case {
  cat: Cand[];
  taste: TasteProfile;
  /** The same history, with every recipe tried: the engine without the quota. */
  allTried: TasteProfile;
  count: number;
  onWheel: string[];
}

function makeCase(n: number): Case {
  const r = rng(hash(`untried-case-${n}`));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const size = Math.floor(r() * 40);
  const triedShare = r();
  const cat: Cand[] = [];
  const entries: CookedEntry[] = [];
  const longAgo: string[] = [];
  const favorites: string[] = [];
  for (let i = 0; i < size; i++) {
    const category = pick(CATEGORIES);
    const c: Cand = {
      id: `c${Math.floor(r() * 1e6)}-${i}`,
      category,
      categories: category ? [category] : [],
      totalMinutes: r() < 0.2 ? null : 10 + Math.floor(r() * 100),
      occasions: r() < 0.2 ? [pick(OCCASIONS)] : [],
      produce: r() < 0.3 ? [{ months: [11, 12, 1] }] : [],
      dietary: pick(DIETARY),
      status: pick(STATUSES),
    };
    cat.push(c);
    if (r() < triedShare) {
      // Tried: in the last 60 days (sometimes just cooked), or long ago and only in the history.
      if (r() < 0.7) entries.push({ recipeId: c.id, category, feedback: pick(FEEDBACK), cookedAt: new Date(NOW.getTime() - Math.floor(r() * 60) * 86_400_000) });
      else longAgo.push(c.id);
    }
    if (r() < 0.15) favorites.push(c.id);
  }
  const taste = tasteProfile(entries, favorites, NOW, { tried: longAgo });
  return {
    cat,
    taste,
    allTried: { ...taste, tried: new Set(ids(cat)) },
    count: 1 + Math.floor(r() * 12),
    onWheel: ids(cat.filter(() => r() < 0.1)),
  };
}

const CASES = 2000;
// Built once: the properties below share them.
const cases: Case[] = [];
const caseAt = (n: number): Case => (cases[n] ??= makeCase(n));
const vetoed = (t: TasteProfile, id: string) => t.feedback.get(id) === "never";

describe("properties of the untried quota (2,000 cases each)", () => {
  it("the home: the quota holds, the recipe of the day stays, no hard filter breaks, a page that met it is unchanged", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, taste, allTried, count } = caseAt(n);
      const msg = `case ${n}`;
      const seed = `today:${DAY}:acct`;
      const page = picksForToday(cat, DAY, seed, count, taste).map((p) => p.candidate);
      const plain = picksForToday(cat, DAY, seed, count, allTried).map((p) => p.candidate);
      expect(page.length, msg).toBe(plain.length);
      expect(page[0]?.id, msg).toBe(plain[0]?.id);
      for (const c of page) {
        expect(isReady(c), msg).toBe(true);
        expect(vetoed(taste, c.id), msg).toBe(false);
      }
      const eligible = cat.filter((c) => isReady(c) && !vetoed(taste, c.id));
      const fresh = eligible.filter((c) => !justCooked(taste, c.id));
      const available = fresh.filter((c) => neverCooked(taste, c.id)).length;
      const got = page.filter((c) => neverCooked(taste, c.id)).length;
      // A page of one is only the recipe of the day, which the quota never changes.
      expect(got, msg).toBeGreaterThanOrEqual(count === 1 ? 0 : Math.min(untriedQuota(count), available));
      // The queue still waits: a just cooked recipe only when every fresh one is on the page.
      if (page.some((c) => justCooked(taste, c.id))) expect(page.filter((c) => !justCooked(taste, c.id)).length, msg).toBe(fresh.length);
      if (plain.filter((c) => neverCooked(taste, c.id)).length >= Math.min(untriedQuota(count), available)) expect(ids(page), msg).toEqual(ids(plain));
    }
  }, 60_000);

  it("the wheel: the quota holds among the safe ones, never from the queue or the ones to check, no hard filter breaks", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, taste, allTried, count, onWheel } = caseAt(n);
      const msg = `case ${n}`;
      const page = planWheelFill(cat, count, `wheel-${n}`, { onWheel, taste, meal: DINNER });
      const plain = planWheelFill(cat, count, `wheel-${n}`, { onWheel, taste: allTried, meal: DINNER });
      expect(page.length, msg).toBe(plain.length);
      const wheel = new Set(onWheel);
      for (const p of page) {
        expect(isReady(p.candidate), msg).toBe(true);
        expect(p.candidate.dietary, msg).not.toBe("incompatible");
        expect(vetoed(taste, p.candidate.id), msg).toBe(false);
        expect(wheel.has(p.candidate.id), msg).toBe(false);
        expect(p.toCheck, msg).toBe(p.candidate.dietary === "unverified");
      }
      // The ones to check come last, and are exactly the ones without the quota.
      const firstCheck = page.findIndex((p) => p.toCheck);
      if (firstCheck >= 0) expect(page.slice(firstCheck).every((p) => p.toCheck), msg).toBe(true);
      expect(ids(page.filter((p) => p.toCheck).map((p) => p.candidate)), msg).toEqual(ids(plain.filter((p) => p.toCheck).map((p) => p.candidate)));
      const groups = gate(
        cat.filter((c) => !wheel.has(c.id)),
        (c) => c.dietary,
        (c) => justCooked(taste, c.id),
      );
      const fresh = groups.propose.filter((c) => !vetoed(taste, c.id));
      const available = fresh.filter((c) => neverCooked(taste, c.id)).length;
      const safe = page.filter((p) => !p.toCheck).map((p) => p.candidate);
      const got = safe.filter((c) => neverCooked(taste, c.id)).length;
      expect(got, msg).toBeGreaterThanOrEqual(Math.min(untriedQuota(count), available));
      if (safe.some((c) => justCooked(taste, c.id))) expect(safe.filter((c) => !justCooked(taste, c.id)).length, msg).toBe(fresh.length);
      const plainSafe = plain.filter((p) => !p.toCheck).map((p) => p.candidate);
      if (plainSafe.filter((c) => neverCooked(taste, c.id)).length >= Math.min(untriedQuota(count), available)) expect(ids(safe), msg).toEqual(ids(plainSafe));
    }
  }, 60_000);

  it("Sorprendimi: the quota holds on every page while the round has untried ones; rounds, the queue and the veto hold", () => {
    let closing = 0;
    for (let n = 0; n < CASES; n++) {
      const { cat, taste, count } = caseAt(n);
      const msg = `case ${n}`;
      // Like routes/search.ts: the safe ones (allergies already out), split by the queue.
      const safe = cat.filter((c) => isReady(c) && c.dietary !== "incompatible" && c.dietary !== "unverified");
      const { fresh, queued } = splitQueued(safe, (c) => justCooked(taste, c.id));
      const weightOf = (c: Cand) => surpriseWeightAt(c, taste, DINNER);
      const pool = fresh.filter((c) => weightOf(c) > 0);
      const isUntried = (c: Cand) => neverCooked(taste, c.id);
      let exclude: string[] = [];
      let onScreen: string[] = [];
      for (let draw = 1; draw <= 6; draw++) {
        const seen = new Set([...exclude, ...onScreen]);
        const left = pool.filter((c) => !seen.has(c.id));
        const r = pickSurprise(fresh, `sess-${n}:${draw}`, { exclude, onScreen }, count, weightOf, queued, isUntried);
        const got = r.picked;
        expect(got.length, msg).toBe(Math.min(count, pool.length + (pool.length < count ? queued.filter((c) => weightOf(c) > 0).length : 0)));
        for (const c of got) expect(vetoed(taste, c.id), msg).toBe(false);
        if (left.length >= count) {
          // Inside a round: only fresh ones of the round, and the quota among them.
          for (const c of got) expect(seen.has(c.id), msg).toBe(false);
          expect(got.filter(isUntried).length, msg).toBeGreaterThanOrEqual(Math.min(untriedQuota(count), left.filter(isUntried).length));
        } else if (left.length > 0 && left.length < pool.length) {
          // The page that closes a round and opens the next: every one left of the old round is on
          // it, and the quota counts the whole page but can only use the free places, from the
          // recipes the new round may start with (away from the screen, unless the pool is small).
          for (const c of left) expect(got, msg).toContain(c);
          const small = pool.length <= 2 * count;
          const screen = new Set(onScreen);
          const restart = pool.filter((c) => !left.includes(c) && (small || !screen.has(c.id)));
          const reachable = left.filter(isUntried).length + Math.min(count - left.length, restart.filter(isUntried).length);
          expect(got.filter(isUntried).length, msg).toBeGreaterThanOrEqual(Math.min(untriedQuota(count), reachable));
          closing++;
        }
        if (got.some((c) => justCooked(taste, c.id))) expect(pool.length, msg).toBeLessThan(count);
        exclude = r.newRound ? ids(got) : [...exclude, ...ids(got)];
        onScreen = ids(got);
      }
    }
    // The pages that close a round are not a rare corner of the cases.
    expect(closing).toBeGreaterThan(500);
  }, 60_000);

  it("the same data and seed give the same pages, whatever the order of the recipes", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, taste, count } = caseAt(n);
      const reversed = [...cat].reverse();
      const msg = `case ${n}`;
      expect(ids(picksForToday(reversed, DAY, "s", count, taste).map((p) => p.candidate)), msg).toEqual(ids(picksForToday(cat, DAY, "s", count, taste).map((p) => p.candidate)));
      expect(ids(planWheelFill(reversed, count, "w", { taste, meal: DINNER }).map((p) => p.candidate)), msg).toEqual(ids(planWheelFill(cat, count, "w", { taste, meal: DINNER }).map((p) => p.candidate)));
      // Part of a round already seen, the same recipes whatever the order.
      const history = { exclude: ids(cat.filter((_, i) => i % 3 === 0)), onScreen: [] };
      const surprise = (list: readonly Cand[]) => {
        const { fresh, queued } = splitQueued(list, (c) => justCooked(taste, c.id));
        return ids(pickSurprise(fresh, "p", history, count, (c) => surpriseWeightAt(c, taste, DINNER), queued, (c) => neverCooked(taste, c.id)).picked);
      };
      expect(surprise(reversed.filter(isReady)), msg).toEqual(surprise(cat.filter(isReady)));
    }
  }, 60_000);
});
