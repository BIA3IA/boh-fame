import { type DraftTranscript, type DraftVideoUpload, type FieldResolution, type RecipeDraft, type ReviewNote, type TranscriptField, VideoLimits } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { cleanTranscript, transcriptPreview } from "@boh/domain";
import { and, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { keyFailure, lookupKey } from "../ai/keys.ts";
import type { Config } from "../config.ts";
import type { Deps } from "../http/env.ts";
import { notFound } from "../http/errors.ts";
import type { JobHandler, JobOutcome, JobRow } from "../jobs/worker.ts";
import type { Logger } from "../log.ts";
import { TIKTOK_SOURCE_KEY, untranslatedNote } from "./tiktok.ts";
import { TranscriberError, type TranscriberClient } from "./transcriber-client.ts";

/**
 * The words said in a TikTok video, uploaded during review (docs/algoritmi/import.md
 * §7, decisions 8–11). The state lives in `recipe_drafts.transcription` and nowhere
 * else: the audio id while the transcriber holds the audio, then the cleaned text,
 * which goes away with the draft.
 */

export const TRANSCRIBE_JOB_TYPE = "recipe_import.transcribe";
/** Longer than the transcriber's own 20-minute limit plus the request around it (decision 9). */
export const TRANSCRIBE_LEASE_MS = 25 * 60_000;
export const TRANSCRIBE_TIMEOUT_MS = 20 * 60_000 + 60_000;

const Stored = z.object({
  status: z.enum(["queued", "running", "ready", "failed", "applied", "rejected"]),
  /** The transcriber's audio, while it exists (queued, running). */
  audioId: z.string().nullable().default(null),
  videoSeconds: z.number().nullable().default(null),
  uploadedAt: z.string(),
  text: z.string().nullable().default(null),
  /** The language whisper detected; null before the change of 20/12/2026 or when it did not say. */
  language: z.string().nullable().default(null),
  message: z.string().nullable().default(null),
  engine: z.object({ name: z.string(), version: z.string(), model: z.string(), audioSeconds: z.number() }).nullable().default(null),
  filled: z.array(z.enum(["yield", "times", "ingredients", "steps", "description"])).default([]),
  missing: z.array(z.string()).default([]),
  conflicts: z.array(z.object({ name: z.string(), caption: z.string(), heard: z.string() })).default([]),
  needsCheck: z.boolean().default(false),
  appliedAt: z.string().nullable().default(null),
});
export type StoredTranscription = z.infer<typeof Stored>;

export function readTranscription(raw: unknown): StoredTranscription | null {
  if (raw === null || raw === undefined) return null;
  const parsed = Stored.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const TRANSCRIPT_MESSAGES = {
  interrupted: "Il caricamento si è interrotto prima della fine. Riprova.",
  tooLarge: "Il video è più grande di 100 MB: salvalo in una qualità più bassa, o accorcialo, e riprova.",
  unsupported: "Non riusciamo a leggere questo file: carica il video così come l'hai salvato (MP4, MOV o WebM).",
  noAudio: "Questo video non ha l'audio: non c'è niente da ascoltare.",
  tooLong: (seconds: number | null) =>
    `Il video dura più di 3 minuti${seconds ? ` (${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s)` : ""}: non lo ascoltiamo. La bozza resta con la sola didascalia.`,
  queueFull: "Troppi video in coda, riprova tra poco.",
  uploading: "Stai già caricando un video: aspetta che finisca.",
  unavailable: "Il servizio che ascolta i video non risponde: riprova tra poco.",
  empty: "Il file è vuoto.",
  perDay: `Hai già aggiunto ${VideoLimits.perDay} video nelle ultime 24 ore: riprova domani.`,
  busyDraft: "Per questa bozza stiamo già ascoltando un video.",
  alreadyUsed: "Le parole di un video sono già nella bozza.",
  notTikTok: "Si può aggiungere un video solo alle bozze che vengono da un link di TikTok.",
  // Failures of the transcription itself: the draft keeps the caption.
  gone: "Non siamo riusciti ad ascoltare il video: l'audio non c'è più. Se vuoi, caricalo di nuovo. La bozza resta con la didascalia.",
  timeout: "Ascoltare il video ha richiesto troppo tempo. La bozza resta con la didascalia.",
  failed: "Non siamo riusciti ad ascoltare il video. La bozza resta con la didascalia.",
  silent: "Nel video non abbiamo sentito parole: forse c'è solo musica. La bozza resta con la didascalia.",
  discarded: "L'audio di questo video l'abbiamo cancellato quando hai scartato la bozza. Se ti serve, carica di nuovo il video.",
  nothingToDecide: "Non c'è una trascrizione da confermare.",
  checkFirst: "Prima di salvare controlla dosi e tempi sentiti nel video, poi spunta «Ho controllato».",
} as const;

// ---------------------------------------------------------------------------
// Draft view
// ---------------------------------------------------------------------------

/** The owner's draft with its source and batch; foreign or missing ids answer 404. */
export async function requireDraft(db: Database, id: string, principalId: string) {
  const [row] = await db
    .select({ draft: s.recipeDrafts, source: s.recipeSources, batchId: s.importItems.batchId, batchCreatedAt: s.importBatches.createdAt })
    .from(s.recipeDrafts)
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipeDrafts.sourceId))
    .leftJoin(s.importItems, eq(s.importItems.id, s.recipeDrafts.importItemId))
    .leftJoin(s.importBatches, eq(s.importBatches.id, s.importItems.batchId))
    .where(and(eq(s.recipeDrafts.id, id), eq(s.recipeDrafts.ownerPrincipalId, principalId)));
  if (!row) throw notFound();
  return row;
}
export type DraftRow = Awaited<ReturnType<typeof requireDraft>>;

/** Uploads whose audio was extracted in the last 24 hours (decision 8). */
export async function uploadsToday(db: Database, principalId: string, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 24 * 60 * 60_000).toISOString();
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.videoUploads)
    .where(and(eq(s.videoUploads.ownerPrincipalId, principalId), gt(s.videoUploads.createdAt, sql`${since}::timestamptz`)));
  return row?.n ?? 0;
}

