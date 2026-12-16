import { describe, expect, it } from "vitest";
import { classify, type RankCandidate, type RankOptions, rankCandidates, reasonsFor } from "./rank.ts";
import { pickSurprise } from "./surprise.ts";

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
      "25 minuti totali",
      "Rientra nel budget stimato",
      "Da spendere 3,40 €",
    ]);
    expect(reasonsFor(cand("b", { servings: null, peopleRequested: 4 }), opts()).map((x) => x.kind)).toContain("yield");
  });
});

describe("Sorprendimi (spec §13.5, AC-31)", () => {
  const pool = Array.from({ length: 10 }, (_, i) => ({ id: `r${String(i).padStart(2, "0")}`, category: i % 2 ? "primi" : "dolci" }));

  it("is repeatable with the same seed and history, different with another seed", () => {
    const a = pickSurprise(pool, "seed-1", [], 3).picked.map((c) => c.id);
    expect(pickSurprise([...pool].reverse(), "seed-1", [], 3).picked.map((c) => c.id)).toEqual(a);
    const others = ["seed-2", "seed-3", "seed-4"].map((s) => pickSurprise(pool, s, [], 3).picked.map((c) => c.id).join());
    expect(others.some((o) => o !== a.join())).toBe(true);
  });

  it("never repeats a proposal while fresh candidates remain, then says the pool is used up", () => {
    const seen: string[] = [];
    for (let round = 0; round < 3; round++) {
      const r = pickSurprise(pool, "s", seen, 3);
      expect(r.picked).toHaveLength(3);
      for (const c of r.picked) expect(seen).not.toContain(c.id);
      seen.push(...r.picked.map((c) => c.id));
      expect(r.exhausted).toBe(false);
    }
    const last = pickSurprise(pool, "s", seen, 3);
    expect(last.picked.map((c) => c.id)).toEqual(pool.map((c) => c.id).filter((id) => !seen.includes(id)));
    expect(last.exhausted).toBe(true);
  });

  it("only draws among the given (already filtered) candidates and varies categories first", () => {
    const r = pickSurprise(pool, "x", [], 2);
    for (const c of r.picked) expect(pool).toContainEqual(c);
    expect(new Set(r.picked.map((c) => c.category)).size).toBe(2);
  });
});
