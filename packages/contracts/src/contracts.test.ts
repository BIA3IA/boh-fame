import { describe, expect, it } from "vitest";
import {
  GuidedListCreate,
  ApiError,
  DecimalString,
  ExpirySuggestionsRequest,
  ImportedRecipesQuery,
  ImportLimits,
  ImportsToCheckQuery,
  ImportToCheck,
  IngestProduct,
  IngredientLineInput,
  InventoryEventCreate,
  ListPurchasesCreate,
  ManualPriceCreate,
  Money,
  PantryCreate,
  PantryLotCreate,
  PantryLotOpen,
  PantryLotStillGood,
  PantryOutlook,
  Quote,
  RecipeInput,
  RecipeListQuery,
  ShelfLife,
  ShoppingItem,
  ShoppingListCreate,
  StaplePut,
} from "./index.ts";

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

  it("a row bought for several ingredients says which one goes in; without it the line stays as it was sent", () => {
    const parse = (l: object) => ListPurchasesCreate.safeParse({ operationId: id(9), pantryId: id(2), lines: [{ ...line, ...l }] });
    expect(parse({ ingredientId: id(5) }).data!.lines[0]).toEqual({ ...line, expiresOn: null, ingredientId: id(5) });
    // The server recognises a retry by these very lines: no key may appear by itself.
    expect(JSON.stringify(parse({}).data!.lines[0])).toBe(JSON.stringify({ ...line, expiresOn: null }));
    expect(parse({ ingredientId: "uovo" }).success).toBe(false);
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

describe("«Da tenere sempre» and «Da ricomprare» (frigo.md §5.1, §5.5, §8.2)", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const ts = "2026-12-20T10:00:00.000Z";

  it("marking leaves the threshold alone; null takes it away; a threshold is a positive quantity", () => {
    expect(StaplePut.parse({})).toEqual({});
    expect(StaplePut.parse({ threshold: null })).toEqual({ threshold: null });
    expect(StaplePut.parse({ threshold: { value: "500", unit: "ml" }, expectedVersion: 2 })).toEqual({ threshold: { value: "500", unit: "ml" }, expectedVersion: 2 });
    expect(StaplePut.safeParse({ threshold: { value: "0", unit: "ml" } }).success).toBe(false);
    expect(StaplePut.safeParse({ threshold: { value: "-1", unit: "ml" } }).success).toBe(false);
    expect(StaplePut.safeParse({ threshold: { value: "1", unit: "bottiglia" } }).success).toBe(false);
  });

  it("an outlook: unknown amounts are null, never zero; every reason is named", () => {
    const outlook = {
      pantryId: id(1),
      staples: [{ ingredient: { id: id(2), name: "olio", dimension: "volume" }, threshold: null, recorded: null, version: 0, updatedAt: ts }],
      restock: [{ ingredient: { id: id(2), name: "olio" }, reason: "finished", recorded: null, threshold: null, suggested: null, lastEvent: null, inList: null }],
      expiring: [
        {
          lotId: id(3),
          ingredient: { id: id(2), name: "olio" },
          quantityState: "known",
          quantity: { value: "500", unit: "ml" },
          storage: "pantry",
          openedOn: null,
          expiresOn: "2026-12-22",
          expirySource: "suggested",
          status: "expiring",
          daysLeft: 1,
        },
      ],
    };
    expect(PantryOutlook.parse(outlook)).toEqual(outlook);
    expect(PantryOutlook.safeParse({ ...outlook, restock: [{ ...outlook.restock[0], reason: "estimate" }] }).success).toBe(false);
  });

  it("storage, shelf life, open, still-good and expiry suggestions contracts", () => {
    expect(ShelfLife.parse({ defaultStorage: "fridge", fridge: { closed: { min: 5, max: 7 }, open: { min: 2, max: 3 } } })).toBeTruthy();
    expect(ShelfLife.safeParse({ fridge: { closed: { min: 7, max: 5 } } }).success).toBe(false);
    expect(PantryLotCreate.parse({ ingredientId: id(1), quantityState: "known", quantity: { value: "2", unit: "l" }, storage: "fridge", packageQuantity: { value: "1", unit: "l" } })).toMatchObject({
      storage: "fridge",
      packageQuantity: { value: "1", unit: "l" },
    });
    expect(PantryLotCreate.safeParse({ ingredientId: id(1), quantityState: "known", quantity: { value: "2", unit: "l" }, packageQuantity: { value: "0", unit: "l" } }).success).toBe(false);
    expect(PantryLotOpen.parse({ expectedVersion: 0, expiresOn: "2026-12-23", expirySource: "suggested" })).toBeTruthy();
    expect(PantryLotStillGood.parse({ expectedVersion: 1, expiresOn: "2026-12-25" })).toBeTruthy();
    expect(ExpirySuggestionsRequest.parse({ items: [{ ingredientId: id(1), action: "add", storage: "fridge" }] })).toBeTruthy();
    expect(ExpirySuggestionsRequest.safeParse({ items: [] }).success).toBe(false);
  });

  it("a new list proposes them unless told not to; a purchase says it came from them", () => {
    const body = { recipes: [{ recipeVersionId: id(3) }] };
    expect(ShoppingListCreate.parse(body).restock).toBe(true);
    expect(ShoppingListCreate.parse({ ...body, restock: false }).restock).toBe(false);
    const purchase = { operationId: id(9), type: "purchase", adjustments: [{ ingredientId: id(1), quantity: null, fromRestock: "fact" }] };
    expect(InventoryEventCreate.parse(purchase)).toEqual(purchase);
    expect(InventoryEventCreate.safeParse({ ...purchase, adjustments: [{ ingredientId: id(1), quantity: null, fromRestock: "maybe" }] }).success).toBe(false);
  });

  it("a loaded product keeps «the shop shows no brand» apart from «nobody said»", () => {
    const product = {
      storeExternalId: "negozio-prova",
      externalId: "prodotto-prova",
      name: "Farina 00",
      packageQuantity: { value: "1", unit: "kg" },
      priceCents: 129,
      observedAt: "2026-12-18",
    };
    const brandOf = (sent: object) => IngestProduct.parse({ ...product, ...sent }).brand;
    expect(brandOf({})).toBeUndefined();
    expect(brandOf({ brand: null })).toBeNull();
    // An empty field is what a caller has when it did not look, not what a shop shows.
    expect(brandOf({ brand: "" })).toBeUndefined();
    expect(brandOf({ brand: "  " })).toBeUndefined();
    expect(brandOf({ brand: " Marca Prova " })).toBe("Marca Prova");
    // A placeholder is a brand we don't know: it never becomes «none».
    for (const placeholder of ["Senza marca", "Generico", "N/D", "-"]) expect(brandOf({ brand: placeholder })).toBe(placeholder);
    expect(IngestProduct.safeParse({ ...product, brand: "x".repeat(81) }).success).toBe(false);
  });

  it("a restock row of a list carries its reason, and an ingredient in the shape of a recipe row", () => {
    const row = {
      id: id(4),
      origin: "restock",
      content: { key: `restock:${id(2)}`, requirementIds: [], ingredientId: id(2), name: "olio", department: "spezie_condimenti", required: null, missing: null, hasUnknownPart: true, product: null, uncertainty: "quantity_unknown", recipes: [] },
      restock: { reason: "missing", recorded: null, threshold: null },
      name: "olio",
      quantityText: null,
      department: "spezie_condimenti",
      note: null,
      checked: false,
      checkedAt: null,
      checkVersion: 0,
      checkedBy: null,
      addedBy: null,
      state: "needed",
      topUp: null,
      paidCents: null,
      addedToPantry: null,
      version: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    expect(ShoppingItem.parse(row)).toEqual(row);
  });
});

describe("imports to check (docs/algoritmi/import.md §4.2)", () => {
  it("bounds each group of the list: 20 rows unless asked, never more than 100", () => {
    expect(ImportsToCheckQuery.parse({})).toEqual({ limit: ImportLimits.toCheckPage });
    expect(ImportsToCheckQuery.parse({ limit: "100" }).limit).toBe(ImportLimits.toCheckMax);
    for (const bad of ["0", "101", "1.5", "tutte"]) expect(ImportsToCheckQuery.safeParse({ limit: bad }).success).toBe(false);
    expect(ImportedRecipesQuery.parse({}).limit).toBe(4);
  });

  it("keeps unknown what a page not read yet cannot say", () => {
    const ts = "2026-12-22T10:00:00.000Z";
    const id = "11111111-1111-4111-8111-111111111111";
    const row: ImportToCheck = {
      id,
      position: 0,
      url: "https://ricette.example/pasta.html",
      status: "queued",
      errorCode: null,
      message: null,
      retryable: false,
      sourceName: "Ricette finte",
      sourceRatePerMinute: 6,
      title: null,
      draftId: null,
      draftVersion: null,
      restorableUntil: null,
      recipeId: null,
      updatesExisting: false,
      bookmarkId: null,
      bookmarkTitle: null,
      updatedAt: ts,
      batchId: id,
      batchCreatedAt: ts,
      imageUrl: null,
      author: null,
      ingredientLines: null,
      ingredientsToConfirm: null,
    };
    expect(ImportToCheck.parse(row)).toEqual(row);
    expect(ImportToCheck.safeParse({ ...row, ingredientsToConfirm: undefined }).success).toBe(false);
  });
});

describe("«Fai una lista» (spesa.md §3.6)", () => {
  const ID = "00000000-0000-4000-8000-000000000001";
  it("needs at least one thing to put in the list", () => {
    expect(GuidedListCreate.safeParse({}).success).toBe(false);
    expect(GuidedListCreate.safeParse({ freeItems: ["   "] }).success).toBe(false);
    expect(GuidedListCreate.parse({ freeItems: [" pane "] })).toMatchObject({ houseId: null, calendar: null, restockIngredientIds: [], freeItems: ["pane"], pantryId: null });
    expect(GuidedListCreate.parse({ restockIngredientIds: [ID, ID] }).restockIngredientIds).toEqual([ID]);
    expect(GuidedListCreate.safeParse({ calendar: { calendarId: ID, from: "2026-12-21", to: "2026-12-27" } }).success).toBe(true);
  });
  it("at most 40 lines written by hand", () => {
    expect(GuidedListCreate.safeParse({ freeItems: Array.from({ length: 41 }, (_, i) => `cosa ${i}`) }).success).toBe(false);
  });
});
