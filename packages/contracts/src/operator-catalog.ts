import { z } from "zod";
import { ALLERGEN_KEYS, Allergen } from "./dietary.ts";
import { ProductDoubt } from "./ingest.ts";
import { Department } from "./lists.ts";
import { DecimalString, Dimension, Id, ResolutionStatus, Timestamp, Unit } from "./primitives.ts";
import { IngredientRef } from "./recipes.ts";

/**
 * Catalogue operator queue and user hooks (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a),
 * and the duplicates: suspicious pairs, merge and its undo (§3.6, step 9b).
 */

export const AliasKind = z.enum(["sinonimo", "plurale", "abbreviazione", "regionale", "refuso"]);
export type AliasKind = z.infer<typeof AliasKind>;

export const ALIAS_KIND_LABELS: Record<AliasKind, string> = {
  sinonimo: "Sinonimo",
  plurale: "Plurale",
  abbreviazione: "Abbreviazione",
  regionale: "Regionale",
  refuso: "Refuso",
};

export const DIMENSION_LABELS: Record<Dimension, string> = {
  mass: "Peso (g / kg)",
  volume: "Volume (ml / l)",
  count: "Pezzi",
};

export const CatalogLimits = {
  ingredientName: 80,
  aliasLength: 80,
  privateIngredientsPerPrincipal: 100,
  rejectReason: 200,
} as const;

const optionalNullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v));

// ---------------------------------------------------------------------------
// User-side hooks (§3.4)
// ---------------------------------------------------------------------------

/** POST /ingredients/proposals: a person proposes a new ingredient (private + pending until approved). */
export const ProposeIngredientRequest = z.object({
  name: z.string().trim().min(2, "Scrivi almeno 2 caratteri.").max(CatalogLimits.ingredientName),
  pluralName: optionalNullableText(CatalogLimits.ingredientName),
  baseDimension: Dimension.nullable().optional().default(null),
  department: Department.nullable().optional().default(null),
});
export type ProposeIngredientRequest = z.input<typeof ProposeIngredientRequest>;

export const ProposedIngredientResponse = z.object({
  id: Id,
  name: z.string(),
  pluralName: z.string().nullable(),
  baseDimension: Dimension.nullable(),
  department: Department.nullable(),
  status: z.enum(["pending", "approved"]),
  createdAt: Timestamp,
});
export type ProposedIngredientResponse = z.infer<typeof ProposedIngredientResponse>;

/** PUT /recipes/:id/lines/:lineId/correction: personal override on someone else's public recipe (§3.4, decision 13). */
export const RecipeLineCorrectionRequest = z.object({
  ingredientId: Id,
});
export type RecipeLineCorrectionRequest = z.input<typeof RecipeLineCorrectionRequest>;

export const CorrectionReviewStatus = z.enum(["pending", "approved", "rejected"]);
export type CorrectionReviewStatus = z.infer<typeof CorrectionReviewStatus>;

export const RecipeLineCorrectionResponse = z.object({
  id: Id,
  recipeId: Id,
  lineId: Id,
  ingredient: IngredientRef,
  reviewStatus: CorrectionReviewStatus,
  updatedAt: Timestamp,
});
export type RecipeLineCorrectionResponse = z.infer<typeof RecipeLineCorrectionResponse>;

// ---------------------------------------------------------------------------
// Operator queue (GET /operator/catalog/queue)
// ---------------------------------------------------------------------------

/** Rows per section on opening, and how many «Mostra altri» adds. */
export const OPERATOR_QUEUE_PAGE = 25;

const sectionLimit = z.coerce.number().int().min(1).max(10_000).optional();

/**
 * `limit` holds for every section; a section named here has its own, which «Mostra altri» raises.
 * One growing window, not offsets: rows leave the queue at every action, and offsets would skip some.
 */
export const OperatorQueueQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(OPERATOR_QUEUE_PAGE),
  unrecognized: sectionLimit,
  aliasProposals: sectionLimit,
  dismissedAliases: sectionLimit,
  pendingIngredients: sectionLimit,
  corrections: sectionLimit,
  curatedReviews: sectionLimit,
  products: sectionLimit,
});
export type OperatorQueueSection = Exclude<keyof OperatorQueueQuery, "limit">;
export type OperatorQueueQuery = z.infer<typeof OperatorQueueQuery>;

export const UnrecognizedExample = z.object({
  recipeId: Id,
  recipeTitle: z.string(),
  rawText: z.string(),
});
export type UnrecognizedExample = z.infer<typeof UnrecognizedExample>;

