import { describe, expect, it } from "vitest";
import { splitByDietary } from "./dietary/gate.ts";
import { tasteProfile } from "./search/taste.ts";
import { planWheelFill, type WheelFillCandidate } from "./wheel-fill.ts";

const cand = (id: string, over: Partial<WheelFillCandidate> = {}): WheelFillCandidate => ({ id, category: null, dietary: null, ...over });
const ids = (out: Array<{ candidate: { id: string } }>) => out.map((p) => p.candidate.id);
const NOW = new Date("2026-12-18T12:00:00Z");
const DAY = 86_400_000;
const cooked = (recipeId: string, daysAgo: number, feedback: "again" | "meh" | "never" | null = null) => ({ recipeId, category: null, feedback, cookedAt: new Date(NOW.getTime() - daysAgo * DAY) });

describe("splitByDietary (the one allergy filter of search, rooms and the wheel)", () => {
  it("drops and counts what contains something, keeps apart what is to check", () => {
    const out = splitByDietary(["ok", "none", "bad", "check"], (id) => ({ ok: "compatible", none: null, bad: "incompatible", check: "unverified" } as const)[id]);
    expect(out).toEqual({ propose: ["ok", "none"], toCheck: ["check"], excluded: ["bad"] });
  });
});

describe("planWheelFill (Sorprendimi's recommender on the wheel)", () => {
  it("never brings «non rifarei», allergens or what is already on the wheel", () => {
    const taste = tasteProfile([cooked("never", 30, "never")], [], NOW);
    const pool = [cand("never"), cand("allergy", { dietary: "incompatible" }), cand("on-wheel"), cand("ok"), cand("fine", { dietary: "compatible" })];
    const out = planWheelFill(pool, 10, "x", { onWheel: ["on-wheel"], taste });
    expect(ids(out).sort()).toEqual(["fine", "ok"]);
  });

  it("leaves out what was cooked today or in the two days before", () => {
    const taste = tasteProfile([cooked("yesterday", 1, "again"), cooked("two-days", 2), cooked("three-days", 3), cooked("last-week", 7, "again")], [], NOW);
    const pool = ["yesterday", "two-days", "three-days", "last-week"].map((id) => cand(id));
    expect(ids(planWheelFill(pool, 4, "s", { taste })).sort()).toEqual(["last-week", "three-days"]);
  });

  it("puts the ones to check after every safe one, flagged", () => {
    const pool = [cand("check-1", { dietary: "unverified" }), cand("safe-1"), cand("check-2", { dietary: "unverified" }), cand("safe-2")];
    const out = planWheelFill(pool, 3, "c");
    expect(ids(out).slice(0, 2).sort()).toEqual(["safe-1", "safe-2"]);
    expect(out.map((p) => p.toCheck)).toEqual([false, false, true]);
  });

  it("varies the categories before repeating one, and is repeatable with the same seed", () => {
    const pool = [cand("p1", { category: "primi" }), cand("p2", { category: "primi" }), cand("p3", { category: "primi" }), cand("s1", { category: "secondi" }), cand("d1", { category: "dolci" })];
    const out = planWheelFill(pool, 3, "v");
    expect(new Set(out.map((p) => p.candidate.category)).size).toBe(3);
    expect(ids(planWheelFill([...pool].reverse(), 5, "same"))).toEqual(ids(planWheelFill(pool, 5, "same")));
  });

  it("says why with Sorprendimi's words, and favours what was liked", () => {
    const taste = tasteProfile([cooked("liked", 20, "again")], ["saved"], NOW);
    const pool = [cand("liked"), cand("saved"), cand("plain")];
    const out = planWheelFill(pool, 3, "r", { taste });
    expect(out.find((p) => p.candidate.id === "liked")!.reason).toBe("Ti era piaciuta");
    expect(out.find((p) => p.candidate.id === "saved")!.reason).toBe("Tra i tuoi preferiti");
    expect(out.find((p) => p.candidate.id === "plain")!.reason).toBeNull();
    // Over many seeds a liked recipe is drawn first far more often than a plain one.
    let liked = 0;
    let plain = 0;
    for (let i = 0; i < 400; i++) {
      const first = planWheelFill(pool, 1, `seed-${i}`, { taste })[0]!.candidate.id;
      if (first === "liked") liked++;
      if (first === "plain") plain++;
    }
    expect(liked).toBeGreaterThan(plain * 1.5);
  });
});