const UPLOADABLE = new Set<StoredTranscription["status"] | null>([null, "failed", "rejected"]);

export function canUpload(t: StoredTranscription | null): boolean {
  return UPLOADABLE.has(t?.status ?? null);
}

export function transcriptView(t: StoredTranscription | null): DraftTranscript | null {
  if (!t) return null;
  const visible = t.status === "ready" || t.status === "applied";
  return {
    status: t.status,
    videoSeconds: t.videoSeconds,
    preview: t.status === "ready" && t.text ? transcriptPreview(t.text) : null,
    text: visible ? t.text : null,
    message: t.status === "failed" ? t.message : null,
    filled: t.status === "applied" ? t.filled : [],
    missing: t.status === "applied" ? t.missing : [],
    conflicts: t.status === "applied" ? t.conflicts : [],
    needsCheck: t.status === "applied" && t.needsCheck,
  };
}

/**
 * Transcript and upload state for the review page. Both are null when the feature
 * is off (prod stays as it was), except words already used in a draft.
 */
export async function videoState(
  db: Database,
  config: Pick<Config, "TRANSCRIBE_ENABLED" | "AI_KEYS_SECRET">,
  row: DraftRow,
  principalId: string,
  now: Date,
): Promise<Pick<RecipeDraft, "transcript" | "videoUpload">> {
  if (row.source.key !== TIKTOK_SOURCE_KEY) return { transcript: null, videoUpload: null };
  const t = readTranscription(row.draft.transcription);
  if (!config.TRANSCRIBE_ENABLED) {
    // Switched off after words were used: they are in the form, so «Ho controllato» must still show.
    return { transcript: t?.status === "applied" ? transcriptView(t) : null, videoUpload: null };
  }
  const transcript = transcriptView(t);
  if (row.draft.status !== "ready") return { transcript, videoUpload: null };
  const left = Math.max(0, VideoLimits.perDay - (await uploadsToday(db, principalId, now)));
  const open = canUpload(t);
  // New videos need the person's own AI key, like the import (docs/algoritmi/chiavi-ai.md §4).
  const aiKey = await lookupKey(db, config.AI_KEYS_SECRET, principalId);
  const keyProblem = aiKey.state === "ok" ? null : keyFailure(aiKey.state);
  const videoUpload: DraftVideoUpload = {
    allowed: open && !keyProblem && left > 0,
    reason: !open ? null : keyProblem ? keyProblem.message : left === 0 ? TRANSCRIPT_MESSAGES.perDay : null,
    needsKey: open && keyProblem !== null && keyProblem.code !== "AI_UNAVAILABLE",
    maxBytes: VideoLimits.maxBytes,
    maxSeconds: VideoLimits.maxSeconds,
    uploadsLeftToday: left,
  };
  return { transcript, videoUpload };
}

