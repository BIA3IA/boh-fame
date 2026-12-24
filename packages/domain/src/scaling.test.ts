import { describe, expect, it } from "vitest";
import { D } from "./decimal.ts";
import { bareYield, deriveTotalMinutes, formatQuantityIt, MOST_PEOPLE_UNSAID, parseYield, scaleFactor, scaleLine, type ScalableLine, withoutGuessedPeople } from "./scaling.ts";

const line = (over: Partial<ScalableLine>): ScalableLine => ({
  quantityKind: "exact",
  quantityMin: "200",
  quantityMax: "200",
  unit: "g",
  unitText: null,
  scaling: "linear",
  ...over,
});

describe("parseYield", () => {
  it.each([
    ["4 persone", "servings", "4"],
    ["Dosi per 4 persone", "servings", "4"],
    ["per 2", "servings", "2"],
    ["6 porzioni", "servings", "6"],
    ["4-6 persone", "servings", null],
    ["12 biscotti", "pieces", "12"],
    ["12 bignè", "pieces", "12"],
    ["6 crêpes", "pieces", "6"],
    ["4 o più persone", "unknown", null],
    ["6 persone abbondanti", "unknown", null],
    ["1 kg", "weight", "1000"],
    ["una teglia", "unknown", null],
    // A number alone is people only while it can be a table.
    ["1", "servings", "1"],
    [String(MOST_PEOPLE_UNSAID), "servings", "12"],
    ["13", "unknown", null],
    ["32", "unknown", null],
    ["Dosi per 32", "unknown", null],
    ["30-32", "unknown", null],
    ["4-6", "servings", null],
    ["0", "unknown", null],
    ["20 persone", "servings", "20"],
    ["32 pezzi", "pieces", "32"],
    ["8 servings", "servings", "8"],
    ["", "unknown", null],
  ])("%s → %s %s", (raw, kind, value) => {
    const y = parseYield(raw);
    expect(y.kind).toBe(kind);
    expect(y.value).toBe(value);
  });

  it("AC-06: 12 biscotti stays pieces and cannot be scaled by people", () => {
    const y = parseYield("12 biscotti");
    expect(y).toEqual({ raw: "12 biscotti", kind: "pieces", value: "12" });
    expect(scaleFactor(y, { kind: "servings", value: "12" })).toBeNull();
    expect(scaleFactor(y, { kind: "pieces", value: "24" })?.toString()).toBe("2");
  });

  it("a bare number is told apart from one that says what it counts, and keeps its text", () => {
    expect(bareYield("Dosi per: 32")).toEqual({ text: "32", people: false });
    expect(bareYield(" 6 ")).toEqual({ text: "6", people: true });
    for (const said of ["32 pezzi", "20 persone", "2,5", "una teglia", "", null]) expect(bareYield(said)).toBeNull();
    expect(parseYield("Dosi per 32").raw).toBe("Dosi per 32");
  });

  // Bare numbers seen in imported recipes (24/12/2026): above MOST_PEOPLE_UNSAID none is people.
  it.each(["400", "34", "750", "260", "50", "32", "30", "24", "18", "15", "14"])("«%s» alone is an unknown yield, never a divisor", (raw) => {
    expect(bareYield(raw)).toEqual({ text: raw, people: false });
    expect(withoutGuessedPeople({ raw, kind: "servings", value: raw })).toEqual({ raw, kind: "unknown", value: null });
    expect(scaleFactor(withoutGuessedPeople({ raw, kind: "servings", value: raw }), { kind: "servings", value: "4" })).toBeNull();
  });

  it("takes back only the people that were guessed", () => {
    expect(withoutGuessedPeople({ raw: "32", kind: "servings", value: "32" })).toEqual({ raw: "32", kind: "unknown", value: null });
    for (const y of [parseYield("20 persone"), parseYield("6"), parseYield("32 pezzi"), { raw: null, kind: "servings" as const, value: "32" }]) expect(withoutGuessedPeople(y)).toBe(y);
  });

  it("unknown yield cannot be scaled", () => {
    expect(scaleFactor(parseYield("una teglia"), { kind: "servings", value: "4" })).toBeNull();
  });
});

