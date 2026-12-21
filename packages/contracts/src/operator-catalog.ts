import { z } from "zod";
import { ALLERGEN_KEYS, Allergen } from "./dietary.ts";
import { Department } from "./lists.ts";
import { Dimension, Id, ResolutionStatus, Timestamp } from "./primitives.ts";
import { IngredientRef } from "./recipes.ts";

/**
 * Catalogue operator queue and user hooks (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a).
 * Step 9b will add duplicate detection and merge/unmerge (§3.6).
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
  }),
  unrecognized: queueSection(UnrecognizedNameItem),
  aliasProposals: queueSection(AliasProposalItem),
  /** Already decided: not in `counts`. */
  dismissedAliases: queueSection(DismissedAliasItem),
  pendingIngredients: queueSection(PendingIngredientItem),
  corrections: queueSection(CorrectionProposalItem),
  curatedReviews: queueSection(CuratedReviewItem),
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
