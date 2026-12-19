import { describe, expect, it } from "vitest";
import { gate, splitQueued } from "./gate.ts";
import { pickSurprise } from "./surprise.ts";
import { justCooked, surpriseWeight, tasteProfile, type CookedEntry } from "./taste.ts";
import { picksForToday, type RecommendCandidate } from "./today.ts";

/**
 * «Appena cucinata» in coda (docs/algoritmi/consigli.md §5.1, decision 3; appendix A.3): a recipe
 * cooked today, yesterday or the day before never comes out while the other safe ones can fill
 * the page, on every surface. The wheel's own cases are in wheel-fill.test.ts.
 */

// 19/12/2026 at 20:00 in Rome.
const NOW = new Date("2026-12-19T19:00:00Z");
const DAY = "2026-12-19";
const cooked = (recipeId: string, daysAgo: number, feedback: CookedEntry["feedback"] = null): CookedEntry => ({
  recipeId,
  category: null,
  feedback,
  cookedAt: new Date(Date.UTC(2026, 11, 19 - daysAgo, 12)),
});
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((c) => c.id);

describe("the gate's queue", () => {
  it("queues only safe ones; allergens stay out, the ones to check stay to check", () => {
    const status = { ok: null, recent: "compatible", bad: "incompatible", check: "unverified", "recent-check": "unverified", "recent-bad": "incompatible" } as const;
    const recent = new Set(["recent", "recent-check", "recent-bad"]);
    const items = (Object.keys(status) as Array<keyof typeof status>).map((id) => ({ id, status: "ready" as const }));
    const out = gate(items, (c) => status[c.id], (c) => recent.has(c.id));
    expect({ propose: ids(out.propose), queued: ids(out.queued), toCheck: ids(out.toCheck), excluded: ids(out.excluded) }).toEqual({
      propose: ["ok"],
      queued: ["recent"],
      toCheck: ["check", "recent-check"],
      excluded: ["bad", "recent-bad"],
    });
    expect(splitQueued([1, 2, 3, 4], (n) => n % 2 === 0)).toEqual({ fresh: [1, 3], queued: [2, 4] });
  });
});

describe("Sorprendimi: the just cooked are out of the rounds", () => {
  const fresh = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, category: null }));
  // Liked and saved: without the queue (×2.5 × 1.8) it would lead most pages.
  const p = tasteProfile([cooked("q", 1, "again"), cooked("old", 30, "again")], ["q"], NOW);
  const weight = (c: { id: string; category: string | null }) => surpriseWeight(c, p);
  const queued = [{ id: "q", category: null }];

  it("never comes out, round after round, while the others fill a page", () => {
    let exclude: string[] = [];
    let onScreen: string[] = [];
    for (let page = 0; page < 200; page++) {
      const r = pickSurprise(fresh, `s:${page}`, { exclude, onScreen }, 3, weight, queued);
      const got = ids(r.picked);
      expect(got).toHaveLength(3);
      expect(got).not.toContain("q");
      expect(r.poolSize).toBe(6);
      exclude = r.newRound ? got : [...exclude, ...got];
      onScreen = got;
    }
  });

  it("completes a page the round can't fill, after the others, every time", () => {
    const two = fresh.slice(0, 2);
    let exclude: string[] = [];
    let onScreen: string[] = [];
    for (let page = 0; page < 20; page++) {
      const r = pickSurprise(two, `t:${page}`, { exclude, onScreen }, 3, weight, queued);
      const got = ids(r.picked);
      expect(got.slice(0, 2).sort()).toEqual(["a", "b"]);
      expect(got[2]).toBe("q");
      expect(r.poolSize).toBe(3);
      exclude = r.newRound ? got : [...exclude, ...got];
      onScreen = got;
    }
    // Nothing fresh at all: the queue is all there is.
    expect(ids(pickSurprise([], "u", { exclude: [], onScreen: [] }, 3, weight, queued).picked)).toEqual(["q"]);
  });

  it("a queue bigger than the places left goes round too: never the same page twice in a row", () => {
    const many = ["q1", "q2", "q3", "q4"].map((id) => ({ id, category: null }));
    for (const freshCount of [0, 1, 2]) {
      let exclude: string[] = [];
      let onScreen: string[] = [];
      const seen = new Set<string>();
      for (let page = 0; page < 200; page++) {
        const r = pickSurprise(fresh.slice(0, freshCount), `m${freshCount}:${page}`, { exclude, onScreen }, 3, weight, many);
        const got = ids(r.picked);
        expect(got).toHaveLength(3);
        // The fresh ones first, every time.
        expect(got.slice(0, freshCount).sort()).toEqual(ids(fresh.slice(0, freshCount)));
        if (page > 0) expect([...got].sort()).not.toEqual([...onScreen].sort());
        for (const id of got) seen.add(id);
        exclude = r.newRound ? got : [...exclude, ...got];
        onScreen = got;
      }
      for (const q of many) expect(seen.has(q.id)).toBe(true);
    }
  });

  it("«non rifarei» stays out of the queue too; without a queue nothing changes", () => {
    const never = tasteProfile([cooked("n", 0, "never")], [], NOW);
    const r = pickSurprise(fresh.slice(0, 1), "v", { exclude: [], onScreen: [] }, 3, (c) => surpriseWeight(c, never), [{ id: "n", category: null }]);
    expect(ids(r.picked)).toEqual(["a"]);
    expect(r.poolSize).toBe(1);
    const history = { exclude: ["a"], onScreen: ["a"] };
    expect(pickSurprise(fresh, "w", history, 3, weight, [])).toEqual(pickSurprise(fresh, "w", history, 3, weight));
  });
});