// ---------------------------------------------------------------------------
// After «Sì, è questo»: what the review shows of the merge
// ---------------------------------------------------------------------------

const FIELD_LABELS: Record<TranscriptField, string> = {
  yield: "persone",
  times: "tempo totale",
  ingredients: "ingredienti",
  steps: "passaggi",
  description: "consigli",
};

/** Resolutions and notes after the merge: heard fields are «inferred», never confirmed (decision 11). */
export function mergeAnnotations(
  resolutions: Record<string, FieldResolution>,
  notes: ReviewNote[],
  merge: { filled: TranscriptField[]; conflicts: { name: string; caption: string; heard: string }[]; numbersUsed: boolean },
  /** What whisper detected: a video not in Italian says that the words need translating. */
  language: string | null = null,
): { resolutions: Record<string, FieldResolution>; notes: ReviewNote[] } {
  const next = { ...resolutions };
  const noteField = (f: TranscriptField): ReviewNote["field"] => (f === "description" ? "steps" : f);
  for (const f of merge.filled) next[f] = { original: null, method: "transcript", status: "inferred" };
  // Notes that said the caption lacked a field no longer apply to a field the video filled.
  const filledNoteFields = new Set(merge.filled.filter((f) => f !== "description").map(noteField));
  const kept = notes.filter((n) => !(filledNoteFields.has(n.field) && n.level === "warning"));
  const added: ReviewNote[] = [];
  if (merge.filled.length) {
    added.push({
      field: merge.filled.includes("ingredients") ? "ingredients" : noteField(merge.filled[0]!),
      level: merge.numbersUsed ? "warning" : "info",
      message: `Sentito nel video: ${merge.filled.map((f) => FIELD_LABELS[f]).join(", ")}.${merge.numbersUsed ? " Controlla ogni dose e ogni tempo: l'ascolto può sbagliare un numero." : ""}`,
    });
  }
  if (language && language !== "it") added.push(untranslatedNote(language, "video"));
  for (const c of merge.conflicts) {
    added.push({ field: "ingredients", level: "warning", message: `${c.name}: nella didascalia «${c.caption}», nel video dice «${c.heard}». Resta la didascalia; correggila se serve.` });
  }
  return { resolutions: next, notes: [...added, ...kept] };
}

// ---------------------------------------------------------------------------
// The transcription job: its own worker, one at a time (decision 9)
// ---------------------------------------------------------------------------

export interface TranscribeJobDeps {
  db: Database;
  client: TranscriberClient;
  log?: Logger;
  now?: () => Date;
  timeoutMs?: number;
  /** Fires when the app shuts down: the job goes back to the queue at once instead of waiting out its lease. */
  signal?: AbortSignal;
}

const fenced = (draftId: string, audioId: string) =>
  and(eq(s.recipeDrafts.id, draftId), sql`${s.recipeDrafts.transcription}->>'audioId' = ${audioId}`);

async function setTranscription(db: Database, draftId: string, audioId: string, next: StoredTranscription) {
  // No version bump: the recipe does not change, and the form being edited stays valid.
  await db.update(s.recipeDrafts).set({ transcription: next, updatedAt: sql`now()` }).where(fenced(draftId, audioId));
}

