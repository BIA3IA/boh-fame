import { describe, expect, it } from "vitest";
import { ApiError, DecimalString, IngredientLineInput, Money, PantryCreate, Quote, RecipeInput, RecipeListQuery } from "./index.ts";

describe("wire formats (spec §19.1, §20.1)", () => {
  it("accepts only plain non-negative decimal strings for quantities", () => {
    for (const ok of ["0", "250", "1.5", "0.000001"]) expect(DecimalString.safeParse(ok).success).toBe(true);
    for (const bad of ["-1", "1e3", "1,5", "0.0000001", "", " 2"]) expect(DecimalString.safeParse(bad).success).toBe(false);
  });

  it("keeps money in integer euro cents", () => {
    expect(Money.safeParse({ amountCents: 340, currency: "EUR" }).success).toBe(true);
    expect(Money.safeParse({ amountCents: 3.4, currency: "EUR" }).success).toBe(false);
    expect(Money.safeParse({ amountCents: -1, currency: "EUR" }).success).toBe(false);
    expect(Money.safeParse({ amountCents: 340, currency: "USD" }).success).toBe(false);
  });

  it("enforces the pantry name limit from spec §23.4", () => {
    expect(PantryCreate.safeParse({ name: "  " }).success).toBe(false);
    expect(PantryCreate.parse({ name: "  Casa  " }).name).toBe("Casa");
    expect(PantryCreate.safeParse({ name: "x".repeat(81) }).success).toBe(false);
  });

  it("parses the error envelope example of spec §20.1", () => {
    const parsed = ApiError.parse({
      error: { code: "VERSION_CONFLICT", message: "La lista è stata aggiornata.", currentVersion: 8, retryable: true, requestId: "r" },
    });
    expect(parsed.error.fieldErrors).toEqual({});
  });

  it("parses the abbreviated quote of spec §20.6 and keeps unknown totals as null", () => {
    const metric = (cents: number | null) => ({
      totalCents: cents,
      estimatedTotalCents: cents,
      knownSubtotalCents: cents ?? 0,
      coverage: cents === null ? "partial" : "complete",
      quality: "demo",
      freshness: "fresh",
    });
    const quote = Quote.parse({
      quoteId: "3f1f6a2e-8c1b-4b7e-9f55-0f2b6a1c9d10",
      engineVersion: "1",
      dataMode: "demo",
      context: { salesContextId: "00000000-0000-4000-8000-0000000000c1", channel: "physical", currency: "EUR" },
      costs: { consumption: metric(552), fullPurchase: metric(1070), missingPurchase: metric(null) },
      budget: { basis: "missing_purchase", amountCents: 1000, status: "unknown", evaluationMode: "demo" },
      requirements: [],
      purchaseLines: [],
      unresolvedRequirements: [],
      assumptions: [],
      availability: "unknown",
      createdAt: "2026-12-16T19:00:00.000Z",
    });
    expect(quote.costs.missingPurchase.totalCents).toBeNull();
  });
});

describe("recipe contracts", () => {
  const line = {
    rawText: "sale q.b.",
    section: null,
    name: "sale",
    ingredientId: null,
    quantityKind: "to_taste",
    quantityMin: null,
    quantityMax: null,
    unit: null,
    unitText: null,
    preparationNote: null,
    optional: false,
    alternativeGroup: null,
    scaling: "to_taste",
  } as const;

  it("q.b. lines cannot carry a number", () => {
    expect(IngredientLineInput.safeParse(line).success).toBe(true);
    expect(IngredientLineInput.safeParse({ ...line, quantityMin: "0", quantityMax: "0" }).success).toBe(false);
  });

  it("exact lines need a quantity and a unit", () => {
    const exact = { ...line, quantityKind: "exact", scaling: "linear" };
    expect(IngredientLineInput.safeParse(exact).success).toBe(false);
    expect(IngredientLineInput.safeParse({ ...exact, quantityMin: "2", quantityMax: "2", unit: "piece" }).success).toBe(true);
    expect(IngredientLineInput.safeParse({ ...exact, quantityMin: "3", quantityMax: "2", unit: "piece" }).success).toBe(false);
  });

  it("an alternative group needs at least two branches", () => {
    const recipe = {
      title: "Prova",
      description: null,
      yield: { raw: null, kind: "unknown", value: null },
      times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
      difficulty: "unknown",
      categories: [],
      occasions: [],
      attributes: [],
      ingredients: [{ ...line, alternativeGroup: "a" }],
      steps: [],
    };
    expect(RecipeInput.safeParse(recipe).success).toBe(false);
    expect(RecipeInput.safeParse({ ...recipe, ingredients: [{ ...line, alternativeGroup: "a" }, { ...line, alternativeGroup: "a" }] }).success).toBe(true);
  });

  it("list filters accept comma separated values", () => {
    const q = RecipeListQuery.parse({ category: "primi,secondi", difficulty: "easy" });
    expect(q.category).toEqual(["primi", "secondi"]);
    expect(q.difficulty).toEqual(["easy"]);
    expect(q.limit).toBe(24);
    expect(RecipeListQuery.safeParse({ category: "pizza" }).success).toBe(false);
  });
});
