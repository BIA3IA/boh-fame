/**
 * What the app and the `transcriber` service say to each other on the internal
 * network (docs/algoritmi/import.md §7.4). The service has no database and no
 * outside network: every request carries the shared secret.
 *
 *   POST   /v1/videos                   raw video body → 201 { audioId, seconds }
 *   POST   /v1/audio/:audioId/transcript              → 200 TranscriptResult
 *   DELETE /v1/audio/:audioId                         → 204
 *   GET    /health                                    → 200 (no secret)
 */

export const TRANSCRIBER_TOKEN_HEADER = "x-transcriber-token";

/** Machine-readable failures, in the `error` field of a JSON answer. */
export type TranscriberErrorCode =
  | "unauthorized"
  | "empty"
  | "too_large"
  | "unsupported"
  | "too_long"
  | "no_audio"
  | "queue_full"
  | "busy"
  | "not_found"
  | "timeout"
  | "failed";

export interface ExtractResult {
  audioId: string;
  /** Length of the video, read by ffprobe before extracting. */
  seconds: number;
}

export interface TranscriptResult {
  /** whisper.cpp's text, not yet cleaned (the app cleans it: packages/domain transcript.ts). */
  text: string;
  /** The language whisper detected («it», «en», «ro»…), null when it did not say. */
  language: string | null;
  /** Length of the audio that was transcribed. */
  audioSeconds: number;
  engine: "whisper.cpp";
  engineVersion: string;
  model: string;
  ms: number;
}

export const AUDIO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