export function transcribeJobHandler(deps: TranscribeJobDeps): JobHandler {
  const fail = async (draftId: string, audioId: string, t: StoredTranscription, message: string) => {
    await setTranscription(deps.db, draftId, audioId, { ...t, status: "failed", audioId: null, message });
  };
  return {
    async run(job: JobRow, attempt: number): Promise<JobOutcome> {
      const { draftId, audioId } = job.payload as { draftId: string; audioId: string };
      const [draft] = await deps.db
        .select({ transcription: s.recipeDrafts.transcription, status: s.recipeDrafts.status })
        .from(s.recipeDrafts)
        .where(eq(s.recipeDrafts.id, draftId));
      const t = readTranscription(draft?.transcription);
      if (!draft || draft.status !== "ready" || !t || t.audioId !== audioId || (t.status !== "queued" && t.status !== "running")) {
        // Draft gone or already saved, video replaced or already done: nothing to hear, nothing to keep.
        await deps.client.remove(audioId);
        return { kind: "done" };
      }
      await setTranscription(deps.db, draftId, audioId, { ...t, status: "running" });
      let result;
      try {
        result = await deps.client.transcribe(audioId, deps.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS, deps.signal);
      } catch (err) {
        if (!(err instanceof TranscriberError)) throw err;
        if (err.code === "aborted") {
          // The app is stopping: the transcriber keeps the audio, the next process hears it.
          await setTranscription(deps.db, draftId, audioId, { ...t, status: "queued" });
          return { kind: "defer", until: deps.now?.() ?? new Date() };
        }
        if ((err.code === "unreachable" || err.code === "busy") && attempt < job.maxAttempts) {
          await setTranscription(deps.db, draftId, audioId, { ...t, status: "queued" });
          return { kind: "retry", error: `transcriber_${err.code}`, delayMs: 30_000 };
        }
        const message =
          err.code === "not_found" ? TRANSCRIPT_MESSAGES.gone : err.code === "timeout" ? TRANSCRIPT_MESSAGES.timeout : TRANSCRIPT_MESSAGES.failed;
        await fail(draftId, audioId, t, message);
        // A timeout on our side leaves the audio there: it is of no use any more.
        await deps.client.remove(audioId);
        return { kind: "fail", error: `transcriber_${err.code}` };
      }
      const text = cleanTranscript(result.text);
      if (!text) {
        await fail(draftId, audioId, t, TRANSCRIPT_MESSAGES.silent);
        return { kind: "done" };
      }
      await setTranscription(deps.db, draftId, audioId, {
        ...t,
        status: "ready",
        audioId: null,
        text,
        language: result.language,
        message: null,
        engine: { name: result.engine, version: result.engineVersion, model: result.model, audioSeconds: result.audioSeconds },
      });
      // Only sizes and durations in the logs, never the words (decision 10).
      deps.log?.info("transcript_ready", { draftId, chars: text.length, language: result.language, audioSeconds: result.audioSeconds, ms: result.ms });
      return { kind: "done" };
    },
    async onExhausted(job: JobRow) {
      const { draftId, audioId } = job.payload as { draftId: string; audioId: string };
      const [draft] = await deps.db.select({ transcription: s.recipeDrafts.transcription }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, draftId));
      const t = readTranscription(draft?.transcription);
      if (t && t.audioId === audioId && (t.status === "queued" || t.status === "running")) await fail(draftId, audioId, t, TRANSCRIPT_MESSAGES.failed);
      await deps.client.remove(audioId);
    },
  };
}

/** The transcriber, when hearing videos is switched on. */
export function transcriberFor(deps: Pick<Deps, "config" | "transcriber">): TranscriberClient | null {
  return deps.config.TRANSCRIBE_ENABLED ? (deps.transcriber ?? null) : null;
}

/** Best effort, before an account goes: the audio it still has waiting at the transcriber. */
export async function forgetAudioOf(db: Database, client: TranscriberClient | null, principalId: string): Promise<void> {
  if (!client) return;
  const rows = await db
    .select({ transcription: s.recipeDrafts.transcription })
    .from(s.recipeDrafts)
    .where(and(eq(s.recipeDrafts.ownerPrincipalId, principalId), sql`${s.recipeDrafts.transcription}->>'audioId' is not null`));
  for (const r of rows) {
    const id = readTranscription(r.transcription)?.audioId;
    if (id) await client.remove(id);
  }
}
