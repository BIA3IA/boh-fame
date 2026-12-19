import { describe, expect, it } from "vitest";
import { pickSurprise } from "./surprise.ts";
import { tasteReason } from "./explain.ts";
import { justCooked, SURPRISE_WEIGHTS, surpriseWeight, tasteProfile, type CookedEntry } from "./taste.ts";

// 18/12/2026 at 20:00 in Rome.
const NOW = new Date("2026-12-18T19:00:00Z");
const daysAgo = (n: number, hourUtc = 12) => new Date(Date.UTC(2026, 11, 18 - n, hourUtc));
const cooked = (recipeId: string | null, category: string | null, n: number, feedback: CookedEntry["feedback"] = null): CookedEntry => ({
  recipeId,
  category,
  feedback,
  cookedAt: daysAgo(n),
});

describe("personal Sorprendimi weights", () => {
  it("is 1 for somebody with no history: the guests' uniform draw", () => {
    const p = tasteProfile([], [], NOW);
    expect(surpriseWeight({ id: "a", category: "primi" }, p)).toBe(1);
    expect(tasteReason({ id: "a", category: "primi" }, p)).toBeNull();
  });

  it("multiplies the starting weights: liked, favourite, so so, never", () => {
    const p = tasteProfile([cooked("liked", "dolci", 30, "again"), cooked("meh", "dolci", 30, "meh"), cooked("no", "dolci", 30, "never")], ["fav", "liked"], NOW);
    const w = (id: string) => surpriseWeight({ id, category: "primi" }, p);
    expect(w("liked")).toBeCloseTo(SURPRISE_WEIGHTS.again * SURPRISE_WEIGHTS.favorite);
    expect(w("fav")).toBeCloseTo(SURPRISE_WEIGHTS.favorite);
    expect(w("meh")).toBeCloseTo(SURPRISE_WEIGHTS.meh);
    expect(w("no")).toBe(0);
    expect(w("other")).toBe(1);
  });

  it("the latest feedback wins: «non rifarei» then «rifarei» brings it back", () => {
    const p = tasteProfile([cooked("a", null, 40, "again"), cooked("a", null, 20, "never"), cooked("b", null, 20, "never"), cooked("b", null, 10, "again"), cooked("b", null, 5)], [], NOW);
    expect(surpriseWeight({ id: "a", category: null }, p)).toBe(0);
    expect(surpriseWeight({ id: "b", category: null }, p)).toBeCloseTo(SURPRISE_WEIGHTS.again);
  });

  it("queues what was eaten in the last three calendar days, and holds back its category", () => {
    const p = tasteProfile([cooked("today", "primi", 0, "again"), cooked("yday", "dolci", 1), cooked("two", "dolci", 2), cooked("old", "secondi", 3)], [], NOW);
    expect(["today", "yday", "two", "old", "never-cooked"].map((id) => justCooked(p, id))).toEqual([true, true, true, false, false]);
    // Being just cooked is the queue, not a weight: liked, same category as today, 2.5 × 0.5.
    expect(surpriseWeight({ id: "today", category: "primi" }, p)).toBeCloseTo(SURPRISE_WEIGHTS.again * SURPRISE_WEIGHTS.sameCategoryAsRecent);
    expect(surpriseWeight({ id: "another", category: "primi" }, p)).toBeCloseTo(SURPRISE_WEIGHTS.sameCategoryAsRecent);
    // Four days ago (three calendar days before today) no longer counts.
    expect(surpriseWeight({ id: "old", category: "secondi" }, p)).toBe(1);
    expect(Object.keys(SURPRISE_WEIGHTS)).not.toContain("cookedRecently");
  });

  it("counts calendar days in Rome, not 24-hour windows", () => {
    // 23:30 in Rome on the 16th: «l'altro ieri».
    const late = { recipeId: "r", category: "dolci", feedback: null, cookedAt: new Date("2026-12-16T22:30:00Z") };
    expect(tasteProfile([late], [], NOW).lastCooked.get("r")).toBe(2);
    // 00:30 in Rome on the 16th is still the 15th in UTC and 67 h ago: «l'altro ieri» all the same.
    const early = { ...late, cookedAt: new Date("2026-12-15T23:30:00Z") };
    expect(tasteProfile([early], [], NOW).lastCooked.get("r")).toBe(2);
  });

  it("a deleted recipe still says what category was eaten", () => {
    const p = tasteProfile([cooked(null, "pizze", 1, "again")], [], NOW);
    expect(surpriseWeight({ id: "x", category: "pizze" }, p)).toBeCloseTo(SURPRISE_WEIGHTS.sameCategoryAsRecent);
    expect(p.feedback.size).toBe(0);
  });
});

