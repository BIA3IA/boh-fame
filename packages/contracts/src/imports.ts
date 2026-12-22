import { z } from "zod";
import { ErrorCode } from "./errors.ts";
import { Id, Limits, ResolutionStatus, Timestamp } from "./primitives.ts";
import { DraftRecipeInput, ImportedRecipeInput, RecipeInput, RecipeLimits, RecipeSummary } from "./recipes.ts";

/** Import limits (spec §8.1, §23.3). The curated selection is server-defined and may exceed the paste limit. */
export const ImportLimits = {
  urlsPerBatch: 20,
  curatedPerBatch: 60,
  activeBatchesPerPrincipal: 5,
  /** A discarded draft is kept this long, then the nightly cleanup deletes it (`restorableUntil`). */
  discardedDraftDays: 7,
  /** Rows of «Da controllare» in one answer: the first ones, and at most. */
  toCheckPage: 20,
  toCheckMax: 100,
} as const;

/** Curated selections offered in the UI ("Importa la selezione consigliata"). */
export const ImportSelectionKey = z.enum(["giallozafferano-casa", "giallozafferano-casa-2", "giallozafferano-classici"]);
export type ImportSelectionKey = z.infer<typeof ImportSelectionKey>;

const ImportUrl = z.string().trim().min(1).max(Limits.url);

/**
 * POST /recipe-imports: pasted lines (one result each, in order, repeats and non-links
 * included) or a curated selection.
 */
export const CreateImportRequest = z.union([
  z.object({ urls: z.array(ImportUrl).min(1, "Incolla almeno un link").max(ImportLimits.urlsPerBatch, `Al massimo ${ImportLimits.urlsPerBatch} link per volta`) }).strict(),
  z.object({ selection: ImportSelectionKey }).strict(),
]);
export type CreateImportRequest = z.infer<typeof CreateImportRequest>;

/**
 * One result per input (spec §19.3 import_items):
 * queued → running → ready (draft to review) → imported, or failed / duplicate / cancelled
 * (stopped, or discarded after reading it: errorCode DISCARDED, or a failure put away with
 * «Toglila»: errorCode DISMISSED).
 */
export const ImportItemStatus = z.enum(["queued", "running", "ready", "imported", "duplicate", "failed", "cancelled"]);
export type ImportItemStatus = z.infer<typeof ImportItemStatus>;