export const UnrecognizedNameItem = z.object({
  normalizedName: z.string(),
  /** Total unresolved occurrences across current revisions. */
  occurrences: z.int().positive(),
  /** Public ready recipes containing this unresolved name. */
  publicRecipeCount: z.int().positive(),
  /** Up to 3 examples, strictly from public recipes (alimenti.md §3.4). */
  examples: z.array(UnrecognizedExample),
});
export type UnrecognizedNameItem = z.infer<typeof UnrecognizedNameItem>;

export const AliasProposalItem = z.object({
  aliasNormalized: z.string(),
  ingredient: IngredientRef,
  /** Distinct people who saved this private alias for the same public ingredient (>= 2). */
  userCount: z.int().min(2),
  latestAt: Timestamp,
});
export type AliasProposalItem = z.infer<typeof AliasProposalItem>;

/** A proposed synonym the operator dismissed: out of the proposals until she undoes it. */
export const DismissedAliasItem = z.object({
  aliasNormalized: z.string(),
  ingredient: IngredientRef,
  dismissedAt: Timestamp,
});
export type DismissedAliasItem = z.infer<typeof DismissedAliasItem>;

export const PendingIngredientItem = z.object({
  id: Id,
  name: z.string(),
  pluralName: z.string().nullable(),
  baseDimension: Dimension.nullable(),
  department: Department.nullable(),
  createdAt: Timestamp,
});
export type PendingIngredientItem = z.infer<typeof PendingIngredientItem>;

export const CorrectionProposalItem = z.object({
  id: Id,
  recipeId: Id,
  recipeTitle: z.string(),
  lineId: Id,
  rawText: z.string(),
  lineName: z.string(),
  currentIngredient: IngredientRef.nullable(),
  proposedIngredient: IngredientRef,
  createdAt: Timestamp,
});
export type CorrectionProposalItem = z.infer<typeof CorrectionProposalItem>;

export const CuratedReviewItem = z.object({
  lineId: Id,
  recipeId: Id,
  recipeTitle: z.string(),
  rawText: z.string(),
  lineName: z.string(),
  current: IngredientRef.nullable(),
  candidates: z.array(IngredientRef),
  markedAt: Timestamp,
});
export type CuratedReviewItem = z.infer<typeof CuratedReviewItem>;

/** A loaded product whose name is not enough to link it to a food (docs/algoritmi/prodotti.md §4). */
export const ProductReviewItem = z.object({
  productId: Id,
  name: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string(),
  /** In how many stores it has a price. */
  stores: z.int().nonnegative(),
  candidates: z.array(IngredientRef.extend({ why: ProductDoubt })),
});
export type ProductReviewItem = z.infer<typeof ProductReviewItem>;

const queueSection = <T extends z.ZodType>(item: T) =>
  z.object({
    total: z.int().nonnegative(),
    items: z.array(item),
  });

export const OperatorCatalogQueue = z.object({
  counts: z.object({
    unrecognized: z.int().nonnegative(),
    aliasProposals: z.int().nonnegative(),
    pendingIngredients: z.int().nonnegative(),
    corrections: z.int().nonnegative(),
    curatedReviews: z.int().nonnegative(),
    products: z.int().nonnegative(),
  }),
  unrecognized: queueSection(UnrecognizedNameItem),
  aliasProposals: queueSection(AliasProposalItem),
  /** Already decided: not in `counts`. */
  dismissedAliases: queueSection(DismissedAliasItem),
  pendingIngredients: queueSection(PendingIngredientItem),
  corrections: queueSection(CorrectionProposalItem),
  curatedReviews: queueSection(CuratedReviewItem),
  products: queueSection(ProductReviewItem),
});
export type OperatorCatalogQueue = z.infer<typeof OperatorCatalogQueue>;

// ---------------------------------------------------------------------------
// Operator actions (all transactional + audited in audit_events)
// ---------------------------------------------------------------------------

export const OperatorAddAliasRequest = z.object({
  alias: z.string().trim().min(2, "Scrivi almeno 2 caratteri.").max(CatalogLimits.aliasLength),
  ingredientId: Id,
  kind: AliasKind.default("sinonimo"),
});
export type OperatorAddAliasRequest = z.input<typeof OperatorAddAliasRequest>;

export const OperatorAddAliasResponse = z.object({
  id: Id,
  aliasNormalized: z.string(),
  ingredient: IngredientRef,
  kind: AliasKind,
  source: z.literal("operatore"),
});
export type OperatorAddAliasResponse = z.infer<typeof OperatorAddAliasResponse>;