describe("one short reason per surprise card", () => {
  const p = tasteProfile([cooked("liked", "dolci", 20, "again"), cooked("yday", "primi", 1)], ["fav", "liked"], NOW);
  it("liked first, then favourite, then variety", () => {
    expect(tasteReason({ id: "liked", category: "dolci" }, p)).toEqual({ kind: "taste", text: "Ti era piaciuta", tone: "good" });
    expect(tasteReason({ id: "fav", category: "dolci" }, p)?.text).toBe("Tra i tuoi preferiti");
    expect(tasteReason({ id: "x", category: "secondi" }, p)?.text).toBe("Qualcosa di diverso da ieri");
    expect(tasteReason({ id: "x", category: "primi" }, p)).toBeNull();
    expect(tasteReason({ id: "x", category: null }, p)).toBeNull();
  });

  it("says today when something was cooked today, and never praises what was just eaten", () => {
    const q = tasteProfile([cooked("liked", "dolci", 0, "again")], ["liked"], NOW);
    expect(tasteReason({ id: "x", category: "primi" }, q)?.text).toBe("Qualcosa di diverso da oggi");
    expect(tasteReason({ id: "liked", category: "dolci" }, q)).toBeNull();
  });
});

describe("the weighted draw end to end", () => {
  const pool = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, category: null }));
  it("is deterministic for the same seed and history, and never proposes «non rifarei»", () => {
    const p = tasteProfile([cooked("a", null, 30, "never"), cooked("b", null, 30, "again")], ["c"], NOW);
    const weight = (c: { id: string; category: string | null }) => surpriseWeight(c, p);
    const one = pickSurprise(pool, "seed", { exclude: [], onScreen: [] }, 3, weight);
    expect(pickSurprise([...pool].reverse(), "seed", { exclude: [], onScreen: [] }, 3, weight)).toEqual(one);
    let history: string[] = [];
    let onScreen: string[] = [];
    let liked = 0;
    for (let page = 0; page < 300; page++) {
      const r = pickSurprise(pool, `seed:${page}`, { exclude: history, onScreen }, 1, weight);
      expect(r.picked.map((c) => c.id)).not.toContain("a");
      const ids = r.picked.map((c) => c.id);
      history = r.newRound ? ids : [...history, ...ids];
      onScreen = ids;
      if (ids[0] === "b") liked++;
    }
    // Rounds of five: each recipe once per round whatever its weight, so b about one in five.
    expect(liked).toBeGreaterThan(40);
  });

  it("puts the liked ones first more often on the first page", () => {
    const p = tasteProfile([cooked("b", null, 30, "again")], ["b"], NOW);
    let first = 0;
    for (let i = 0; i < 1000; i++) if (pickSurprise(pool, `s${i}`, { exclude: [], onScreen: [] }, 1, (c) => surpriseWeight(c, p)).picked[0]!.id === "b") first++;
    // 4.5 against five at 1: about 47 %; the uniform draw would give about 17 %.
    expect(first).toBeGreaterThan(380);
    expect(first).toBeLessThan(560);
  });
});
