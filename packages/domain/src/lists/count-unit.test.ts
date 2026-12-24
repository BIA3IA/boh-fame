import { describe, expect, it } from "vitest";
import { countUnitOf, type LineUnit, type PieceConversion } from "./build.ts";

/** Counted foods shown in their own word (docs/decisions.md, «Lista: dosi scritte e pezzi interi»). */
const AGLIO = "00000000-0000-4000-8000-00000000a001";
const ALLORO = "00000000-0000-4000-8000-00000000a002";
const conversions: PieceConversion[] = [
  { ingredientId: AGLIO, fromUnitText: "spicchio", toUnit: "piece", factor: "0.1" },
  { ingredientId: ALLORO, fromUnitText: "foglia", toUnit: "piece", factor: "1" },
];
const line = (ingredientId: string, unitText: string | null, unit: string | null = null, quantityMax: string | null = "1"): LineUnit => ({ ingredientId, quantityMax, unit, unitText });
const req = (baseUnit: string, ...lineIds: string[]) => ({ baseUnit, lineIds }) as unknown as Parameters<typeof countUnitOf>[0][number];

describe("countUnitOf", () => {
  it("names the word every line used, with what one is worth in pieces", () => {
    const lineUnit = new Map([
      ["a", line(AGLIO, "spicchio")],
      ["b", line(AGLIO, "spicchio", null, "3")],
    ]);
    expect(countUnitOf([req("piece", "a", "b")], { lineUnit, conversions })).toEqual({ unit: "spicchio", pieces: "0.1" });
    expect(countUnitOf([req("piece", "a")], { lineUnit: new Map([["a", line(ALLORO, "foglia")]]), conversions })).toEqual({ unit: "foglia", pieces: "1" });
  });

  it("says nothing when the words differ, a line counts whole pieces, or the food has no conversion", () => {
    const mixed = new Map([
      ["a", line(AGLIO, "spicchio")],
      ["b", line(AGLIO, null, "piece")],
    ]);
    expect(countUnitOf([req("piece", "a", "b")], { lineUnit: mixed, conversions })).toBeUndefined();
    expect(countUnitOf([req("piece", "a")], { lineUnit: new Map([["a", line(AGLIO, "pezzo")]]), conversions })).toBeUndefined();
    expect(countUnitOf([req("piece", "a")], { lineUnit: new Map([["a", line(ALLORO, "spicchio")]]), conversions })).toBeUndefined();
    expect(countUnitOf([req("g", "a")], { lineUnit: new Map([["a", line(AGLIO, "spicchio")]]), conversions })).toBeUndefined();
    expect(countUnitOf([req("piece", "a")], { conversions })).toBeUndefined();
  });

  it("leaves out lines with no amount («q.b.»)", () => {
    const lineUnit = new Map([
      ["a", line(ALLORO, "foglia")],
      ["b", line(ALLORO, null, null, null)],
    ]);
    expect(countUnitOf([req("piece", "a", "b")], { lineUnit, conversions })).toEqual({ unit: "foglia", pieces: "1" });
  });
});