/** PUT /operator/catalog/alias-proposals: dismiss a proposed synonym, or undo it. Private aliases stay as they are. */
export const OperatorAliasProposalDecision = z.object({
  aliasNormalized: z.string().min(1).max(CatalogLimits.aliasLength),
  ingredientId: Id,
  decision: z.enum(["dismiss", "restore"]),
});
export type OperatorAliasProposalDecision = z.input<typeof OperatorAliasProposalDecision>;

export const OperatorAliasProposalDecisionResponse = z.object({
  aliasNormalized: z.string(),
  ingredient: IngredientRef,
  dismissed: z.boolean(),
});
export type OperatorAliasProposalDecisionResponse = z.infer<typeof OperatorAliasProposalDecisionResponse>;

export const OperatorApproveIngredientRequest = z.object({
  canonicalName: z.string().trim().min(2, "Scrivi almeno 2 caratteri.").max(CatalogLimits.ingredientName).optional(),
  pluralName: z
    .string()
    .trim()
    .max(CatalogLimits.ingredientName)
    .nullable()
    .optional()
    .transform((v) => (v === "" ? null : v)),
  baseDimension: Dimension.nullable().optional(),
  department: Department.nullable().optional(),
  parentId: Id.nullable().optional(),
  allergens: z
    .array(Allergen)
    .max(ALLERGEN_KEYS.length)
    .refine((a) => new Set(a).size === a.length, "Allergeni duplicati")
    .nullable()
    .optional(),
  mayContain: z
    .array(Allergen)
    .max(ALLERGEN_KEYS.length)
    .refine((a) => new Set(a).size === a.length, "Allergeni duplicati")
    .optional(),
});
export type OperatorApproveIngredientRequest = z.input<typeof OperatorApproveIngredientRequest>;

export const OperatorApproveIngredientResponse = z.object({
  id: Id,
  name: z.string(),
  pluralName: z.string().nullable(),
  baseDimension: Dimension.nullable(),
  department: Department.nullable(),
  parentId: Id.nullable(),
  acceptedByParent: z.boolean(),
  allergens: z.array(Allergen).nullable(),
  mayContain: z.array(Allergen),
  status: z.literal("approved"),
});
export type OperatorApproveIngredientResponse = z.infer<typeof OperatorApproveIngredientResponse>;

export const OperatorRejectIngredientRequest = z.object({
  reason: optionalNullableText(CatalogLimits.rejectReason),
});
export type OperatorRejectIngredientRequest = z.input<typeof OperatorRejectIngredientRequest>;

export const OperatorRejectIngredientResponse = z.object({
  id: Id,
  outcome: z.enum(["kept_private", "deleted"]),
});
export type OperatorRejectIngredientResponse = z.infer<typeof OperatorRejectIngredientResponse>;

export const OperatorCorrectionDecision = z.object({
  decision: z.enum(["accept", "reject"]),
});
export type OperatorCorrectionDecision = z.input<typeof OperatorCorrectionDecision>;

export const OperatorCorrectionDecisionResponse = z.object({
  id: Id,
  reviewStatus: z.enum(["approved", "rejected"]),
});
export type OperatorCorrectionDecisionResponse = z.infer<typeof OperatorCorrectionDecisionResponse>;

export const OperatorCuratedLineReviewResponse = z.object({
  lineId: Id,
  recipeId: Id,
  ingredient: IngredientRef.nullable(),
  resolutionStatus: ResolutionStatus,
});
export type OperatorCuratedLineReviewResponse = z.infer<typeof OperatorCuratedLineReviewResponse>;

/**
 * PUT /operator/catalog/products/:productId/match: any public food, or null for «Nessuno di questi».
 * `expectedIngredientId` is for a link made from the name (GET /operator/catalog/product-links): the
 * food on screen when it was corrected. If the product has another one by now, the answer is 409.
 */
export const OperatorProductMatchRequest = z.object({ ingredientId: Id.nullable(), expectedIngredientId: Id.optional() });
export type OperatorProductMatchRequest = z.input<typeof OperatorProductMatchRequest>;

export const OperatorProductMatchResponse = z.object({ productId: Id, ingredient: IngredientRef.nullable() });
export type OperatorProductMatchResponse = z.infer<typeof OperatorProductMatchResponse>;

/**
 * GET /operator/catalog/product-links: loaded products linked from their name alone. `limit` is one
 * window that grows, as in the queue: a corrected row leaves the list, and an offset would skip one.
 */
export const OperatorProductLinksQuery = z.object({ q: z.string().trim().max(80).optional(), limit: z.coerce.number().int().min(1).max(10_000).default(OPERATOR_QUEUE_PAGE) });
export type OperatorProductLinksQuery = z.input<typeof OperatorProductLinksQuery>;

