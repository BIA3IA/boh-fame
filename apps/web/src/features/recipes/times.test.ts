import { describe, expect, it } from "vitest";
import { type Minutes, proposedTotal, type TimesState, timesState, totalOf } from "./times.ts";

const at = (m: Partial<Minutes>, summed: TimesState["summed"] = null): TimesState => ({ minutes: { prep: "", cook: "", rest: "", total: "", ...m }, summed });
const saved = (prep: number | null, cook: number | null, rest: number | null, total: number | null, totalIsDerived: boolean) => ({ prepMinutes: prep, cookMinutes: cook, restMinutes: rest, totalMinutes: total, totalIsDerived });

describe("the total time (spec §7.5)", () => {
  it("is never worked out by itself: only proposed, with the preparation and another phase", () => {
    expect(totalOf(at({ prep: "10", cook: "15", rest: "0" }))).toEqual({ totalMinutes: null, totalIsDerived: false });
    expect(proposedTotal(at({ prep: "10", cook: "15" }))).toEqual({ minutes: 25, phases: ["prep", "cook"] });
    expect(proposedTotal(at({ cook: "15", rest: "60" }))).toBeNull();
    expect(proposedTotal(at({ prep: "10" }))).toBeNull();
    expect(proposedTotal(at({ prep: "0", cook: "0" }))).toBeNull();
    expect(proposedTotal(at({ prep: "10", cook: "15", total: "20" }))).toBeNull();
  });

  it("agreed to, it is the sum: worked out with every phase known, the person's own with one unknown", () => {
    expect(totalOf(at({ prep: "10", cook: "15", rest: "0" }, ["prep", "cook", "rest"]))).toEqual({ totalMinutes: 25, totalIsDerived: true });
    expect(totalOf(at({ prep: "10", cook: "15" }, ["prep", "cook"]))).toEqual({ totalMinutes: 25, totalIsDerived: false });
    // A number that changes changes the sum; a phase more or less has to be asked again.
    expect(totalOf(at({ prep: "10", cook: "40" }, ["prep", "cook"])).totalMinutes).toBe(50);
    expect(totalOf(at({ prep: "10" }, ["prep", "cook"])).totalMinutes).toBeNull();
    const more = at({ prep: "10", cook: "15", rest: "30" }, ["prep", "cook"]);
    expect(totalOf(more).totalMinutes).toBeNull();
    expect(proposedTotal(more)?.minutes).toBe(55);
    // One written by hand always wins.
    expect(totalOf(at({ prep: "10", cook: "15", total: "20" }, ["prep", "cook"]))).toEqual({ totalMinutes: 20, totalIsDerived: false });
  });

  it("saved times open and save again the same", () => {
    for (const t of [saved(5, 20, 0, 25, true), saved(5, 20, 0, 25, false), saved(10, null, null, 40, false), saved(5, 20, null, null, false), saved(null, null, null, null, false)]) {
      expect(totalOf(timesState(t))).toEqual({ totalMinutes: t.totalMinutes, totalIsDerived: t.totalIsDerived });
    }
    // Said to be worked out, but not the sum of what is there: the number is kept.
    expect(totalOf(timesState(saved(5, 20, null, 30, true))).totalMinutes).toBe(30);
  });
});
