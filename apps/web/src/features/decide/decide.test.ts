import { describe, expect, it } from "vitest";
import { DEFAULT_CONTEXT } from "../../lib/context.ts";
import { buildRequest, readPresets } from "./DecidePage.tsx";
import { estimateLabel } from "./estimate.ts";

const places = { pantryId: "11111111-1111-4111-8111-111111111111", salesContextId: null };

describe("decide presets (spec §13.1)", () => {
  it("reads only known presets, combinable", () => {
    expect([...readPresets(new URLSearchParams("preset=zero-sbatti,budget,boh"))]).toEqual(["zero-sbatti", "budget"]);
  });

  it("combines presets into one filter object without relaxing the context", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, maxMinutes: 20, maxExtras: 1 }, readPresets(new URLSearchParams("preset=zero-sbatti,svuota-frigo")), places, {
      exclude: [],
      seed: null,
    });
    expect(req.filters).toMatchObject({ difficulty: ["very_easy", "easy"], maxTotalMinutes: 20, maxExtraIngredients: 1 });
    expect(req.mode).toBe("pantry");
    expect(req.limit).toBe(3);
  });

  it("svuota frigo defaults to two extras; zero sbatti caps time at 30", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, maxMinutes: 60 }, readPresets(new URLSearchParams("preset=zero-sbatti,svuota-frigo")), places, {
      exclude: ["a"],
      seed: "s",
    });
    expect(req.filters).toMatchObject({ maxTotalMinutes: 30, maxExtraIngredients: 2 });
    expect(req.shuffle).toEqual({ seed: "s" });
    expect(req.exclude).toEqual(["a"]);
  });

  it("budget preset orders by cost and sends the budget of the context", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, budget: { cents: 1200, mode: "per_person" } }, new Set(["budget"]), places, { exclude: [], seed: null });
    expect(req.mode).toBe("budget");
    expect(req.budget).toMatchObject({ amountCents: 1200, mode: "per_person" });
  });
});

describe("card estimate label", () => {
  const base = { metric: "missing_purchase" as const, knownSubtotalCents: 0, coverage: "complete" as const, freshness: "fresh" as const, quality: null };
  it("never turns an unknown price into zero", () => {
    expect(estimateLabel({ ...base, totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 250, coveredGroups: 2, totalGroups: 3, coverage: "partial" })?.value).toMatch(/\+ \?$/);
    expect(estimateLabel({ ...base, totalCents: null, estimatedTotalCents: null, coveredGroups: 0, totalGroups: 2, coverage: "none" })?.value).toBe("Non calcolabile");
  });
  it("says when there is nothing to buy", () => {
    expect(estimateLabel({ ...base, totalCents: 0, estimatedTotalCents: null, coveredGroups: 0, totalGroups: 0 })?.value).toBe("Hai già tutto");
  });
});