export const ProductLinkItem = z.object({
  productId: Id,
  name: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string(),
  /** Stores with a price for it. */
  stores: z.number().int().nonnegative(),
  ingredient: IngredientRef,
});
export type ProductLinkItem = z.infer<typeof ProductLinkItem>;

export const OperatorProductLinks = z.object({ total: z.number().int().nonnegative(), items: z.array(ProductLinkItem) });
export type OperatorProductLinks = z.infer<typeof OperatorProductLinks>;

// ---------------------------------------------------------------------------
// Duplicates: suspicious pairs, merge and undo (§3.6, step 9b)
// ---------------------------------------------------------------------------

/**
 * `public`: in everyone's catalogue. `proposal`: waiting in the queue; whose it is stays unsaid
 * (§3.4). `own`: a private food of the operator herself.
 */
export const MergeFoodKind = z.enum(["public", "proposal", "own"]);
export type MergeFoodKind = z.infer<typeof MergeFoodKind>;

export const MergeFood = z.object({
  id: Id,
  name: z.string(),
  kind: MergeFoodKind,
  baseDimension: Dimension.nullable(),
});
export type MergeFood = z.infer<typeof MergeFood>;

export const DuplicateReason = z.enum(["same_name", "close_name"]);
export type DuplicateReason = z.infer<typeof DuplicateReason>;

/** `source` is the one that would go, `target` the one that would stay. */
export const DuplicatePair = z.object({
  source: MergeFood,
  target: MergeFood,
  reason: DuplicateReason,
  /** The two names that look alike, one per food: two aliases, when the canonical names differ. */
  names: z.tuple([z.string(), z.string()]),
});
export type DuplicatePair = z.infer<typeof DuplicatePair>;

/** GET /operator/catalog/duplicates */
export const OperatorDuplicates = z.object({
  pairs: queueSection(DuplicatePair),
  /** «Non sono doppioni», latest first. */
  distinct: queueSection(z.object({ a: IngredientRef, b: IngredientRef })),
});
export type OperatorDuplicates = z.infer<typeof OperatorDuplicates>;

export const OperatorDuplicatesQuery = z.object({ pairs: sectionLimit, distinct: sectionLimit });
export type OperatorDuplicatesQuery = z.infer<typeof OperatorDuplicatesQuery>;

/** PUT /operator/catalog/duplicates: «Non sono doppioni», or undo it. The desired state: twice changes nothing. */
export const OperatorDuplicateDecision = z.object({ aId: Id, bId: Id, decision: z.enum(["distinct", "restore"]) });
export type OperatorDuplicateDecision = z.input<typeof OperatorDuplicateDecision>;
export const OperatorDuplicateDecisionResponse = z.object({ a: IngredientRef, b: IngredientRef, distinct: z.boolean() });
export type OperatorDuplicateDecisionResponse = z.infer<typeof OperatorDuplicateDecisionResponse>;

/** GET /operator/catalog/merges/preview: `sourceId` goes, `targetId` stays. */
export const OperatorMergePreviewQuery = z.object({ sourceId: Id, targetId: Id });

/**
 * What the operator saw in the preview, as a digest: the confirmation sends it back, and if by now
 * the outcome would be another one the answer is 409 and nothing is done.
 */
export const MergeFingerprint = z.string().regex(/^[0-9a-f]{64}$/);
/** POST /operator/catalog/merges */
export const OperatorMergeRequest = OperatorMergePreviewQuery.extend({ fingerprint: MergeFingerprint });
export type OperatorMergeRequest = z.input<typeof OperatorMergeRequest>;
/** POST /operator/catalog/merges/:id/undo */
export const OperatorUnmergeRequest = z.object({ fingerprint: MergeFingerprint });
export type OperatorUnmergeRequest = z.input<typeof OperatorUnmergeRequest>;

const count = z.int().nonnegative();

/**
 * Rows by kind: only how many, never whose. The foods people avoid follow the merge too, but nothing
 * says it here: «one person avoids it», on a proposal, would say something of who wrote it.
 */
export const MergeCounts = z.object({
  aliases: count,
  conversions: count,
  /** Matches with products, those of the price providers included. */
  products: count,
  lots: count,
  staples: count,
  roomItems: count,
  /** Foods of its family (children), which change parent. */
  children: count,
  /** Foods merged earlier into the one that goes. */
  redirects: count,
});
export type MergeCounts = z.infer<typeof MergeCounts>;
export type MergeCountKind = keyof MergeCounts;

