import { describe, expect, it } from "vitest";
import { IncompatibleDimensionsError, addBase, compareBase, fromBase, shortfall, toBase } from "./quantity.ts";
import { D, parseItalianNumber, toDecimalString } from "./decimal.ts";

describe("quantities", () => {
  it("normalizes display units to base units exactly", () => {
    expect(fromBase(toBase({ value: "1.25", unit: "kg" }))).toEqual({ value: "1250", unit: "g" });
    expect(fromBase(toBase({ value: "33", unit: "cl" }))).toEqual({ value: "330", unit: "ml" });
    expect(fromBase(toBase({ value: "250", unit: "mg" }))).toEqual({ value: "0.25", unit: "g" });
  });

  it("refuses to mix mass and volume without a registered conversion (AC-13)", () => {
    const ml = toBase({ value: "200", unit: "ml" });
    const g = toBase({ value: "200", unit: "g" });
    expect(() => shortfall(g, ml)).toThrow(IncompatibleDimensionsError);
    expect(() => addBase(g, ml)).toThrow(IncompatibleDimensionsError);
  });

  it("computes the shortfall and never goes negative (AC-11)", () => {
    const need = toBase({ value: "200", unit: "g" });
    expect(fromBase(shortfall(need, toBase({ value: "50", unit: "g" })))).toEqual({ value: "150", unit: "g" });
    expect(fromBase(shortfall(need, toBase({ value: "1", unit: "kg" })))).toEqual({ value: "0", unit: "g" });
  });

  it("adds without float drift", () => {
    const a = toBase({ value: "0.1", unit: "l" });
    const b = toBase({ value: "0.2", unit: "l" });
    expect(compareBase(addBase(a, b), toBase({ value: "300", unit: "ml" }))).toBe(0);
  });
});

describe("italian numbers", () => {
  it.each([
    ["1,5", "1.5"],
    ["1.5", "1.5"],
    ["1.000,5", "1000.5"],
    ["½", "0.5"],
    ["1 ½", "1.5"],
    ["3/4", "0.75"],
    ["12", "12"],
  ])("parses %s", (input, expected) => {
    expect(toDecimalString(parseItalianNumber(input)!)).toBe(expected);
  });

  it("returns null for text that is not a number", () => {
    expect(parseItalianNumber("q.b.")).toBeNull();
    expect(parseItalianNumber("1/0")).toBeNull();
  });

  it("rejects negative quantities on serialization", () => {
    expect(() => toDecimalString(new D(-1))).toThrow(RangeError);
  });
});
