import type { RecipeTimes } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { totalTime, totalTimeLabel, yieldLabel } from "./format.ts";

const times = (totalMinutes: number | null, prepMinutes: number | null, cookMinutes: number | null, restMinutes: number | null, totalIsDerived = false): RecipeTimes => ({
  totalMinutes,
  prepMinutes,
  cookMinutes,
  restMinutes,
  activeMinutes: null,
  totalIsDerived,
});

describe("totalTime", () => {
  it("a total that holds is left alone", () => {
    expect(totalTime(times(65, 15, 20, 30))).toEqual({ text: "1 h 5 min", restSaid: false });
    expect(totalTime(times(35, null, null, null))).toEqual({ text: "35 min", restSaid: false });
    expect(totalTime(times(65, 15, 20, 30, true)).text).toBe("1 h 5 min (stimato)");
  });

  it("unknown stays unknown", () => {
    expect(totalTime(times(null, 15, 20, 30)).text).toBe("da verificare");
    // A site's «PT0M» is no time at all.
    expect(totalTime(times(0, null, null, null)).text).toBe("da verificare");
    expect(totalTime(times(0, 15, 20, 30)).text).toBe("da verificare");
    expect(totalTimeLabel(times(0, null, null, null))).toBe("Tempo da verificare");
  });

  it("says the rest the source left out", () => {
    expect(totalTime(times(35, 15, 20, 30))).toEqual({ text: "35 min, più 30 min di riposo", restSaid: true });
    expect(totalTime(times(35, null, null, 720)).text).toBe("35 min, più 12 h di riposo");
  });

  it("when it isn't clear what was left out, gives the sum of the phases", () => {
    expect(totalTime(times(50, 15, 20, 30))).toEqual({ text: "50 min, ma le fasi insieme fanno 1 h 5 min", restSaid: false });
    expect(totalTime(times(20, 15, 20, null)).text).toBe("20 min, ma le fasi insieme fanno 35 min");
    // The cooking time is unknown: the rest may or may not be in the total.
    expect(totalTime(times(40, 15, null, 30))).toEqual({ text: "40 min, ma le fasi insieme fanno almeno 45 min", restSaid: false });
  });
});

describe("yieldLabel", () => {
  it("a number that never says of what is not left alone, nor called people", () => {
    expect(yieldLabel({ raw: "32", kind: "unknown", value: null })).toBe("32, senza unità");
    expect(yieldLabel({ raw: "Dosi per 32", kind: "unknown", value: null })).toBe("32, senza unità");
    expect(yieldLabel({ raw: "una teglia", kind: "unknown", value: null })).toBe("una teglia");
    expect(yieldLabel({ raw: "32 pezzi", kind: "pieces", value: "32" })).toBe("32 pezzi");
  });
});