describe("the home: the just cooked are never the recipe of the day while another can be", () => {
  const cand = (id: string, category: string): RecommendCandidate => ({ id, category, categories: [], totalMinutes: null, occasions: [], produce: [], status: "ready" });
  const CATS = ["primi", "secondi", "dolci", "contorni"];
  const catalog = Array.from({ length: 12 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`, CATS[i % CATS.length]!));
  // r00 just cooked and liked, r01 cooked yesterday, r02 three days ago (no longer recent).
  const taste = tasteProfile([cooked("r00", 0, "again"), cooked("r01", 1), cooked("r02", 3)], ["r00"], NOW);

  it("leaves them out of a page the others can fill", () => {
    for (let d = 0; d < 60; d++) {
      const picks = picksForToday(catalog, DAY, `today:${DAY}:${d}`, 9, taste).map((s) => s.candidate.id);
      expect(picks).toHaveLength(9);
      expect(picks).not.toContain("r00");
      expect(picks).not.toContain("r01");
    }
    expect(justCooked(taste, "r02")).toBe(false);
  });

  it("puts them last when the others are not enough, with no praise", () => {
    for (let d = 0; d < 30; d++) {
      const picks = picksForToday(catalog, DAY, `today:${DAY}:${d}`, 12, taste);
      expect(picks).toHaveLength(12);
      expect(picks.slice(10).map((s) => s.candidate.id).sort()).toEqual(["r00", "r01"]);
      expect(picks.find((s) => s.candidate.id === "r00")!.reason).toBeNull();
    }
    // Only queued ones: one of them is the recipe of the day, the page is still full.
    const only = picksForToday(catalog.slice(0, 2), DAY, "today:only", 9, taste);
    expect(only.map((s) => s.candidate.id).sort()).toEqual(["r00", "r01"]);
  });

  it("guests have no queue: a full page, whatever the input order", () => {
    const guest = picksForToday(catalog, DAY, `today:${DAY}`, 9, null).map((s) => s.candidate.id);
    expect(guest).toHaveLength(9);
    expect(picksForToday([...catalog].reverse(), DAY, `today:${DAY}`, 9, null).map((s) => s.candidate.id)).toEqual(guest);
  });
});
