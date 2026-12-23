export * from "./decimal.ts";
export * from "./quantity.ts";
export * from "./money.ts";
export * from "./ingredient-line.ts";
export * from "./units.ts";
export * from "./scaling.ts";
export * from "./recipe-text.ts";
export * from "./step-markers.ts";
export * from "./duration.ts";
export * from "./recipe-title.ts";

/** Bumped whenever the cost engine changes results for the same snapshot (spec §12.11). */
export const ENGINE_VERSION = "3";
export * from "./cost/engine.ts";
export * from "./cost/rounding.ts";
export * from "./cost/time.ts";
export * from "./wheel.ts";
export * from "./caption.ts";
export * from "./caption-language.ts";
export * from "./lists/departments.ts";
export * from "./lists/build.ts";
export * from "./lists/diff.ts";
export { type FoodsNow, foodsBoughtFor, foodsOfRequirement, lineOfRequirement, NO_MERGES } from "./lists/merged.ts";
export * from "./lists/purchases.ts";
export * from "./search/rank.ts";
export * from "./recommend/index.ts";
export * from "./cooking/timers.ts";
export * from "./rooms/results.ts";
export * from "./rooms/constraints.ts";
export * from "./dietary/allergens.ts";
export * from "./matching/matcher.ts";
export * from "./matching/product-matcher.ts";
export * from "./matching/relink.ts";
export * from "./matching/duplicates.ts";
export * from "./matching/unmerge.ts";
export * from "./places/geo.ts";
export * from "./places/chains.ts";
export * from "./transcript.ts";
export * from "./number-check.ts";
export * from "./barcode/gtin.ts";
export * from "./pantry/restock.ts";
export * from "./pantry/expiry.ts";
// Not exported on purpose: pantry/estimate.ts. Its simulation (`pnpm --filter @boh/domain sim:frigo`)
// misses the goals of docs/algoritmi/frigo.md §9.2, so estimates stay off (docs/decisions.md, «Frigo, passo 5»).
export * from "./calendar/calendar.ts";
export * from "./calendar/leftovers.ts";
export * from "./calendar/table.ts";
export * from "./shopping/week.ts";
export * from "./calendar/vote.ts";