describe("scaleLine", () => {
  it("scales linear quantities exactly", () => {
    expect(scaleLine(line({}), new D("1.5"))).toMatchObject({ kind: "scaled", min: "300", max: "300", rounding: null });
  });

  it("scales ranges on both ends", () => {
    expect(scaleLine(line({ quantityKind: "range", quantityMax: "250" }), new D(2))).toMatchObject({ min: "400", max: "500" });
  });

  it("proposes explicit rounding for indivisible pieces (1,5 uova → 1 or 2)", () => {
    const r = scaleLine(line({ quantityMin: "1", quantityMax: "1", unit: "piece" }), new D("1.5"));
    expect(r).toMatchObject({ kind: "scaled", min: "1.5", rounding: { theoretical: "1.5", options: ["1", "2"] } });
  });

  it("drops a zero rounding option", () => {
    const r = scaleLine(line({ quantityMin: "1", quantityMax: "1", unit: "piece" }), new D("0.5"));
    expect(r).toMatchObject({ rounding: { options: ["1"] } });
  });

  it("keeps fixed quantities", () => {
    expect(scaleLine(line({ scaling: "fixed", quantityMin: "16", quantityMax: "16" }), new D(3))).toMatchObject({ kind: "fixed", min: "16" });
  });

  it("manual lines keep the original and show the theoretical value to confirm", () => {
    expect(scaleLine(line({ scaling: "manual" }), new D(2))).toMatchObject({ kind: "manual", min: "200", theoreticalMin: "400" });
  });

  it("AC-15: q.b. never becomes a number", () => {
    expect(scaleLine(line({ quantityKind: "to_taste", quantityMin: null, quantityMax: null, scaling: "to_taste" }), new D(2))).toEqual({ kind: "to_taste" });
  });
});

describe("formatQuantityIt", () => {
  it.each([
    ["250", "250", "g", null, "250 g"],
    ["1.5", "1.5", "kg", null, "1,5 kg"],
    ["333.333333", "333.333333", "g", null, "≈ 333 g"],
    ["2", "2", "piece", null, "2"],
    ["1", "1", null, "cucchiaio", "1 cucchiaio"],
    ["3", "3", null, "cucchiaio", "3 cucchiai"],
    ["2", "2", null, "testa", "2 teste"],
    ["1.5", "1.5", null, "cucchiaio", "1,5 cucchiai"],
    ["2", "2", null, "manciatina", "2 manciatina"],
    ["200", "250", "g", null, "200–250 g"],
  ])("%s %s %s %s → %s", (min, max, unit, unitText, expected) => {
    expect(formatQuantityIt(min, max, unit as never, unitText)).toBe(expected);
  });
});

describe("deriveTotalMinutes", () => {
  it("keeps a declared total", () => {
    expect(deriveTotalMinutes({ prepMinutes: 10, cookMinutes: 20, restMinutes: 0, totalMinutes: 25 }, true)).toEqual({ totalMinutes: 25, totalIsDerived: false });
  });
  it("does not add phases that may overlap", () => {
    expect(deriveTotalMinutes({ prepMinutes: 10, cookMinutes: 20, restMinutes: 0, totalMinutes: null }, false).totalMinutes).toBeNull();
  });
  it("derives only when sequential and complete", () => {
    expect(deriveTotalMinutes({ prepMinutes: 10, cookMinutes: 20, restMinutes: 0, totalMinutes: null }, true)).toEqual({ totalMinutes: 30, totalIsDerived: true });
    expect(deriveTotalMinutes({ prepMinutes: 10, cookMinutes: null, restMinutes: 0, totalMinutes: null }, true).totalMinutes).toBeNull();
  });
});
