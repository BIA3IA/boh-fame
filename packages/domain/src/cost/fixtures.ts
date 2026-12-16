import type { Quantity, Unit } from "@boh/contracts";
import type { EngineInput, EngineLine, EngineLot, EngineObservation, EngineProduct, EngineRecipe } from "./engine.ts";

/**
 * Builders for the numeric fixtures of spec §25. Prices are invented to test
 * the software (spec §25: "Negozio Demo"); ids are readable on purpose.
 */
export const NOW = "2026-12-16T12:00:00.000Z";

let seq = 0;
const uid = (prefix: string) => `${prefix}-${String(++seq).padStart(4, "0")}`;

export function line(name: string, ingredientId: string | null, value: string | null, unit: Unit | null, extra: Partial<EngineLine> = {}): EngineLine {
  return {
    lineId: extra.lineId ?? uid(`line-${name}`),
    position: extra.position ?? seq,
    name,
    ingredientId,
    ingredientName: ingredientId ? name : null,
    baseDimension: unit === "piece" ? "count" : unit === "ml" || unit === "l" ? "volume" : "mass",
    quantityKind: value === null ? "to_taste" : "exact",
    quantityMin: value,
    quantityMax: value,
    unit: value === null ? null : unit,
    unitText: null,
    scaling: value === null ? "to_taste" : "linear",
    optional: false,
    alternativeGroup: null,
    ...extra,
  };
}

export function recipe(lines: EngineLine[], scale = "1", extra: Partial<EngineRecipe> = {}): EngineRecipe {
  return { recipeVersionId: uid("rv"), scale, lines, selectedAlternativeIds: [], selectedOptionalIds: [], quantityOverrides: {}, ...extra };
}

export function product(ingredientId: string, usable: Quantity, extra: Partial<EngineProduct> = {}): EngineProduct {
  return {
    productId: extra.productId ?? uid(`prod-${ingredientId}`),
    name: `${ingredientId} ${usable.value} ${usable.unit}`,
    brand: null,
    packageLabel: `${usable.value} ${usable.unit}`,
    ingredientIds: [ingredientId],
    usable,
    variableWeight: false,
    increment: null,
    ...extra,
  };
}

export function observation(p: EngineProduct, priceCents: number, extra: Partial<EngineObservation> = {}): EngineObservation {
  return {
    observationId: uid("obs"),
    productId: p.productId,
    priceCents,
    observedAt: "2026-12-16T09:00:00.000Z",
    observedAtPrecision: "instant",
    sourceType: "demo",
    availability: "available",
    promotion: null,
    validUntil: null,
    maxAgeHours: 24,
    ...extra,
  };
}

export function lot(ingredientId: string, quantity: Quantity | null, extra: Partial<EngineLot> = {}): EngineLot {
  return {
    lotId: uid("lot"),
    ingredientId,
    state: quantity ? "known" : "present_unknown",
    quantity,
    expiresOn: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...extra,
  };
}

export function input(extra: Partial<EngineInput>): EngineInput {
  return {
    now: NOW,
    recipes: [],
    lots: null,
    products: [],
    observations: [],
    conversions: [],
    excludedIngredients: [],
    loyaltyEligibility: false,
    productOverrides: {},
    confirmations: [],
    budget: null,
    people: null,
    evaluationMode: "demo",
    ...extra,
  };
}

/** Fixture A (spec §25.1): pasta, guanciale, uova, pecorino for 2. */
export function fixtureA() {
  const products = [
    product("pasta", { value: "500", unit: "g" }, { productId: "p-pasta" }),
    product("guanciale", { value: "150", unit: "g" }, { productId: "p-guanciale" }),
    product("uova", { value: "6", unit: "piece" }, { productId: "p-uova" }),
    product("pecorino", { value: "200", unit: "g" }, { productId: "p-pecorino" }),
  ];
  const prices = [120, 300, 270, 380];
  const observations = products.map((p, i) => observation(p, prices[i]!));
  const lines = [
    line("pasta", "pasta", "200", "g", { lineId: "l-pasta", position: 1 }),
    line("guanciale", "guanciale", "150", "g", { lineId: "l-guanciale", position: 2 }),
    line("uova", "uova", "2", "piece", { lineId: "l-uova", position: 3 }),
    line("pecorino", "pecorino", "60", "g", { lineId: "l-pecorino", position: 4 }),
  ];
  return { products, observations, lines };
}
