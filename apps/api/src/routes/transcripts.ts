import { Readable } from "node:stream";
import { DraftRecipeInput, type FieldResolution, type ReviewNote, TranscriptDecisionRequest, VideoLimits } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { mergeTranscript, parseTranscript } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { keyError, lookupKey } from "../ai/keys.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { TIKTOK_SOURCE_KEY } from "../import/tiktok.ts";
import { TranscriberError } from "../import/transcriber-client.ts";
import {
  canUpload,
  mergeAnnotations,
  readTranscription,
  requireDraft,
  type StoredTranscription,
  TRANSCRIBE_JOB_TYPE,
  TRANSCRIPT_MESSAGES,
  transcriberFor,
  uploadsToday,
} from "../import/transcript.ts";
import { requireAccount } from "../security/session.ts";
import { closedDraft } from "../import/discard.ts";
import { draftView, inCatalog, ownsRecipe, publicRecipeForUrl } from "./imports.ts";

/**
 * «La ricetta è detta nel video? Aggiungi il video» (docs/algoritmi/import.md §7.2):
 * only on a TikTok draft, so only after the link passed its checks (duplicates
 * included). The video streams through to the transcriber, which keeps it only
 * until the audio is out. With TRANSCRIBE_ENABLED=false these routes do not exist.
 */

/** One upload at a time per account (the process is one: spec §22.1). */
const uploading = new Set<string>();

function transcriberError(err: TranscriberError): AppError {
  switch (err.code) {
    case "too_large":
      return new AppError(413, "VIDEO_TOO_LARGE", TRANSCRIPT_MESSAGES.tooLarge);
    case "unsupported":
      return new AppError(415, "VIDEO_UNSUPPORTED", TRANSCRIPT_MESSAGES.unsupported);
    case "no_audio":
      return new AppError(415, "VIDEO_UNSUPPORTED", TRANSCRIPT_MESSAGES.noAudio);
    case "too_long":
      return new AppError(422, "VIDEO_TOO_LONG", TRANSCRIPT_MESSAGES.tooLong(err.seconds));
    case "empty":
      return new AppError(400, "BAD_REQUEST", TRANSCRIPT_MESSAGES.empty);
    case "aborted":
      return new AppError(400, "BAD_REQUEST", TRANSCRIPT_MESSAGES.interrupted);
    case "queue_full":
    case "busy":
      return new AppError(429, "RATE_LIMITED", TRANSCRIPT_MESSAGES.queueFull, { retryable: true });
    default:
      return new AppError(503, "DEPENDENCY_UNAVAILABLE", TRANSCRIPT_MESSAGES.unavailable, { retryable: true });
  }
}

