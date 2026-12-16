import { describe, expect, it } from "vitest";
import { formatClock, remainingSeconds, stepDurations } from "./timers.ts";

describe("explicit durations in steps (spec §16.1)", () => {
  it("reads minutes, ranges, hours, half hours and words", () => {
    expect(stepDurations("Cuocete a fuoco basso per circa 25 minuti.")).toEqual([{ seconds: 1500, label: "25 min" }]);
    expect(stepDurations("cuocete 25-30 minuti")).toEqual([{ seconds: 1500, label: "25–30 min" }]);
    expect(stepDurations("per almeno 2 ore e mezza")).toEqual([{ seconds: 9000, label: "2 h 30 min" }]);
    expect(stepDurations("Cuocete per circa un'ora")).toEqual([{ seconds: 3600, label: "1 h" }]);
    expect(stepDurations("lasciate riposare mezz'ora")).toEqual([{ seconds: 1800, label: "30 min" }]);
    expect(stepDurations("lasciate in frigorifero per 12-16 ore")).toEqual([{ seconds: 43200, label: "12 h–16 h" }]);
    expect(stepDurations("Tostate per 2 minuti, poi dopo 15 minuti unite il sale")).toHaveLength(2);
  });

  it("does not invent a duration from a verb, a temperature or a size", () => {
    expect(stepDurations("Cuocete finché è dorato.")).toEqual([]);
    expect(stepDurations("in forno a 180 °C in una tortiera da 24 cm")).toEqual([]);
    expect(stepDurations("negli ultimi minuti unite la fontina")).toEqual([]);
  });

  it("rebuilds the remaining time from the end instant, never below zero", () => {
    const end = "2026-12-17T10:00:00.000Z";
    expect(remainingSeconds(end, Date.parse("2026-12-17T09:58:30.200Z"))).toBe(90);
    expect(remainingSeconds(end, Date.parse("2026-12-17T10:05:00.000Z"))).toBe(0);
    expect(formatClock(90)).toBe("1:30");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});