export const ImportItem = z.object({
  id: Id,
  position: z.int().nonnegative(),
  url: z.string(),
  status: ImportItemStatus,
  /**
   * Classified error (spec §8.7). Duplicates: ALREADY_IMPORTED (yours, unchanged),
   * DUPLICATE_RECIPE (already in the catalog, public: recipeId links to it) or
   * DUPLICATE_IN_BATCH (the same link earlier in the paste: one item per pasted line,
   * docs/algoritmi/import.md §4.1). Failed lines that are not links: VALIDATION_FAILED.
   * A page with only a title and an image: failed with TITLE_ONLY (§3.1), `title` is the one found.
   */
  errorCode: ErrorCode.nullable(),
  /** Plain Italian, never technical (spec §5.6). */
  message: z.string().nullable(),
  /** Whether "Riprova" makes sense for this failure. */
  retryable: z.boolean(),
  sourceName: z.string().nullable(),
  /** How many pages a minute the source lets us read («In coda: … ne legge 6 al minuto»). */
  sourceRatePerMinute: z.int().positive().nullable(),
  title: z.string().nullable(),
  draftId: Id.nullable(),
  /** The draft's version, for «Non la voglio» and «Rimettila» from the row. null without a draft. */
  draftVersion: z.int().nonnegative().nullable(),
  /** A discarded draft: the last whole day (Rome) «Rimettila» is sure to work. It may be past, with the draft still there. */
  restorableUntil: z.iso.date().nullable(),
  recipeId: Id.nullable(),
  /** The import updates a recipe you already have: saving creates a new revision. */
  updatesExisting: z.boolean(),
  /** The bookmark saved from this row, or for the same link (docs/algoritmi/import.md §3.3). */
  bookmarkId: Id.nullable(),
  /** That bookmark's title, as saved (a site we do not read has no title of its own). */
  bookmarkTitle: z.string().nullable(),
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
 * GET /recipe-imports/to-check: «Da controllare», from every import of the account and not only the
 * last one (docs/algoritmi/import.md §4.2), in three groups by what the person can do: drafts ready,
 * pages still to be read, failures. `limit` is for each group, so a long queue never pushes out the
 * drafts: at most three times as many rows.
 */
export const ImportsToCheckQuery = z.object({
  limit: z.coerce.number().int().min(1).max(ImportLimits.toCheckMax).default(ImportLimits.toCheckPage),
});
export type ImportsToCheckQuery = z.infer<typeof ImportsToCheckQuery>;

/** A page read and waiting for an answer, one still to be read, or one that could not be read. */
export const ImportToCheck = ImportItem.extend({
  batchId: Id,
  batchCreatedAt: Timestamp,
  /** The source's own picture (for a video, its cover): linked, never copied. null until the page is read. */
  imageUrl: z.string().nullable(),
  author: z.string().nullable(),
  /** Ingredient lines of the draft; 0 when the page had none. null without a draft. */
  ingredientLines: z.int().nonnegative().nullable(),
  /** Lines the catalogue does not recognise, or could be more than one ingredient. null without a draft. */
  ingredientsToConfirm: z.int().nonnegative().nullable(),
});
export type ImportToCheck = z.infer<typeof ImportToCheck>;

export const ImportToCheckList = z.object({
  /**
   * Group after group. Ready and failed: the newest import first, then the order of the paste.
   * Pending: the page being read, then the queue as it will be read (the oldest import first).
   */
  items: z.array(ImportToCheck),
  /** Every row of each group, also those over the limit. Drafts ready to be checked. */
  ready: z.int().nonnegative(),
  /** Pages in the queue or being read: while there are any, the page asks again. */
  pending: z.int().nonnegative(),
  failed: z.int().nonnegative(),
});
export type ImportToCheckList = z.infer<typeof ImportToCheckList>;

/**
 * The account's own imported recipes, newest first (the «Importa» page shows the last 4).
 * Imported = owned by the principal and saved from a source page (it has a canonical URL).
 */
export const ImportedRecipesQuery = z.object({ limit: z.coerce.number().int().min(1).max(12).default(4) });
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

/**
 * A video added during review of a TikTok draft, to hear the recipe when the caption
 * does not have it (docs/algoritmi/import.md §7, decisions 8–11). The server keeps the
 * video only until its audio is extracted, the audio only until it is transcribed (at
 * most 2 hours), and the transcript only in the draft.
 */
export const VideoLimits = {
  /** Upload size, checked while it arrives. */
  maxBytes: 100 * 1024 * 1024,
  /** Duration, read before the audio is extracted. */
  maxSeconds: 180,
  /** Uploads per account in the last 24 hours, counted in the database. */
  perDay: 10,
} as const;

/**
 * queued → running → ready («È questo video?») → applied | rejected; or failed.
 * The audio exists only while queued or running.
 */
export const TranscriptStatus = z.enum(["queued", "running", "ready", "failed", "applied", "rejected"]);
export type TranscriptStatus = z.infer<typeof TranscriptStatus>;

/** A draft field the transcript filled because the caption left it empty. */
export const TranscriptField = z.enum(["yield", "times", "ingredients", "steps", "description"]);
export type TranscriptField = z.infer<typeof TranscriptField>;

export const DraftTranscript = z.object({
  status: TranscriptStatus,
  /** Length of the uploaded video, in seconds. */
  videoSeconds: z.number().nonnegative().nullable(),
  /** The first sentences heard, shown next to the thumbnail for «È questo video?». */
  preview: z.string().nullable(),
  /** The cleaned transcript, for comparison during review. Never copied into the recipe. */
  text: z.string().nullable(),
  /** Why it failed, in plain Italian (failed only). */
  message: z.string().nullable(),
  /** After «Sì»: the fields filled from the video (the caption's stay as they are). */
  filled: z.array(TranscriptField),
  /** Ingredients heard but missing from the caption's list: proposals, never added by themselves. */
  missing: z.array(z.string()),
  /** The same ingredient with two amounts: the caption's stays, the heard one is shown. */
  conflicts: z.array(z.object({ name: z.string(), caption: z.string(), heard: z.string() })),
  /** Numbers heard went into the recipe: saving needs «Ho controllato» (a heard number is never confirmed by itself). */
  needsCheck: z.boolean(),
});
export type DraftTranscript = z.infer<typeof DraftTranscript>;

/** Whether a video can be added to this draft now. null when the feature is off or the draft is not a video. */
export const DraftVideoUpload = z.object({
  allowed: z.boolean(),
  /** Why not, in plain Italian. */
  reason: z.string().nullable(),
  /** The reason is the person's own AI key, missing or refused: Settings is where to go. */
  needsKey: z.boolean(),
  maxBytes: z.int().positive(),
  maxSeconds: z.int().positive(),
  uploadsLeftToday: z.int().nonnegative(),
});
export type DraftVideoUpload = z.infer<typeof DraftVideoUpload>;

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
  /** As in the import's row: only on a discarded draft. */
  restorableUntil: z.iso.date().nullable(),
  /** Read by the AI from the text of a page without a structured recipe: the review says to check it against the page. */
  readByAI: z.boolean(),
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
  /** The words heard in an uploaded video (TikTok). null when the feature is off or nothing was uploaded. */
  transcript: DraftTranscript.nullable(),
  /** Adding a video: null when the feature is off, or for drafts that are not videos. */
  videoUpload: DraftVideoUpload.nullable(),
});
export type RecipeDraft = z.infer<typeof RecipeDraft>;

