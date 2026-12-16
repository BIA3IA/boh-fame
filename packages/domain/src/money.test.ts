import { describe, expect, it } from "vitest";
import { formatEuro, roundCents, sumKnownCents } from "./money.ts";
import { D } from "./decimal.ts";

describe("money", () => {
  it("rounds exact cents half up", () => {
    expect(roundCents(new D("137.5"))).toBe(138);
    expect(roundCents(new D("137.49"))).toBe(137);
  });

  it("never turns an unknown price into zero", () => {
    expect(sumKnownCents([120, null, 200])).toBeNull();
    expect(sumKnownCents([120, 200])).toBe(320);
    expect(sumKnownCents([])).toBe(0);
  });

  it("formats euros the Italian way", () => {
    expect(formatEuro(340).replace(/ /g, " ")).toBe("3,40 €");
  });
});
