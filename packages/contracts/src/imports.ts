import { z } from "zod";
import { ErrorCode } from "./errors.ts";
import { Id, Limits, ResolutionStatus, Timestamp } from "./primitives.ts";
import { RecipeInput, RecipeLimits, RecipeSummary } from "./recipes.ts";

/** Import limits (spec §8.1, §23.3). The curated selection is server-defined and may exceed the paste limit. */
export const ImportLimits = {
  urlsPerBatch: 20,
  curatedPerBatch: 60,
  activeBatchesPerPrincipal: 5,
} as const;

/** Curated selections offered in the UI ("Importa la selezione consigliata"). */
export const ImportSelectionKey = z.enum(["giallozafferano-casa", "giallozafferano-casa-2", "giallozafferano-classici"]);
export type ImportSelectionKey = z.infer<typeof ImportSelectionKey>;

const ImportUrl = z.string().trim().min(1).max(Limits.url);

/** POST /recipe-imports: pasted URLs (one result each) or a curated selection. */
export const CreateImportRequest = z.union([
  z.object({ urls: z.array(ImportUrl).min(1, "Incolla almeno un link").max(ImportLimits.urlsPerBatch, `Al massimo ${ImportLimits.urlsPerBatch} link per volta`) }).strict(),
  z.object({ selection: ImportSelectionKey }).strict(),
]);
export type CreateImportRequest = z.infer<typeof CreateImportRequest>;

/**
 * One result per input (spec §19.3 import_items):
 * queued → running → ready (draft to review) → imported, or failed / duplicate / cancelled.
 */
export const ImportItemStatus = z.enum(["queued", "running", "ready", "imported", "duplicate", "failed", "cancelled"]);
export type ImportItemStatus = z.infer<typeof ImportItemStatus>;

export const ImportItem = z.object({
  id: Id,
  position: z.int().nonnegative(),
  url: z.string(),
  status: ImportItemStatus,
  /**
   * Classified error (spec §8.7). Duplicates: ALREADY_IMPORTED (yours, unchanged) or
   * DUPLICATE_RECIPE (already in the catalog, public: recipeId links to it).
   */
  errorCode: ErrorCode.nullable(),
  /** Plain Italian, never technical (spec §5.6). */
  message: z.string().nullable(),
  /** Whether "Riprova" makes sense for this failure. */
  retryable: z.boolean(),
  sourceName: z.string().nullable(),
  title: z.string().nullable(),
  draftId: Id.nullable(),
  recipeId: Id.nullable(),
  /** The import updates a recipe you already have: saving creates a new revision. */
  updatesExisting: z.boolean(),
  updatedAt: Timestamp,
});
export type ImportItem = z.infer<typeof ImportItem>;

export const ImportBatchStatus = z.enum(["running", "done", "cancelled"]);
export type ImportBatchStatus = z.infer<typeof ImportBatchStatus>;

export const ImportCounts = z.object({
  total: z.int().nonnegative(),
  pending: z.int().nonnegative(),
  ready: z.int().nonnegative(),
  imported: z.int().nonnegative(),
  duplicate: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  cancelled: z.int().nonnegative(),
});
export type ImportCounts = z.infer<typeof ImportCounts>;

export const ImportBatchSummary = z.object({
  id: Id,
  status: ImportBatchStatus,
  selection: ImportSelectionKey.nullable(),
  counts: ImportCounts,
  createdAt: Timestamp,
});
export type ImportBatchSummary = z.infer<typeof ImportBatchSummary>;

export const ImportBatch = ImportBatchSummary.extend({ items: z.array(ImportItem) });
export type ImportBatch = z.infer<typeof ImportBatch>;

export const ImportBatchList = z.object({ items: z.array(ImportBatchSummary) });
export type ImportBatchList = z.infer<typeof ImportBatchList>;

/**
 * The account's own imported recipes, newest first (the «Importa» page shows the last 3).
 * Imported = owned by the principal and saved from a source page (it has a canonical URL).
 */
export const ImportedRecipesQuery = z.object({ limit: z.coerce.number().int().min(1).max(12).default(3) });
export type ImportedRecipesQuery = z.infer<typeof ImportedRecipesQuery>;

export const ImportedRecipeList = z.object({
  items: z.array(RecipeSummary),
  /** How many imported recipes the account has in all: more than `items` → «Vedi tutte». */
  total: z.number().int().nonnegative(),
});
export type ImportedRecipeList = z.infer<typeof ImportedRecipeList>;

export const RetryImportRequest = z.object({ itemIds: z.array(Id).max(ImportLimits.curatedPerBatch).optional() }).strict();
export type RetryImportRequest = z.infer<typeof RetryImportRequest>;

