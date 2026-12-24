import type { RecipeTimes } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { totalTime, totalTimeLabel, yieldFact, yieldLabel } from "./format.ts";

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
  it.each([
    [{ raw: "6", kind: "servings", value: "6" }, "6 persone"],
    [{ raw: "1", kind: "servings", value: "1" }, "1 persona"],
    [{ raw: "per 4", kind: "servings", value: "4" }, "4 persone"],
    [{ raw: "Dosi per 4 persone", kind: "servings", value: "4" }, "4 persone"],
    [{ raw: "Dosi per: 4 persone", kind: "servings", value: "4" }, "4 persone"],
    [{ raw: "Dosi 4 persone", kind: "servings", value: "4" }, "4 persone"],
    [{ raw: "4 porzioni", kind: "servings", value: "4" }, "4 porzioni"],
    [{ raw: null, kind: "servings", value: "2" }, "2 persone"],
    [{ raw: "4-6", kind: "servings", value: null }, "4-6 persone"],
    [{ raw: "per 4 o 6 persone", kind: "servings", value: null }, "4 o 6 persone"],
    [{ raw: "12 biscotti", kind: "pieces", value: "12" }, "12 biscotti"],
    [{ raw: null, kind: "pieces", value: "12" }, "12 pezzi"],
    [{ raw: "500 g", kind: "weight", value: "500" }, "500 g"],
    [{ raw: null, kind: "weight", value: "500" }, "500 g"],
    [{ raw: "1 teglia", kind: "unknown", value: null }, "1 teglia"],
    [{ raw: "circa 20", kind: "unknown", value: null }, "circa 20"],
    [{ raw: null, kind: "unknown", value: null }, "Non indicate"],
    [{ raw: " ", kind: "unknown", value: null }, "Non indicate"],
    [{ raw: "6", kind: "servings", value: null }, "6 persone"],
    [{ raw: "2,5", kind: "servings", value: "2.5" }, "2,5 persone"],
    [{ raw: "10-12", kind: "pieces", value: null }, "10-12 pezzi"],
    [{ raw: "1", kind: "pieces", value: "1" }, "1 pezzo"],
    [{ raw: "500", kind: "weight", value: "500" }, "500 g"],
    [{ raw: "20", kind: "unknown", value: null }, "20, senza unità"],
    [{ raw: "per circa 20 biscotti", kind: "unknown", value: null }, "circa 20 biscotti"],
    [{ raw: "Per il ripieno: una teglia", kind: "unknown", value: null }, "Per il ripieno: una teglia"],
  ] as const)("%j reads «%s»", (y, text) => {
    expect(yieldLabel(y)).toBe(text);
  });

  it("is under «Ricetta per» only when there is a number to read after it", () => {
    expect(yieldFact({ raw: "6", kind: "servings", value: "6" })).toEqual({ label: "Ricetta per", text: "6 persone" });
    expect(yieldFact({ raw: null, kind: "unknown", value: null })).toEqual({ label: "Dosi", text: "Non indicate" });
    expect(yieldFact({ raw: "Per il ripieno", kind: "unknown", value: null })).toEqual({ label: "Dosi", text: "Per il ripieno" });
  });

  it("a number that never says of what is not left alone, nor called people", () => {
    expect(yieldLabel({ raw: "32", kind: "unknown", value: null })).toBe("32, senza unità");
    expect(yieldLabel({ raw: "Dosi per 32", kind: "unknown", value: null })).toBe("32, senza unità");
    expect(yieldLabel({ raw: "una teglia", kind: "unknown", value: null })).toBe("una teglia");
    expect(yieldLabel({ raw: "32 pezzi", kind: "pieces", value: "32" })).toBe("32 pezzi");
    expect(yieldFact({ raw: "32", kind: "unknown", value: null })).toEqual({ label: "Dosi", text: "32, senza unità" });
  });
});
