import { describe, expect, it } from "vitest";
import { classify, type RankCandidate, type RankOptions, rankCandidates, reasonsFor } from "./rank.ts";
import { nextRanked, pickSurprise } from "./surprise.ts";

function cand(id: string, extra: Partial<RankCandidate> = {}): RankCandidate {
  return {
    id,
    title: id,
    totalMinutes: 30,
    difficulty: "easy",
    category: null,
    groups: 5,
    availableGroups: 3,
    extras: { extraMin: 2, extraMax: 2 },
    toConfirm: 0,
    comparableCents: null,
    approxCents: null,
    budget: null,
    cookedRecently: false,
    servings: 2,
    peopleRequested: 2,
    ...extra,
  };
}

const opts = (extra: Partial<RankOptions> = {}): RankOptions => ({ mode: "pantry", maxExtras: null, budget: null, pantry: true, avoidRecent: false, ...extra });

describe("strict vs indicative (spec §13.2, AC-28, AC-29)", () => {
  it("extraMax ≤ limit is strict, extraMin > limit is excluded, otherwise indicative", () => {
    const o = opts({ maxExtras: 2 });
    expect(classify(cand("a", { extras: { extraMin: 1, extraMax: 2 } }), o)).toEqual({ kind: "strict" });
    expect(classify(cand("b", { extras: { extraMin: 3, extraMax: 3 } }), o)).toEqual({ kind: "excluded" });
    const c = classify(cand("c", { extras: { extraMin: 2, extraMax: 5 } }), o);
    expect(c.kind).toBe("indicative");
  });

  it("'massimo zero extra' does not admit an unconfirmed unknown quantity", () => {
    expect(classify(cand("a", { extras: { extraMin: 0, extraMax: 1 } }), opts({ maxExtras: 0 })).kind).toBe("indicative");
    expect(classify(cand("b", { extras: { extraMin: 0, extraMax: 0 } }), opts({ maxExtras: 0 })).kind).toBe("strict");
  });

  it("budget: over is excluded, unknown is indicative when strict, within is strict", () => {
    const o = opts({ budget: { strict: true } });
    expect(classify(cand("a", { budget: { status: "within", reason: null } }), o).kind).toBe("strict");
    expect(classify(cand("b", { budget: { status: "over", reason: null } }), o).kind).toBe("excluded");
    expect(classify(cand("c", { budget: { status: "unknown", reason: "Mancano dei prezzi." } }), o)).toEqual({ kind: "indicative", why: ["Mancano dei prezzi."] });
    expect(classify(cand("d", { budget: { status: "unknown", reason: null } }), opts({ budget: { strict: false } })).kind).toBe("strict");
  });
});

