import type { Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { recordedOf, type RestockLot, restockFromFacts } from "./restock.ts";

const OIL = "oil";
const MILK = "milk";
const SALT = "salt";
const q = (value: string, unit: Quantity["unit"]): Quantity => ({ value, unit });
const lot = (ingredientId: string, over: Partial<RestockLot> = {}): RestockLot => ({ ingredientId, quantityState: "known", quantity: q("500", "ml"), lastEvent: null, ...over });
const absent = (ingredientId: string, lastEvent: RestockLot["lastEvent"] = null): RestockLot => lot(ingredientId, { quantityState: "absent", quantity: null, lastEvent });
const none = new Map<string, Quantity>();

describe("restockFromFacts (frigo.md §5.5, step 3)", () => {
  it("only staples, and only for a fact: finished, thrown away, missing or under the threshold", () => {
    const out = restockFromFacts({
      staples: [
        { ingredientId: OIL, threshold: null },
        { ingredientId: MILK, threshold: null },
        { ingredientId: SALT, threshold: null },
        { ingredientId: "pasta", threshold: null },
      ],
      lots: [
        absent(OIL, { type: "finished", at: "2026-12-19T10:00:00Z" }),
        absent(MILK, { type: "discarded", at: "2026-12-19T10:00:00Z" }),
        lot("pasta"),
        // Not a staple: finished, and nothing to say about it.
        absent("rice"),
      ],
      lastPackage: none,
    });
    expect(out.map((e) => [e.ingredientId, e.reason])).toEqual([
      [OIL, "finished"],
      [MILK, "discarded"],
      [SALT, "missing"],
    ]);
  });

  it("with several lots, only when every one is finished; the latest event says which", () => {
    const at = (d: string) => `2026-12-${d}T10:00:00Z`;
    // The milk that expired went in the bin, but another bottle is there: not to buy.
    expect(restockFromFacts({ staples: [{ ingredientId: MILK, threshold: null }], lots: [absent(MILK, { type: "discarded", at: at("18") }), lot(MILK)], lastPackage: none })).toEqual([]);
    const both = restockFromFacts({
      staples: [{ ingredientId: MILK, threshold: null }],
      lots: [absent(MILK, { type: "discarded", at: at("18") }), absent(MILK, { type: "finished", at: at("19") })],
      lastPackage: none,
    });
    expect(both).toMatchObject([{ reason: "finished", lastEventAt: at("19") }]);
    // Used up by a recipe (no «Finito» event): still finished.
    expect(restockFromFacts({ staples: [{ ingredientId: MILK, threshold: null }], lots: [absent(MILK)], lastPackage: none })).toMatchObject([{ reason: "finished", lastEventAt: null }]);
  });

  it("unknown stays unknown: a lot «c'è, non so quanto» keeps it out, even with a threshold", () => {
    const out = restockFromFacts({
      staples: [{ ingredientId: OIL, threshold: q("500", "ml") }],
      lots: [lot(OIL, { quantityState: "present_unknown", quantity: null }), lot(OIL, { quantity: q("100", "ml") })],
      lastPackage: none,
    });
    expect(out).toEqual([]);
  });

  it("under the threshold by the recorded amount, in the base dimension; at the threshold is enough", () => {
    const staples = [{ ingredientId: OIL, threshold: q("0.5", "l") }];
    const under = restockFromFacts({ staples, lots: [lot(OIL, { quantity: q("200", "ml") }), lot(OIL, { quantity: q("10", "cl") })], lastPackage: none });
    expect(under).toEqual([{ ingredientId: OIL, reason: "below_threshold", recorded: q("300", "ml"), threshold: q("0.5", "l"), suggested: q("200", "ml"), lastEventAt: null }]);
    expect(restockFromFacts({ staples, lots: [lot(OIL, { quantity: q("500", "ml") })], lastPackage: none })).toEqual([]);
    // Units that do not compare with the threshold: no reason from facts.
    expect(restockFromFacts({ staples, lots: [lot(OIL, { quantity: q("1", "piece") })], lastPackage: none })).toEqual([]);
  });

  it("suggests one package as last time, or what is missing up to the threshold if that is more", () => {
    const pack = new Map([[OIL, q("1", "l")]]);
    expect(restockFromFacts({ staples: [{ ingredientId: OIL, threshold: null }], lots: [absent(OIL)], lastPackage: pack })[0]!.suggested).toEqual(q("1", "l"));
    expect(restockFromFacts({ staples: [{ ingredientId: OIL, threshold: q("500", "ml") }], lots: [], lastPackage: none })[0]!.suggested).toEqual(q("500", "ml"));
    // Nothing says how much: null, never zero.
    expect(restockFromFacts({ staples: [{ ingredientId: OIL, threshold: null }], lots: [], lastPackage: none })[0]!.suggested).toBeNull();
    // Threshold of 2 l, 300 ml left, a 1 l bottle last time: 1,7 l are missing, more than one bottle.
    const big = restockFromFacts({ staples: [{ ingredientId: OIL, threshold: q("2", "l") }], lots: [lot(OIL, { quantity: q("300", "ml") })], lastPackage: pack });
    expect(big[0]!.suggested).toEqual(q("1700", "ml"));
    const small = restockFromFacts({ staples: [{ ingredientId: OIL, threshold: q("500", "ml") }], lots: [lot(OIL, { quantity: q("300", "ml") })], lastPackage: pack });
    expect(small[0]!.suggested).toEqual(q("1", "l"));
    // Finished, with «avvisami sotto 2 l» and a 1 l bottle last time: the threshold, or the new
    // bottle alone would be under it at once. With a 1 l threshold, the bottle.
    const finished = (threshold: Quantity) => restockFromFacts({ staples: [{ ingredientId: OIL, threshold }], lots: [absent(OIL)], lastPackage: pack })[0]!.suggested;
    expect(finished(q("2", "l"))).toEqual(q("2", "l"));
    expect(finished(q("1000", "ml"))).toEqual(q("1", "l"));
  });

  it("an expired lot is still there until somebody throws it away", () => {
    expect(restockFromFacts({ staples: [{ ingredientId: MILK, threshold: null }], lots: [lot(MILK)], lastPackage: none })).toEqual([]);
  });

  it("the same staple twice (two rows merged into one ingredient) is one entry", () => {
    const out = restockFromFacts({ staples: [{ ingredientId: OIL, threshold: null }, { ingredientId: OIL, threshold: null }], lots: [], lastPackage: none });
    expect(out).toHaveLength(1);
  });
});

describe("recordedOf", () => {
  it("sums known lots still there, in one dimension; anything unknown or mixed is null, never zero", () => {
    expect(recordedOf([lot(OIL, { quantity: q("1", "l") }), lot(OIL, { quantity: q("250", "ml") }), absent(OIL)])).toMatchObject({ dimension: "volume" });
    expect(recordedOf([lot(OIL, { quantity: q("1", "l") })])!.value.toString()).toBe("1000");
    expect(recordedOf([absent(OIL)])).toBeNull();
    expect(recordedOf([])).toBeNull();
    expect(recordedOf([lot(OIL, { quantityState: "check_expiry", quantity: null })])).toBeNull();
    expect(recordedOf([lot(OIL), lot(OIL, { quantity: q("2", "piece") })])).toBeNull();
  });
});
