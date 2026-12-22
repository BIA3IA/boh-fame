import { type DraftStatus, type DraftRecipeInput } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { and, eq, or, sql } from "drizzle-orm";
import { AppError } from "../http/errors.ts";
import { IMPORT_MESSAGES } from "./messages.ts";
import { readTranscription, type StoredTranscription, TRANSCRIPT_MESSAGES } from "./transcript.ts";

/**
 * «Non la voglio» and «Rimettila» (docs/algoritmi/import.md §4.3): the draft is `discarded`, its row
 * `cancelled` with DISCARDED, and the nightly cleanup deletes the draft after 7 days. Callers hold
 * the draft's lock; the row is always written after it, as saving does.
 */

type Draft = typeof s.recipeDrafts.$inferSelect;

export const committedAlready = () => new AppError(409, "VERSION_CONFLICT", "Questa bozza è già stata salvata tra le tue ricette.");

/** Why a draft that is no longer to be checked cannot be changed. */
export const closedDraft = (status: DraftStatus) =>
  status === "discarded" ? new AppError(409, "VERSION_CONFLICT", "Questa bozza l'hai scartata: rimettila tra quelle da controllare, poi riprova.") : committedAlready();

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

/** Puts a discarded draft back as it was, and its row with it. */
export async function restoreDraft(tx: Tx, draft: Draft): Promise<void> {
  await tx
    .update(s.recipeDrafts)
    .set({ status: "ready", version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.recipeDrafts.id, draft.id));
  if (!draft.importItemId) return;
  const titleOnly = (draft.extracted as { titleOnly?: boolean }).titleOnly;
  await tx
    .update(s.importItems)
    .set({
      ...(titleOnly
        ? { status: "failed" as const, errorCode: "TITLE_ONLY", errorMessage: draft.imageUrl ? IMPORT_MESSAGES.titleAndImage : IMPORT_MESSAGES.titleOnly }
        : { status: "ready" as const, errorCode: null, errorMessage: null }),
      updatedAt: sql`now()`,
    })
    .where(and(eq(s.importItems.id, draft.importItemId), eq(s.importItems.status, "cancelled"), eq(s.importItems.errorCode, "DISCARDED")));
}