export const ImportSelection = z.object({
  key: ImportSelectionKey,
  title: z.string(),
  description: z.string(),
  sourceName: z.string(),
  /** false when the source is not importable right now: the button explains why. */
  available: z.boolean(),
  recipes: z.array(z.object({ title: z.string(), url: z.string() })),
});
export type ImportSelection = z.infer<typeof ImportSelection>;

export const ImportSelectionList = z.object({ items: z.array(ImportSelection) });
export type ImportSelectionList = z.infer<typeof ImportSelectionList>;

/** Where a normalized draft field comes from (spec §8.4): original, derived, method, status. */
export const FieldResolution = z.object({
  original: z.string().nullable(),
  method: z.string(),
  status: ResolutionStatus,
});
export type FieldResolution = z.infer<typeof FieldResolution>;

export const ReviewNote = z.object({
  field: z.enum(["title", "yield", "times", "ingredients", "steps", "categories", "attributes", "difficulty", "image"]),
  level: z.enum(["info", "warning"]),
  message: z.string(),
});
export type ReviewNote = z.infer<typeof ReviewNote>;

export const DraftStatus = z.enum(["ready", "committed", "discarded"]);
export type DraftStatus = z.infer<typeof DraftStatus>;

/** GET /recipe-drafts/:id. Never part of the catalog; visible to its owner only. */
export const RecipeDraft = z.object({
  id: Id,
  version: z.int().nonnegative(),
  status: DraftStatus,
  sourceKey: z.string(),
  sourceName: z.string(),
  canonicalUrl: z.string(),
  author: z.string().nullable(),
  /** Hotlinked from the source, never downloaded. */
  imageUrl: z.string().nullable(),
  /** Editable content; may be incomplete (no ingredients yet) until committed. */
  recipe: z.unknown(),
  resolutions: z.record(z.string(), FieldResolution),
  notes: z.array(ReviewNote),
  existingRecipeId: Id.nullable(),
  committedRecipeId: Id.nullable(),
  importedAt: Timestamp,
  batchId: Id.nullable(),
  /** Video drafts (TikTok): link and caption kept for reference during review. */
  video: z
    .object({
      url: z.string(),
      authorName: z.string().nullable(),
      authorUrl: z.string().nullable(),
      caption: z.string().nullable(),
      /** Linked from the platform's CDN for this screen only; never stored in the recipe or downloaded. */
      thumbnailUrl: z.string().nullable(),
      /** How ingredients and steps were read: caption heuristics or AI extraction (then reviewed). */
      extraction: z.enum(["caption", "ai"]),
    })
    .nullable(),
});
export type RecipeDraft = z.infer<typeof RecipeDraft>;

export const PatchDraftRequest = z.object({ expectedVersion: z.int().nonnegative(), recipe: RecipeInput }).strict();
export type PatchDraftRequest = z.input<typeof PatchDraftRequest>;

export const CommitDraftRequest = PatchDraftRequest;
export type CommitDraftRequest = PatchDraftRequest;

export const CommitDraftResponse = z.object({
  recipeId: Id,
  slug: z.string(),
  /** created: new public recipe; revised: new revision of one you had; unchanged: same content, nothing written. */
  outcome: z.enum(["created", "revised", "unchanged"]),
});
export type CommitDraftResponse = z.infer<typeof CommitDraftResponse>;

/**
 * Recipe read from a video caption by the optional AI step (TikTok). The model
 * output is parsed against this schema and then goes through the normal review:
 * it is a suggestion, never a saved recipe.
 */
export const CaptionRecipeExtraction = z.object({
  /** false when the caption does not describe a recipe (or only says "ricetta nel video"). */
  isRecipe: z.boolean(),
  title: z.string().trim().min(1).max(160).nullable(),
  /** Number of people, only when the caption says it. */
  servings: z.int().min(1).max(100).nullable(),
  /** Total time in minutes, only when the caption says it. */
  totalMinutes: z.int().min(1).max(10_080).nullable(),
  /** One ingredient per item, written as in the caption ("200 g di farina"). */
  ingredients: z
    .array(z.object({ section: z.string().trim().max(RecipeLimits.section).nullable(), text: z.string().trim().min(1).max(RecipeLimits.rawLine) }))
    .max(RecipeLimits.ingredientLines),
  steps: z
    .array(z.object({ section: z.string().trim().max(RecipeLimits.section).nullable(), text: z.string().trim().min(1).max(RecipeLimits.stepText) }))
    .max(RecipeLimits.steps),
});
export type CaptionRecipeExtraction = z.infer<typeof CaptionRecipeExtraction>;
