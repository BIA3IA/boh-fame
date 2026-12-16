import { describe, expect, it } from "vitest";
import { parseIsoDurationMinutes } from "./duration.ts";

describe("parseIsoDurationMinutes", () => {
  it.each([
    ["PT20M", 20],
    ["PT1H30M", 90],
    ["PT90M", 90],
    ["P0DT0H45M", 45],
    ["PT0.5H", 30],
    ["PT1H0M30S", 61],
    ["P1D", 1440],
    ["pt15m", 15],
    ["PT0M", 0],
  ])("%s → %s minutes", (input, expected) => {
    expect(parseIsoDurationMinutes(input)).toBe(expected);
  });

  it.each([[""], ["P"], ["PT"], ["20 minuti"], ["P1Y"], ["P1M"], ["PT-5M"], [null], [42], ["P8D"]])("%s → null", (input) => {
    expect(parseIsoDurationMinutes(input)).toBeNull();
  });
});