describe("ordering (spec §13.4)", () => {
  it("pantry mode: fewer extras, then fewer to confirm, then comparable cost, then time, then id", () => {
    const list = [
      cand("e", { extras: { extraMin: 1, extraMax: 1 }, toConfirm: 0, comparableCents: null, totalMinutes: 10 }),
      cand("d", { extras: { extraMin: 1, extraMax: 1 }, toConfirm: 0, comparableCents: 300, totalMinutes: 50 }),
      cand("c", { extras: { extraMin: 1, extraMax: 1 }, toConfirm: 1 }),
      cand("b", { extras: { extraMin: 0, extraMax: 2 } }),
      cand("a", { extras: { extraMin: 0, extraMax: 0 } }),
    ];
    expect(rankCandidates(list, { mode: "pantry", avoidRecent: false }).map((c) => c.id)).toEqual(["a", "d", "e", "c", "b"]);
  });

  it("an unknown price is never sorted as 0 €", () => {
    const list = [cand("unknown", { comparableCents: null }), cand("expensive", { comparableCents: 2000 }), cand("free", { comparableCents: 0 })];
    expect(rankCandidates(list, { mode: "budget", avoidRecent: false }).map((c) => c.id)).toEqual(["free", "expensive", "unknown"]);
  });

  it("budget mode puts proven within-budget first; quick mode sorts by time then difficulty; unknown time last", () => {
    const b = [cand("u", { budget: { status: "unknown", reason: null }, comparableCents: 100 }), cand("w", { budget: { status: "within", reason: null }, comparableCents: 900 })];
    expect(rankCandidates(b, { mode: "budget", avoidRecent: false }).map((c) => c.id)).toEqual(["w", "u"]);
    const q = [cand("slow", { totalMinutes: 60 }), cand("none", { totalMinutes: null }), cand("hard", { totalMinutes: 20, difficulty: "hard" }), cand("easy", { totalMinutes: 20, difficulty: "very_easy" })];
    expect(rankCandidates(q, { mode: "quick", avoidRecent: false }).map((c) => c.id)).toEqual(["easy", "hard", "slow", "none"]);
  });

  it("'evita quelle recenti' moves recent recipes after the others without hiding them", () => {
    const list = [cand("a", { cookedRecently: true, extras: { extraMin: 0, extraMax: 0 } }), cand("b")];
    expect(rankCandidates(list, { mode: "pantry", avoidRecent: true }).map((c) => c.id)).toEqual(["b", "a"]);
    expect(rankCandidates(list, { mode: "pantry", avoidRecent: false }).map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("reasons come from the data used for the order", () => {
    const r = reasonsFor(cand("a", { availableGroups: 4, groups: 5, extras: { extraMin: 1, extraMax: 1 }, toConfirm: 2, totalMinutes: 25, comparableCents: 340, budget: { status: "within", reason: null } }), opts());
    expect(r.map((x) => x.text.replace(/\s/g, " "))).toEqual([
      "Hai già 4 ingredienti su 5",
      "1 ingrediente da comprare",
      "2 quantità da confermare",
      "25 minuti in tutto",
      "Rientra nel budget stimato",
      "Da spendere 3,40 €",
    ]);
    expect(reasonsFor(cand("b", { servings: null, peopleRequested: 4 }), opts()).map((x) => x.kind)).toContain("yield");
  });
});

describe("Sorprendimi (spec §13.5, AC-31)", () => {
  const pool = Array.from({ length: 10 }, (_, i) => ({ id: `r${String(i).padStart(2, "0")}`, category: i % 2 ? "primi" : "dolci" }));
  const none = { exclude: [], onScreen: [] };
  const ids = (r: { picked: Array<{ id: string }> }) => r.picked.map((c) => c.id);

  it("is repeatable with the same seed and history, different with another seed", () => {
    const a = ids(pickSurprise(pool, "seed-1", none, 3));
    expect(ids(pickSurprise([...pool].reverse(), "seed-1", none, 3))).toEqual(a);
    const others = ["seed-2", "seed-3", "seed-4"].map((s) => ids(pickSurprise(pool, s, none, 3)).join());
    expect(others.some((o) => o !== a.join())).toBe(true);
  });

  it("never repeats a proposal while fresh candidates remain", () => {
    const seen: string[] = [];
    for (let page = 0; page < 3; page++) {
      const r = pickSurprise(pool, "s", { exclude: seen, onScreen: seen.slice(-3) }, 3);
      expect(r.picked).toHaveLength(3);
      for (const c of r.picked) expect(seen).not.toContain(c.id);
      seen.push(...ids(r));
      expect(r.newRound).toBe(false);
    }
  });

  it("never ends: the last fresh one comes first, then a new round that skips the ones on screen", () => {
    const seen = pool.slice(0, 9).map((c) => c.id);
    const onScreen = seen.slice(-3);
    const r = pickSurprise(pool, "s", { exclude: seen, onScreen }, 3);
    expect(r.newRound).toBe(true);
    expect(r.picked).toHaveLength(3);
    expect(r.picked[0]!.id).toBe("r09");
    for (const c of r.picked) expect(onScreen).not.toContain(c.id);
    expect(new Set(ids(r)).size).toBe(3);
  });

  it("keeps going round after round, every page different from the one before", () => {
    let history: string[] = [];
    let onScreen: string[] = [];
    let rounds = 0;
    const shown = new Map<string, number>();
    for (let page = 0; page < 40; page++) {
      const r = pickSurprise(pool, `s:${page}`, { exclude: history, onScreen }, 3);
      expect(r.picked).toHaveLength(3);
      for (const c of r.picked) expect(onScreen).not.toContain(c.id);
      const next = ids(r);
      // What the page does with the answer: a new round forgets everything but this page.
      history = r.newRound ? next : [...history, ...next];
      if (r.newRound) rounds++;
      onScreen = next;
      for (const id of next) shown.set(id, (shown.get(id) ?? 0) + 1);
    }
    expect(rounds).toBeGreaterThan(5);
    // Every candidate keeps coming back: 120 cards over 10 recipes.
    expect(shown.size).toBe(10);
    for (const n of shown.values()) expect(n).toBeGreaterThanOrEqual(8);
  });

  it("with fewer candidates than a page, shows them all again instead of nothing", () => {
    const two = pool.slice(0, 2);
    const first = pickSurprise(two, "s", none, 3);
    expect([first.picked.length, first.newRound]).toEqual([2, false]);
    const again = pickSurprise(two, "s", { exclude: ids(first), onScreen: ids(first) }, 3);
    expect(again.picked.map((c) => c.id).sort()).toEqual(["r00", "r01"]);
    expect(again.newRound).toBe(true);
    expect(pickSurprise([], "s", { exclude: ["r00"], onScreen: ["r00"] }, 3)).toEqual({ picked: [], newRound: false, poolSize: 0 });
  });

  it("small pools mix: every page is full and the pages don't alternate between the same two", () => {
    for (const size of [4, 5, 6]) {
      const small = pool.slice(0, size);
      let history: string[] = [];
      let onScreen: string[] = [];
      const pages = new Set<string>();
      for (let press = 0; press < 12; press++) {
        const r = pickSurprise(small, `small:${press}`, { exclude: history, onScreen }, 3);
        expect(r.picked).toHaveLength(3);
        expect(r.poolSize).toBe(size);
        const next = ids(r);
        expect([...next].sort()).not.toEqual([...onScreen].sort());
        history = r.newRound ? next : [...history, ...next];
        onScreen = next;
        pages.add([...next].sort().join(","));
      }
      expect(pages.size).toBeGreaterThan(2);
    }
  });

  it("only draws among the given (already filtered) candidates and varies categories first", () => {
    const r = pickSurprise(pool, "x", none, 2);
    for (const c of r.picked) expect(pool).toContainEqual(c);
    expect(new Set(r.picked.map((c) => c.category)).size).toBe(2);
  });

  it("leaves out weight 0 for good and favours heavier weights", () => {
    const never = new Set(["r00", "r01", "r02"]);
    const counts = new Map<string, number>();
    for (let i = 0; i < 2000; i++) {
      const r = pickSurprise(pool, `w${i}`, none, 1, (c) => (never.has(c.id) ? 0 : c.id === "r09" ? 4 : 1));
      for (const c of r.picked) counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
    }
    for (const id of never) expect(counts.get(id)).toBeUndefined();
    // r09 weighs 4 against six others at 1: about 4/10 of the draws, the others about 1/10 each.
    expect(counts.get("r09")!).toBeGreaterThan(650);
    expect(counts.get("r09")!).toBeLessThan(950);
    expect(counts.get("r05")!).toBeGreaterThan(120);
    expect(counts.get("r05")!).toBeLessThan(300);
    // Rounds never bring a weight-0 candidate back.
    const all = pickSurprise(pool, "s", { exclude: pool.map((c) => c.id), onScreen: ["r03", "r04", "r05"] }, 3, (c) => (never.has(c.id) ? 0 : 1));
    for (const c of all.picked) expect(never.has(c.id)).toBe(false);
  });
});

describe("Altre idee: endless in the ranked order", () => {
  const ranked = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
  const page = (exclude: string[], onScreen: string[]) => nextRanked(ranked, { exclude, onScreen }, 3);
  it("takes the next ones in order, then the last ones, then a new round from the top", () => {
    const idsOf = (r: { picked: { id: string }[] }) => r.picked.map((c) => c.id);
    expect(page([], [])).toEqual({ picked: ranked.slice(0, 3), newRound: false, poolSize: 5 });
    // Two left: they close the round, and the top of what was on screen fills the page.
    const closing = page(["a", "b", "c"], ["a", "b", "c"]);
    expect([idsOf(closing), closing.newRound]).toEqual([["d", "e", "a"], true]);
    // The page after a new round remembers only itself: the next ones in order come back.
    expect(idsOf(page(["d", "e", "a"], ["d", "e", "a"]))).toEqual(["b", "c", "a"]);
    // One left: it comes first, then the top of the new round skipping what is on screen,
    // then the top of what was on screen.
    expect(idsOf(page(["a", "b", "c", "d"], ["b", "c", "d"]))).toEqual(["e", "a", "b"]);
  });
});
