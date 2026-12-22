import { type DraftStatus, type DraftRecipeInput } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { and, eq, or, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { AppError, versionConflict } from "../http/errors.ts";
import { RETENTION } from "../jobs/retention.ts";
import { IMPORT_MESSAGES } from "./messages.ts";
import { readTranscription, type StoredTranscription, TRANSCRIPT_MESSAGES } from "./transcript.ts";

/**
 * «Non la voglio» and «Rimettila» (docs/algoritmi/import.md §4.3): the draft is `discarded`, its row
 * `cancelled` with DISCARDED, and the nightly cleanup deletes the draft after 7 days. Callers hold
 * the draft's lock; the row is always written after it, as saving does.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The last whole day, in Rome, a discarded draft is sure to be there: the day before it can be
 * deleted, since the cleanup runs in the night, or later in the day if the server was off. The
 * import it belongs to may go first, and the row with it.
 */
export function restorableUntil(draft: Pick<Draft, "status" | "updatedAt">, batchCreatedAt: Date | null): string | null {
  if (draft.status !== "discarded") return null;
  const goes = Math.min(draft.updatedAt.getTime() + RETENTION.closedDraftsDays * DAY_MS, batchCreatedAt ? batchCreatedAt.getTime() + RETENTION.importBatchesDays * DAY_MS : Infinity);
  return zonedDate(new Date(goes - DAY_MS));
}

type Draft = typeof s.recipeDrafts.$inferSelect;

export const committedAlready = () => new AppError(409, "VERSION_CONFLICT", "Questa bozza è già stata salvata tra le tue ricette.");

/** Why a draft that is no longer to be checked cannot be changed. */
export const closedDraft = (status: DraftStatus) =>
  status === "discarded" ? new AppError(409, "VERSION_CONFLICT", "Questa bozza l'hai scartata: rimettila tra quelle da controllare, poi riprova.") : committedAlready();

/**
 * «Non la voglio» on a draft already discarded is fine only as the same request again (a double tap,
 * an answer lost): never a 200 that drops changes, or that ignores what happened in between.
 */
export function assertSameDiscard(draft: Draft, expectedVersion: number, recipe?: DraftRecipeInput): void {
  if (expectedVersion !== draft.version && expectedVersion !== draft.version - 1) throw versionConflict(draft.version);
  // As stored: jsonb has no undefined and does not keep the order of the keys.
  if (recipe && !isDeepStrictEqual(draft.recipe, JSON.parse(JSON.stringify(recipe)))) throw closedDraft("discarded");
}

/**
 * Discards a draft to check, with the form's unsaved changes if any. On one already discarded only
 * the row is brought in line. Returns the audio the transcriber still holds for it, to be deleted.
 */
export async function discardDraft(tx: Tx, draft: Draft, recipe?: DraftRecipeInput): Promise<string | null> {
  const t = readTranscription(draft.transcription);
  const audioId = t?.audioId ?? null;
  if (draft.status === "ready") {
    await tx
      .update(s.recipeDrafts)
      .set({
        status: "discarded",
        ...(recipe ? { recipe } : {}),
        // A video still waiting to be heard is forgotten: a restored draft says so and takes another.
        ...(t && audioId ? { transcription: { ...t, status: "failed", audioId: null, message: TRANSCRIPT_MESSAGES.discarded } satisfies StoredTranscription } : {}),
        version: sql`${s.recipeDrafts.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(s.recipeDrafts.id, draft.id));
  }
  if (draft.importItemId) {
    await tx
      .update(s.importItems)
      .set({ status: "cancelled", errorCode: "DISCARDED", errorMessage: null, retryable: false, updatedAt: sql`now()` })
      // To check, or with only a title. One found in the catalog meanwhile keeps saying so.
      .where(and(eq(s.importItems.id, draft.importItemId), or(eq(s.importItems.status, "ready"), and(eq(s.importItems.status, "failed"), eq(s.importItems.errorCode, "TITLE_ONLY")))));
  }
  return audioId;
}

/** Before the drafts' locks, as saving does: a recipe being saved now is seen by restoreDraft. */
export const lockRecipesOf = (tx: Tx, principalId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`recipes:${principalId}`}))`);

/**
 * Puts a discarded draft back as it was, and its row with it. The same page may have been saved
 * meanwhile, from another import: then it says so, as a new import would (pipeline.ts), instead of
 * replacing that recipe without a word. Callers hold lockRecipesOf.
 */
export async function restoreDraft(tx: Tx, draft: Draft): Promise<void> {
  const [known] = await tx
    .select({ id: s.recipes.id, owner: s.recipes.ownerPrincipalId })
    .from(s.recipes)
    .where(and(eq(s.recipes.canonicalUrl, draft.canonicalUrl), or(eq(s.recipes.ownerPrincipalId, draft.ownerPrincipalId), eq(s.recipes.visibility, "public"))))
    .orderBy(sql`${s.recipes.ownerPrincipalId} = ${draft.ownerPrincipalId} desc nulls last`)
    .limit(1);
  const mine = known?.owner === draft.ownerPrincipalId ? known.id : null;
  await tx
    .update(s.recipeDrafts)
    .set({ status: "ready", existingRecipeId: mine, version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.recipeDrafts.id, draft.id));
  if (!draft.importItemId) return;
  const titleOnly = (draft.extracted as { titleOnly?: boolean }).titleOnly;
  const row =
    known && (!mine || titleOnly)
      ? {
          status: "duplicate" as const,
          errorCode: mine ? "ALREADY_IMPORTED" : "DUPLICATE_RECIPE",
          errorMessage: mine ? IMPORT_MESSAGES.alreadyYours : IMPORT_MESSAGES.inCatalog,
          recipeId: known.id,
        }
      : titleOnly
        ? { status: "failed" as const, errorCode: "TITLE_ONLY", errorMessage: draft.imageUrl ? IMPORT_MESSAGES.titleAndImage : IMPORT_MESSAGES.titleOnly }
        : { status: "ready" as const, errorCode: null, errorMessage: null, recipeId: mine };
  await tx
    .update(s.importItems)
    .set({ ...row, updatedAt: sql`now()` })
    .where(and(eq(s.importItems.id, draft.importItemId), eq(s.importItems.status, "cancelled"), eq(s.importItems.errorCode, "DISCARDED")));
}