export const PatchDraftRequest = z.object({ expectedVersion: z.int().nonnegative(), recipe: RecipeInput }).strict();
export type PatchDraftRequest = z.input<typeof PatchDraftRequest>;

/** Saving needs a category (docs/algoritmi/import.md §6.2); «Salva la bozza per dopo» does not. */
export const CommitDraftRequest = PatchDraftRequest.extend({
  recipe: ImportedRecipeInput,
  /** «Ho controllato dosi e tempi sentiti nel video»: required when the transcript put numbers in the recipe. */
  heardChecked: z.boolean().optional(),
}).strict();
export type CommitDraftRequest = z.input<typeof CommitDraftRequest>;

/**
 * POST /recipe-drafts/:id/transcript: the answer to «È questo video?».
 * confirm merges the transcript into `recipe` (the form as it is now, saved or not;
 * default: the stored draft); reject leaves the draft as it is.
 */
export const TranscriptDecisionRequest = z
  .object({
    expectedVersion: z.int().nonnegative(),
    decision: z.enum(["confirm", "reject"]),
    recipe: DraftRecipeInput.optional(),
  })
  .strict();
export type TranscriptDecisionRequest = z.input<typeof TranscriptDecisionRequest>;

/**
 * POST /recipe-drafts/:id/discard («Non la voglio», docs/algoritmi/import.md §4.3). `recipe` is the
 * form when it has changes not saved: kept in the draft, so «Annulla» gives them back. On a draft
 * already discarded the same request answers the same; one with other changes is refused (409).
 */
export const DiscardDraftRequest = z.object({ expectedVersion: z.int().nonnegative(), recipe: DraftRecipeInput.optional() }).strict();
export type DiscardDraftRequest = z.input<typeof DiscardDraftRequest>;

/** POST /recipe-drafts/:id/restore («Annulla», «Rimettila»). */
export const RestoreDraftRequest = z.object({ expectedVersion: z.int().nonnegative() }).strict();
export type RestoreDraftRequest = z.infer<typeof RestoreDraftRequest>;

/**
 * POST /recipe-imports/:batchId/discard and /restore: exactly the drafts seen on the page, each at
 * the version seen. One saved, changed or deleted meanwhile is left out; the answer is the batch.
 */
export const BatchDraftsRequest = z
  .object({ drafts: z.array(z.object({ id: Id, expectedVersion: z.int().nonnegative() }).strict()).min(1).max(ImportLimits.curatedPerBatch) })
  .strict();
export type BatchDraftsRequest = z.infer<typeof BatchDraftsRequest>;

export const CommitDraftResponse = z.object({
  recipeId: Id,
  slug: z.string(),
  /** created: new public recipe; revised: new revision of one you had; unchanged: same content, nothing written. */
  outcome: z.enum(["created", "revised", "unchanged"]),
});
export type CommitDraftResponse = z.infer<typeof CommitDraftResponse>;

/**
 * Recipe read by the optional AI step from a video caption (TikTok) or from the text of a page. The model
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
  /** One ingredient per item, written as in the text ("200 g di farina"). */
  ingredients: z
    .array(z.object({ section: z.string().trim().max(RecipeLimits.section).nullable(), text: z.string().trim().min(1).max(RecipeLimits.rawLine) }))
    .max(RecipeLimits.ingredientLines),
  steps: z
    .array(z.object({ section: z.string().trim().max(RecipeLimits.section).nullable(), text: z.string().trim().min(1).max(RecipeLimits.stepText) }))
    .max(RecipeLimits.steps),
});
export type CaptionRecipeExtraction = z.infer<typeof CaptionRecipeExtraction>;
