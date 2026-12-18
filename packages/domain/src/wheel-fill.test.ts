import { describe, expect, it } from "vitest";
import { seededRandom } from "./search/surprise.ts";
import { planWheelFill, type WheelFillCandidate } from "./wheel-fill.ts";

const cand = (id: string, extra: Partial<WheelFillCandidate> = {}): WheelFillCandidate => ({
  id,
  category: null,
  favorite: false,
  feedback: null,
  cookedDaysAgo: null,
  dietary: null,
  ...extra,
});
const ids = (picks: Array<{ candidate: WheelFillCandidate }>) => picks.map((p) => p.candidate.id);

describe("planWheelFill", () => {
  it("never brings «non rifarei», recipes cooked in the last days, allergens or excluded ids", () => {
    const pool = [
      cand("never", { feedback: "never" }),
      cand("yesterday", { cookedDaysAgo: 1 }),
      cand("allergy", { dietary: "incompatible" }),
      cand("on-wheel"),
      cand("last-week", { cookedDaysAgo: 7 }),
      cand("ok"),
    ];
    const out = planWheelFill(pool, 10, seededRandom("x"), { exclude: ["on-wheel"] });
    expect(ids(out).sort()).toEqual(["last-week", "ok"]);
  });

  it("puts «rifarei» and favourites first, «così così» and «da controllare» last", () => {
    const pool = [
      cand("meh", { feedback: "meh", category: "a" }),
      cand("check", { dietary: "unverified", category: "b" }),
      cand("plain", { category: "c" }),
      cand("fav", { favorite: true, category: "d" }),
      cand("again", { feedback: "again", category: "e" }),
      cand("both", { feedback: "again", favorite: true, category: "f" }),
    ];
    const out = planWheelFill(pool, 6, seededRandom("seed"));
    expect(ids(out).slice(0, 1)).toEqual(["both"]);
    expect(ids(out).slice(1, 3).sort()).toEqual(["again", "fav"]);
    expect(ids(out)[3]).toBe("plain");
    expect(ids(out).slice(4).sort()).toEqual(["check", "meh"]);
    expect(out.find((p) => p.candidate.id === "fav")!.reason).toBe("favorite");
    expect(out.find((p) => p.candidate.id === "both")!.reason).toBe("again");
    expect(out.find((p) => p.candidate.id === "plain")!.reason).toBeNull();
  });

  it("varies the categories before repeating one, even against taste", () => {
    const pool = [
      cand("p1", { category: "primi", feedback: "again" }),
      cand("p2", { category: "primi", feedback: "again" }),
      cand("p3", { category: "primi", feedback: "again" }),
      cand("s1", { category: "secondi" }),
      cand("d1", { category: "dolci" }),
    ];
    const out = ids(planWheelFill(pool, 3, seededRandom("v")));
    expect(out.filter((id) => id.startsWith("p"))).toHaveLength(1);
    expect(out).toContain("s1");
    expect(out).toContain("d1");
  });

  it("is repeatable with the same random source and independent of input order", () => {
    const pool = Array.from({ length: 20 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`, { category: `c${i % 4}` }));
    const a = ids(planWheelFill(pool, 8, seededRandom("same")));
    const b = ids(planWheelFill([...pool].reverse(), 8, seededRandom("same")));
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(8);
  });

  it("returns fewer than asked when the pool is small, never duplicates", () => {
    const out = planWheelFill([cand("a"), cand("a"), cand("b")], 8, seededRandom("s"));
    expect(ids(out).sort()).toEqual(["a", "b"]);
  });
});