export const transcriptRoutes = new Hono<AppEnv>()
  .post("/recipe-drafts/:id/video", async (c) => {
    const deps = c.get("deps");
    const client = transcriberFor(deps);
    if (!client) throw notFound();
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = deps;
    const row = await requireDraft(db, id, session.principalId);
    if (row.draft.status !== "ready") throw closedDraft(row.draft.status);
    if (row.source.key !== TIKTOK_SOURCE_KEY) throw new AppError(422, "VALIDATION_FAILED", TRANSCRIPT_MESSAGES.notTikTok);
    const current = readTranscription(row.draft.transcription);
    if (!canUpload(current)) {
      throw new AppError(422, "VALIDATION_FAILED", current?.status === "applied" ? TRANSCRIPT_MESSAGES.alreadyUsed : TRANSCRIPT_MESSAGES.busyDraft);
    }
    // One public recipe per video: if someone saved it meanwhile, nothing to upload.
    const published = await publicRecipeForUrl(db, row.draft.canonicalUrl);
    if (published && !(await ownsRecipe(db, published.recipeId, session.principalId))) throw inCatalog(published);

    // Part of the TikTok mode (docs/algoritmi/chiavi-ai.md §4): the person's own AI key, or no new video.
    const aiKey = await lookupKey(db, deps.config.AI_KEYS_SECRET, session.principalId);
    if (aiKey.state !== "ok") throw keyError(aiKey.state);

    const declared = Number(c.req.header("content-length") ?? Number.NaN);
    if (Number.isFinite(declared) && declared > VideoLimits.maxBytes) throw new AppError(413, "VIDEO_TOO_LARGE", TRANSCRIPT_MESSAGES.tooLarge);
    const body = c.req.raw.body;
    if (!body || declared === 0) throw new AppError(400, "BAD_REQUEST", TRANSCRIPT_MESSAGES.empty);

    // Refused videos do not count against the day, but each one costs a transfer and an ffprobe.
    enforceLimit(c, LIMITS.videoUploads);
    if (uploading.has(session.principalId)) throw new AppError(429, "RATE_LIMITED", TRANSCRIPT_MESSAGES.uploading, { retryable: true });
    uploading.add(session.principalId);
    let audioId: string | null = null;
    try {
      if ((await uploadsToday(db, session.principalId, deps.now?.() ?? new Date())) >= VideoLimits.perDay) {
        throw new AppError(429, "RATE_LIMITED", TRANSCRIPT_MESSAGES.perDay);
      }
      let extracted;
      try {
        extracted = await client.upload(Readable.fromWeb(body as import("node:stream/web").ReadableStream), Number.isFinite(declared) ? declared : null, c.req.raw.signal);
      } catch (err) {
        if (err instanceof TranscriberError) throw transcriberError(err);
        throw err;
      }
      audioId = extracted.audioId;
      const stored: StoredTranscription = {
        status: "queued",
        audioId: extracted.audioId,
        videoSeconds: extracted.seconds,
        uploadedAt: new Date().toISOString(),
        text: null,
        language: null,
        message: null,
        engine: null,
        filled: [],
        missing: [],
        conflicts: [],
        needsCheck: false,
        appliedAt: null,
      };
      const queued = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ status: s.recipeDrafts.status, transcription: s.recipeDrafts.transcription })
          .from(s.recipeDrafts)
          .where(and(eq(s.recipeDrafts.id, id), eq(s.recipeDrafts.ownerPrincipalId, session.principalId)))
          .for("update");
        // Saved, discarded or given another video in another tab while this one was uploading.
        if (locked && locked.status !== "ready") throw closedDraft(locked.status);
        if (!locked || !canUpload(readTranscription(locked.transcription))) return false;
        await tx.update(s.recipeDrafts).set({ transcription: stored, updatedAt: sql`now()` }).where(eq(s.recipeDrafts.id, id));
        await tx.insert(s.videoUploads).values({ ownerPrincipalId: session.principalId, draftId: id });
        await tx.insert(s.jobs).values({ type: TRANSCRIBE_JOB_TYPE, payload: { draftId: id, audioId: extracted.audioId }, dedupeKey: `transcribe:${extracted.audioId}`, maxAttempts: 3 });
        return true;
      });
      if (!queued) throw new AppError(422, "VALIDATION_FAILED", TRANSCRIPT_MESSAGES.busyDraft);
      audioId = null;
    } finally {
      uploading.delete(session.principalId);
      if (audioId) await client.remove(audioId);
    }
    return c.json(await draftView(deps, await requireDraft(db, id, session.principalId), session.principalId), 202);
  })
  .post("/recipe-drafts/:id/transcript", async (c) => {
    const deps = c.get("deps");
    if (!transcriberFor(deps)) throw notFound();
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, TranscriptDecisionRequest);
    const { db } = deps;
    await db.transaction(async (tx) => {
      const [draft] = await tx
        .select()
        .from(s.recipeDrafts)
        .where(and(eq(s.recipeDrafts.id, id), eq(s.recipeDrafts.ownerPrincipalId, session.principalId)))
        .for("update");
      if (!draft) throw notFound();
      if (draft.status !== "ready") throw closedDraft(draft.status);
      const t = readTranscription(draft.transcription);
      if (!t || t.status !== "ready" || !t.text) throw new AppError(422, "VALIDATION_FAILED", TRANSCRIPT_MESSAGES.nothingToDecide);
      if (draft.version !== body.expectedVersion) throw versionConflict(draft.version);

      if (body.decision === "reject") {
        // «No, non è questo»: the words of a video that is not this one are not kept.
        await tx
          .update(s.recipeDrafts)
          .set({ transcription: { ...t, status: "rejected", text: null }, updatedAt: sql`now()` })
          .where(eq(s.recipeDrafts.id, id));
        return;
      }
      // The form as it is now (saved or not), else the stored draft: hand edits stay (§7.2, step 7).
      const stored = DraftRecipeInput.safeParse(draft.recipe);
      const base = body.recipe ?? (stored.success ? stored.data : (draft.recipe as DraftRecipeInput));
      const merge = mergeTranscript(base, parseTranscript(t.text));
      const { resolutions, notes } = mergeAnnotations(draft.resolutions as Record<string, FieldResolution>, draft.notes as ReviewNote[], merge, t.language);
      await tx
        .update(s.recipeDrafts)
        .set({
          recipe: merge.recipe,
          resolutions,
          notes,
          transcription: {
            ...t,
            status: "applied",
            filled: merge.filled,
            missing: merge.missing,
            conflicts: merge.conflicts,
            needsCheck: merge.numbersUsed,
            appliedAt: new Date().toISOString(),
          } satisfies StoredTranscription,
          version: sql`${s.recipeDrafts.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.recipeDrafts.id, id));
    });
    return c.json(await draftView(deps, await requireDraft(db, id, session.principalId), session.principalId));
  });
