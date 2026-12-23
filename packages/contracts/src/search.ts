import { z } from "zod";
import { Budget, BudgetStatus, CostGaps, Coverage, Freshness, MetricQuality } from "./pricing.ts";
import { Id } from "./primitives.ts";
import { Attribute, Category, Difficulty, Occasion, RecipeSummary } from "./recipes.ts";

/**
 * Ordering modes of spec §13.4. Presets only fill the same filter object
 * (spec §13.1); the mode decides the explainable lexicographic order.
 */
export const SearchMode = z.enum(["pantry", "budget", "quick", "catalog"]);
export type SearchMode = z.infer<typeof SearchMode>;

export const SearchFilters = z.object({
  categories: z.array(Category).max(8).default([]),
  difficulty: z.array(Difficulty.exclude(["unknown"])).max(4).default([]),
  occasionTags: z.array(Occasion).max(10).default([]),
  attributes: z.array(Attribute).max(10).default([]),
  /** Unknown total time never passes (spec §7.5, AC-30). */
  maxTotalMinutes: z.int().positive().max(10_080).nullable().default(null),
  /** Groups still to buy (spec §13.2); 0–10. null = no limit. */
  maxExtraIngredients: z.int().min(0).max(10).nullable().default(null),
});
export type SearchFilters = z.input<typeof SearchFilters>;

/**
 * POST /recipe-search (spec §20.4). Pantry, store and budget travel in the
 * body, never in a shareable URL (spec §4.2).
 */
export const RecipeSearchRequest = z.object({
  query: z.string().trim().max(100).default(""),
  mode: SearchMode.default("pantry"),
  people: z.int().positive().max(50).nullable().default(null),
  filters: SearchFilters.default({ categories: [], difficulty: [], occasionTags: [], attributes: [], maxTotalMinutes: null, maxExtraIngredients: null }),
  pantryId: Id.nullable().default(null),
  salesContextId: Id.nullable().default(null),
  budget: Budget.nullable().default(null),
  allowIndicativeResults: z.boolean().default(true),
  /** Penalize recipes cooked in the last 14 days, without hiding them (spec §16.2). */
  avoidRecent: z.boolean().default(false),
  /**
   * Controlled randomness (spec §13.5): a per-session seed draws among the
   * compatible candidates; `exclude` is the history of ids already proposed.
   */
  shuffle: z.object({ seed: z.string().min(1).max(64) }).nullable().default(null),
  exclude: z.array(Id).max(60).default([]),
  /**
   * Ids on screen now. When the fresh candidates run out a new round starts by itself and
   * skips these, so the next proposals always change (docs/decisions.md, «Sorprendimi
   * personale e senza fine»).
   */
  onScreen: z.array(Id).max(48).default([]),
  limit: z.int().min(1).max(48).default(3),
});
export type RecipeSearchRequest = z.input<typeof RecipeSearchRequest>;

/** Data-driven explanation, never a generic compatibility sentence (spec §5.2). */
export const SearchReason = z.object({
  /**
   * `taste`: a personal Sorprendimi's reason (liked, favourite, different from yesterday);
   * `meal`: the meal pushed it («Veloce per un pranzo in settimana», docs/algoritmi/consigli.md §8).
   */
  kind: z.enum(["taste", "meal", "expiry", "pantry", "extras", "to_confirm", "time", "difficulty", "budget", "cost", "recent", "yield"]),
  text: z.string(),
  tone: z.enum(["good", "neutral", "warning"]),
});
export type SearchReason = z.infer<typeof SearchReason>;

/** Compact cost of one card: the missing purchase, labelled (spec §5.1). No quote is stored. */
export const CardEstimate = z.object({
  metric: z.literal("missing_purchase"),
  totalCents: z.int().nonnegative().nullable(),
  estimatedTotalCents: z.int().nonnegative().nullable(),
  knownSubtotalCents: z.int().nonnegative(),
  /** As in `CostMetric`; missing from an older server. */
  estimatedSubtotalCents: z.int().nonnegative().optional(),
  gaps: CostGaps.optional(),
  coverage: Coverage,
  coveredGroups: z.int().nonnegative(),
  totalGroups: z.int().nonnegative(),
  freshness: Freshness,
  quality: MetricQuality.nullable(),
});
export type CardEstimate = z.infer<typeof CardEstimate>;

export const RecipeEvaluation = z.object({
  recipeId: Id,
  recipeVersionId: Id,
  /** Servings used for the evaluation when the recipe yield is in people; else null. */
  servings: z.int().positive().nullable(),
  groups: z.int().nonnegative(),
  availableGroups: z.int().nonnegative(),
  extras: z.object({ extraMin: z.int().nonnegative(), extraMax: z.int().nonnegative() }),
  /** Requirements waiting for "basta / non basta" (spec §5.1: shown apart from the extras). */
  toConfirm: z.int().nonnegative(),
  estimate: CardEstimate.nullable(),
  budget: z.object({ status: BudgetStatus, reason: z.string().nullable() }).nullable(),
  dataMode: z.enum(["provider", "manual", "reference_estimate", "demo"]).nullable(),
});
export type RecipeEvaluation = z.infer<typeof RecipeEvaluation>;

export const SearchResult = z.object({
  recipe: RecipeSummary,
  evaluation: RecipeEvaluation,
  reasons: z.array(SearchReason),
  /** Why a result is only indicative: what we could not prove (spec §27 M4.3). */
  uncertainties: z.array(z.string()),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const RecipeSearchResponse = z.object({
  results: z.array(SearchResult),
  /** Compatible but not proven (uncertain extras, budget not determinable). */
  indicative: z.array(SearchResult),
  /** Strict candidates before `exclude` and `limit`. */
  strictCount: z.int().nonnegative(),
  indicativeCount: z.int().nonnegative(),
  /** Candidates after the catalog filters, before pantry and budget. */
  candidateCount: z.int().nonnegative(),
  /**
   * The fresh strict candidates ran out on this page: it ends the round and starts a new one,
   * which forgets the history except the proposals that were on screen (spec §13.5, adapted).
   */
  newRound: z.boolean(),
  /**
   * How many strict candidates can come out at all: for Sorprendimi without the «non rifarei»
   * ones, and without the just cooked unless they complete the page (they are queued,
   * docs/algoritmi/consigli.md decision 3). Not more than a page: these are the only ones, and
   * pages repeat them.
   */
  roundSize: z.int().nonnegative(),
  /** A budget was asked but there is no store: no economic evaluation (spec §4.2). */
  budgetUnavailable: z.boolean(),
  /**
   * Recipes left out because they contain an allergen or a food the person
   * doesn't eat (signed-in, with a profile). Never relaxed to fill the screen (spec §13.3).
   */
  dietaryExcludedCount: z.int().nonnegative(),
  mode: SearchMode,
});
export type RecipeSearchResponse = z.infer<typeof RecipeSearchResponse>;

/** POST /recipe-estimates: one batch for a catalog page, never one request per card (spec §13.6). */
export const RecipeEstimateRequest = z.object({
  recipeIds: z.array(Id).min(1).max(48),
  pantryId: Id.nullable().default(null),
  salesContextId: Id.nullable().default(null),
  people: z.int().positive().max(50).nullable().default(null),
});
export type RecipeEstimateRequest = z.input<typeof RecipeEstimateRequest>;

export const RecipeEstimateResponse = z.object({ items: z.array(RecipeEvaluation) });
export type RecipeEstimateResponse = z.infer<typeof RecipeEstimateResponse>;