/** Why two foods can't be merged this way round: what 422 MERGE_REFUSED carries in `details.reason`. */
export const MergeRefusal = z.enum(["same_food", "target_not_public", "family", "dimensions"]);
export type MergeRefusal = z.infer<typeof MergeRefusal>;

export const MergeWarning = z.enum([
  /** One of the two has no base dimension, so they can't be compared. */
  "dimension_unknown",
  /** Nobody reviewed the allergens of the one that stays: they stay unknown, the other's become «può contenere». */
  "allergens_unknown",
  /** Nobody reviewed those of the one that goes: its recipes will read as the other's, which are known. */
  "source_allergens_unknown",
]);
export type MergeWarning = z.infer<typeof MergeWarning>;

/** A conversion both foods have: the one of `target` holds, the other stays aside. */
export const ConversionConflict = z.object({
  from: z.string(),
  to: Unit,
  size: z.string().nullable(),
  kept: DecimalString,
  left: DecimalString,
});
export type ConversionConflict = z.infer<typeof ConversionConflict>;

export const MergeOutcome = z.object({
  source: MergeFood,
  target: MergeFood,
  moved: MergeCounts,
  /** Rows the target already has: they stay on the merged food, to review. */
  left: MergeCounts,
  conversionConflicts: z.array(ConversionConflict),
  /** Recipe lines on the merged food: never rewritten, they read as the target. */
  recipeLines: count,
  /** Allergens the target gains; the union never removes one. */
  addedAllergens: z.array(Allergen),
  addedMayContain: z.array(Allergen),
  /** What the target has before the merge; null when nobody reviewed it. */
  targetAllergens: z.array(Allergen).nullable(),
  targetMayContain: z.array(Allergen),
  warnings: z.array(MergeWarning),
});
export type MergeOutcome = z.infer<typeof MergeOutcome>;

/** GET /operator/catalog/merges/preview: the merge itself, computed and then thrown away. */
export const MergePreview = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true), outcome: MergeOutcome, fingerprint: MergeFingerprint }),
  z.object({ allowed: z.literal(false), reason: MergeRefusal, message: z.string() }),
]);
export type MergePreview = z.infer<typeof MergePreview>;

/** POST /operator/catalog/merges: 201, or 200 when the two were already merged this way. */
export const OperatorMergeResponse = z.object({ mergeId: Id, outcome: MergeOutcome });
export type OperatorMergeResponse = z.infer<typeof OperatorMergeResponse>;

export const MergeItem = z.object({
  id: Id,
  source: IngredientRef,
  target: IngredientRef,
  mergedAt: Timestamp,
  /** A later merge to undo first: `target` went into something else. */
  blockedBy: IngredientRef.nullable(),
});
export type MergeItem = z.infer<typeof MergeItem>;

/** GET /operator/catalog/merges: those in force, latest first. */
export const OperatorMerges = queueSection(MergeItem);
export type OperatorMerges = z.infer<typeof OperatorMerges>;
export const OperatorMergesQuery = z.object({ limit: sectionLimit });

export const UnmergeOutcome = z.object({
  source: IngredientRef,
  target: IngredientRef,
  /** Rows back where they were. */
  restored: MergeCounts,
  /** Of the restored ones, those edited in between: they go back with the edits. */
  edited: count,
  /**
   * Moved by the merge and not brought back: deleted, moved elsewhere, or mixed with something
   * new meanwhile. Nothing is overwritten.
   */
  left: MergeCounts,
  /**
   * Recipe lines written or linked during the merge, which are all on the target. `restored`: their
   * name is the source's, so they go to it. `unclear`: it could be of either, so they name no food
   * until somebody chooses, and read as «da verificare». Their text never changes.
   */
  recipeLines: z.object({ restored: count, unclear: count }),
  removedAllergens: z.array(Allergen),
  removedMayContain: z.array(Allergen),
});
export type UnmergeOutcome = z.infer<typeof UnmergeOutcome>;

/** POST /operator/catalog/merges/:id/undo; twice gives the same answer. */
export const OperatorUnmergeResponse = z.object({ mergeId: Id, outcome: UnmergeOutcome });
export type OperatorUnmergeResponse = z.infer<typeof OperatorUnmergeResponse>;
/** GET /operator/catalog/merges/:id/undo: the undo itself, computed and then thrown away. */
export const OperatorUnmergePreview = OperatorUnmergeResponse.extend({ fingerprint: MergeFingerprint });
export type OperatorUnmergePreview = z.infer<typeof OperatorUnmergePreview>;
