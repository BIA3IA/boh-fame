import http from "node:http";
import type { Readable } from "node:stream";
import { type ExtractResult, TRANSCRIBER_TOKEN_HEADER, type TranscriberErrorCode, type TranscriptResult } from "../transcriber/protocol.ts";

/**
 * The app's side of the `transcriber` service (apps/api/src/transcriber). Plain
 * node:http, not fetch: a transcription answers after minutes, longer than the
 * default header timeout of fetch.
 */

export class TranscriberError extends Error {
  /** "unreachable": the service did not answer (down, restarting, network). */
  /** unreachable: no answer; aborted: our side stopped waiting (browser gone, app shutting down). */
  readonly code: TranscriberErrorCode | "unreachable" | "aborted";
  readonly status: number;
  readonly seconds: number | null;
  constructor(code: TranscriberError["code"], status = 0, seconds: number | null = null) {
    super(`transcriber ${code}`);
    this.name = "TranscriberError";
    this.code = code;
    this.status = status;
    this.seconds = seconds;
  }
}

export interface TranscriberClient {
  /** Streams a video to the service; resolves once its audio is extracted and the video deleted. */
  upload(body: Readable, contentLength: number | null, signal?: AbortSignal): Promise<ExtractResult>;
  transcribe(audioId: string, timeoutMs: number, signal?: AbortSignal): Promise<TranscriptResult>;
  /** Best effort: the service's 2-hour sweep is the backstop. */
  remove(audioId: string): Promise<void>;
}

interface Answer {
  status: number;
  body: unknown;
}

export class HttpTranscriberClient implements TranscriberClient {
  private readonly base: URL;
  private readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.base = new URL(baseUrl);
    this.token = token;
  }

  private request(method: string, path: string, options: { body?: Readable; contentLength?: number | null; timeoutMs: number; signal?: AbortSignal }): Promise<Answer> {
    return new Promise((resolve, reject) => {
      let answered = false;
      const headers: Record<string, string> = { [TRANSCRIBER_TOKEN_HEADER]: this.token, accept: "application/json" };
      if (options.body) {
        headers["content-type"] = "application/octet-stream";
        if (options.contentLength !== null && options.contentLength !== undefined) headers["content-length"] = String(options.contentLength);
      }
      const req = http.request(
        { protocol: this.base.protocol, hostname: this.base.hostname, port: this.base.port, path, method, headers, signal: options.signal },
        (res) => {
          answered = true;
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size <= 1_000_000) chunks.push(c);
          });
          res.on("end", () => {
            clearTimeout(timer);
            const text = Buffer.concat(chunks).toString("utf8");
            let body: unknown = null;
            try {
              body = text ? JSON.parse(text) : null;
            } catch {
              body = null;
            }
            resolve({ status: res.statusCode ?? 0, body });
          });
          res.on("error", () => reject(new TranscriberError("unreachable")));
        },
      );
      const timer = setTimeout(() => req.destroy(new Error("timeout")), options.timeoutMs);
      req.on("error", (err) => {
        clearTimeout(timer);
        // The service may refuse an upload and close while we are still sending: its answer counts.
        if (answered) return;
        if (options.signal?.aborted) reject(new TranscriberError("aborted"));
        else reject(new TranscriberError(err.message === "timeout" ? "timeout" : "unreachable"));
      });
      if (options.body) {
        options.body.on("error", (err) => req.destroy(err));
        options.body.pipe(req);
      } else req.end();
    });
  }

  private fail(a: Answer): never {
    const body = (a.body ?? {}) as { error?: TranscriberErrorCode; seconds?: number };
    throw new TranscriberError(body.error ?? "failed", a.status, typeof body.seconds === "number" ? body.seconds : null);
  }

  async upload(body: Readable, contentLength: number | null, signal?: AbortSignal): Promise<ExtractResult> {
    // The whole upload at the client's pace, plus probe and extraction.
    const a = await this.request("POST", "/v1/videos", { body, contentLength, timeoutMs: 15 * 60_000, signal });
    if (a.status !== 201) this.fail(a);
    const r = a.body as Partial<ExtractResult> | null;
    if (!r || typeof r.audioId !== "string" || typeof r.seconds !== "number") throw new TranscriberError("failed", a.status);
    return { audioId: r.audioId, seconds: r.seconds };
  }

  async transcribe(audioId: string, timeoutMs: number, signal?: AbortSignal): Promise<TranscriptResult> {
    const a = await this.request("POST", `/v1/audio/${encodeURIComponent(audioId)}/transcript`, { timeoutMs, signal });
    if (a.status !== 200) this.fail(a);
    const r = a.body as Partial<TranscriptResult> | null;
    // An answer without its length is not one we understand: unknown never becomes 0.
    if (!r || typeof r.text !== "string" || typeof r.audioSeconds !== "number" || typeof r.ms !== "number") throw new TranscriberError("failed", a.status);
    return {
      text: r.text,
      // An older transcriber does not say: unknown, never assumed Italian.
      language: typeof r.language === "string" && /^[a-z]{2,3}$/.test(r.language) ? r.language : null,
      audioSeconds: r.audioSeconds,
      engine: "whisper.cpp",
      engineVersion: typeof r.engineVersion === "string" ? r.engineVersion.slice(0, 40) : "unknown",
      model: typeof r.model === "string" ? r.model.slice(0, 40) : "unknown",
      ms: r.ms,
    };
  }

  async remove(audioId: string): Promise<void> {
    try {
      await this.request("DELETE", `/v1/audio/${encodeURIComponent(audioId)}`, { timeoutMs: 5_000 });
    } catch {
      // The sweep deletes it within 2 hours anyway.
    }
  }
}
