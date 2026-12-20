import { describe, expect, it } from "vitest";
import { ApiError, DecimalString, IngredientLineInput, InventoryEventCreate, ListPurchasesCreate, ManualPriceCreate, Money, PantryCreate, Quote, RecipeInput, RecipeListQuery } from "./index.ts";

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

  it("parses a quote and keeps unknown totals as null (spec §20.6)", () => {
    const metric = (cents: number | null) => ({
      totalCents: cents,
      estimatedTotalCents: cents,
      knownSubtotalCents: cents ?? 0,
      eligibleSubtotalCents: cents ?? 0,
      coverage: cents === null ? "partial" : "complete",
      coveredGroups: cents === null ? 3 : 4,
      totalGroups: 4,
      quality: "demo",
      freshness: "fresh",
      unresolved: cents === null ? [{ requirementId: "ing:x:mass", metric: "missing_purchase", reason: "missing_price" }] : [],
    });
    const quote = Quote.parse({
      quoteId: "3f1f6a2e-8c1b-4b7e-9f55-0f2b6a1c9d10",
      engineVersion: "1",
      dataMode: "demo",
      createdAt: "2026-12-16T19:00:00.000Z",
      recheckAfter: "2026-12-16T19:15:00.000Z",
      context: { salesContextId: "00000000-0000-4000-8000-0000000000c1", storeName: "Bottega Demo Alfa", city: null, channel: "physical", fulfillment: "in_store", currency: "EUR", scope: "public" },
      recipes: [],
      pantry: null,
      loyaltyEligibility: false,
      costs: { consumption: metric(552), fullPurchase: metric(1070), missingPurchase: metric(null) },
      budget: { basis: "missing_purchase", mode: "total", amountCents: 1000, totalBudgetCents: 1000, people: null, status: "unknown", reason: null, evaluationMode: "demo" },
      extras: { extraMin: 0, extraMax: 1 },
      requirements: [],
      purchaseLines: [],
      excluded: [],
      unresolvedRequirements: [],
      assumptions: [],
      availability: "unknown",
    });
    expect(quote.costs.missingPurchase.totalCents).toBeNull();
  });

  it("refuses a manual price without a product or with an empty package (spec §11.6)", () => {
    const base = { contextId: "00000000-0000-4000-8000-0000000000c1", priceCents: 120, observedOn: "2026-12-16" };
    expect(ManualPriceCreate.safeParse(base).success).toBe(false);
    const newProduct = { ingredientId: "00000000-0000-4000-8000-0000000000c1", name: "Pasta", packageQuantity: { value: "0", unit: "g" } };
    expect(ManualPriceCreate.safeParse({ ...base, newProduct }).success).toBe(false);
    expect(ManualPriceCreate.safeParse({ ...base, newProduct: { ...newProduct, packageQuantity: { value: "500", unit: "g" } } }).success).toBe(true);
    expect(ManualPriceCreate.safeParse({ ...base, priceCents: -1, newProduct: { ...newProduct, packageQuantity: { value: "500", unit: "g" } } }).success).toBe(false);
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

describe("purchases into a pantry (frigo.md §4.1, A.2)", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const line = { itemId: id(1), quantity: { value: "500", unit: "g" } };

  it("a list's purchases: a browser id without a colon, each row once, unknown is null and never zero", () => {
    const ok = ListPurchasesCreate.parse({ operationId: id(9), pantryId: id(2), lines: [line, { itemId: id(3), quantity: null }] });
    expect(ok.lines[1]).toEqual({ itemId: id(3), quantity: null, expiresOn: null });
    expect(ListPurchasesCreate.safeParse({ operationId: `list:${id(9)}`, pantryId: id(2), lines: [line] }).success).toBe(false);
    expect(ListPurchasesCreate.safeParse({ operationId: id(9), pantryId: id(2), lines: [line, line] }).success).toBe(false);
    expect(ListPurchasesCreate.safeParse({ operationId: id(9), pantryId: id(2), lines: [{ ...line, quantity: { value: "0", unit: "g" } }] }).success).toBe(false);
    expect(ListPurchasesCreate.safeParse({ operationId: id(9), pantryId: id(2), lines: [] }).success).toBe(false);
    expect(ListPurchasesCreate.safeParse({ operationId: id(9), pantryId: id(2), lines: [{ ...line, expiresOn: "22/12/2026" }] }).success).toBe(false);
  });

  it("a purchase event keeps an old body as it was (no defaults added), and takes the new fields", () => {
    const old = { operationId: id(9), type: "purchase", adjustments: [{ ingredientId: id(1), quantity: { value: "1", unit: "l" } }] };
    expect(InventoryEventCreate.parse(old)).toEqual(old);
    const full = InventoryEventCreate.parse({ ...old, adjustments: [{ ingredientId: id(1), quantity: null, packages: 2, packageQuantity: { value: "1", unit: "l" }, expiresOn: "2026-12-29" }] });
    expect(full.adjustments[0]).toMatchObject({ quantity: null, packages: 2 });
    expect(InventoryEventCreate.safeParse({ ...old, adjustments: [{ ingredientId: id(1), quantity: null, packageQuantity: { value: "0", unit: "l" } }] }).success).toBe(false);
    // A consumption still needs a quantity.
    expect(InventoryEventCreate.safeParse({ ...old, type: "consumption", adjustments: [{ ingredientId: id(1), quantity: null }] }).success).toBe(false);
  });
});
