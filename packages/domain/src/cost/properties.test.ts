import { describe, expect, it } from "vitest";
import { D } from "../decimal.ts";
import { computeQuote, type EngineInput, type EngineLot, type EngineObservation, type EngineProduct } from "./engine.ts";
import { input, line, lot, observation, product, recipe } from "./fixtures.ts";

/**
 * Numeric properties of spec §26.3 over seeded random inputs. Assumptions:
 * fixed-size packages, no non-linear promotions, one ingredient per group.
 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
const ING = ["pasta", "riso", "farina", "zucchero", "burro"];

function randomScenario(seed: number) {
  const r = rng(seed);
  const products: EngineProduct[] = [];
  const observations: EngineObservation[] = [];
  for (const ing of ING) {
    for (let k = 0; k < int(r, 1, 3); k++) {
      const p = product(ing, { value: String(int(r, 1, 20) * 50), unit: "g" });
      products.push(p);
      observations.push(observation(p, int(r, 30, 900)));
    }
  }
  const lines = Array.from({ length: int(r, 1, 8) }, () => line(ING[int(r, 0, ING.length - 1)]!, null, String(int(r, 1, 60) * 10), "g")).map((l) => ({
    ...l,
    ingredientId: l.name,
    ingredientName: l.name,
  }));
  const lots: EngineLot[] = Array.from({ length: int(r, 0, 6) }, () => lot(ING[int(r, 0, ING.length - 1)]!, { value: String(int(r, 0, 40) * 25), unit: "g" }));
  return { products, observations, lines, lots, scale: String(int(r, 1, 4)) };
}

const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

describe("numeric properties (spec §26.3)", () => {
  it("no negative residual, enough purchased, no lot over capacity, shares add up", () => {
    for (const seed of SEEDS) {
      const s = randomScenario(seed);
      const res = computeQuote(input({ products: s.products, observations: s.observations, recipes: [recipe(s.lines, s.scale)], lots: s.lots }));
      const used = new Map<string, D>();
      for (const rq of res.requirements) {
        if (rq.missing !== null) expect(new D(rq.missing).gte(0)).toBe(true);
        for (const a of rq.allocations) used.set(a.lotId, (used.get(a.lotId) ?? new D(0)).plus(a.quantity));
      }
      for (const l of s.lots) expect((used.get(l.lotId) ?? new D(0)).lte(l.quantity!.value)).toBe(true);
      for (const pl of res.purchaseLines) {
        expect(new D(pl.purchased.value).gte(pl.needed.value)).toBe(true);
        expect(pl.shares.reduce((x, y) => x + y.cents, 0)).toBe(pl.costCents);
        expect(pl.costCents).toBe(pl.packages * pl.appliedPriceCents);
      }
      const consumptionRows = res.requirements.reduce((x, y) => x + (y.consumptionCents ?? 0), 0);
      expect(consumptionRows).toBe(res.costs.consumption.totalCents);
      for (const m of Object.values(res.costs)) expect(m.totalCents === null || m.totalCents >= 0).toBe(true);
    }
  });

  it("more compatible stock never increases the missing spend of a single group", () => {
    for (const seed of SEEDS) {
      const r = rng(seed * 7);
      const products = [product("pasta", { value: "500", unit: "g" }), product("pasta", { value: "1", unit: "kg" })];
      const obs = [observation(products[0]!, int(r, 50, 300)), observation(products[1]!, int(r, 80, 500))];
      const need = String(int(r, 1, 300) * 10);
      const stock = int(r, 0, 3000);
      const run = (grams: number) =>
        computeQuote(
          input({ products, observations: obs, recipes: [recipe([line("pasta", "pasta", need, "g")])], lots: [lot("pasta", { value: String(grams), unit: "g" })] }),
        ).costs.missingPurchase.totalCents!;
      expect(run(stock + int(r, 0, 1000))).toBeLessThanOrEqual(run(stock));
    }
  });

  it("a larger requirement never lowers the compared outlay of a single group", () => {
    for (const seed of SEEDS) {
      const r = rng(seed * 13);
      const products = [product("riso", { value: String(int(r, 1, 10) * 100), unit: "g" }), product("riso", { value: String(int(r, 1, 10) * 250), unit: "g" })];
      const obs = products.map((p) => observation(p, int(r, 50, 600)));
      const a = int(r, 1, 400) * 10;
      const run = (grams: number) =>
        computeQuote(input({ products, observations: obs, recipes: [recipe([line("riso", "riso", String(grams), "g")])] })).costs.fullPurchase.totalCents!;
      expect(run(a + int(r, 0, 2000))).toBeGreaterThanOrEqual(run(a));
    }
  });

  it("the order of equivalent lines does not change the totals", () => {
    for (const seed of SEEDS) {
      const s = randomScenario(seed);
      const base: Partial<EngineInput> = { products: s.products, observations: s.observations, lots: s.lots };
      const forward = computeQuote(input({ ...base, recipes: [recipe(s.lines.map((l, i) => ({ ...l, position: i })), s.scale)] }));
      const reversed = computeQuote(input({ ...base, recipes: [recipe([...s.lines].reverse().map((l, i) => ({ ...l, position: i })), s.scale)] }));
      expect(reversed.costs).toEqual(forward.costs);
      expect(reversed.extras).toEqual(forward.extras);
    }
  });

  it("a missing price is never turned into zero", () => {
    for (const seed of SEEDS) {
      const s = randomScenario(seed);
      const ingredient = s.lines[0]!.ingredientId!;
      const kept = s.observations.filter((o) => !s.products.some((p) => p.productId === o.productId && p.ingredientIds.includes(ingredient)));
      const res = computeQuote(input({ products: s.products, observations: kept, recipes: [recipe(s.lines, s.scale)] }));
      expect(res.costs.fullPurchase.totalCents).toBeNull();
      expect(res.costs.consumption.totalCents).toBeNull();
      expect(res.costs.fullPurchase.unresolved.some((u) => u.reason === "missing_price" || u.reason === "not_in_store")).toBe(true);
    }
  });
});
