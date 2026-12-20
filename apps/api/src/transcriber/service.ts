import { randomUUID, timingSafeEqual } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { Logger } from "../log.ts";
import { extractAudio, type MediaTools, probeSeconds, sniffContainer, ToolError, transcribe, wavSeconds } from "./media.ts";
import { AUDIO_ID, type ExtractResult, TRANSCRIBER_TOKEN_HEADER, type TranscriberErrorCode, type TranscriptResult } from "./protocol.ts";

/**
 * The `transcriber` service (docs/algoritmi/import.md §7.2, §7.4): the same image as
 * the app, started with another command, on an internal network without a database.
 *
 * - An upload is written to the work folder as it arrives (at most 100 MB), its type
 *   read from the first bytes and its length from ffprobe (at most 3 minutes), then
 *   the audio is extracted and **the video deleted at once**, in a `finally`.
 * - A transcription runs whisper.cpp on one audio at a time, then **deletes the
 *   audio**, also in a `finally`. If the app hangs up first, whisper is stopped and
 *   the audio kept, so the job can try again.
 * - At start the whole work folder is emptied; every hour the audio older than
 *   2 hours goes. At most 10 audio files wait at once: on Drago Nero one thread hears
 *   about 1 s of audio in 3 s, so 10 three-minute audios take about 95 minutes.
 * - Logs carry ids, sizes and durations only: never a file name or a word heard.
 */

export interface TranscriberLimits {
  maxBytes: number;
  maxSeconds: number;
  maxWaiting: number;
  maxConcurrentUploads: number;
  audioTtlMs: number;
  sweepEveryMs: number;
  extractTimeoutMs: number;
  transcribeTimeoutMs: number;
}

export const DEFAULT_LIMITS: TranscriberLimits = {
  maxBytes: 100 * 1024 * 1024,
  maxSeconds: 180,
  maxWaiting: 10,
  maxConcurrentUploads: 2,
  audioTtlMs: 2 * 60 * 60_000,
  sweepEveryMs: 60 * 60_000,
  extractTimeoutMs: 60_000,
  transcribeTimeoutMs: 20 * 60_000,
};

export interface TranscriberOptions {
  token: string;
  workDir: string;
  tools: MediaTools;
  engineVersion: string;
  modelName: string;
  limits?: Partial<TranscriberLimits>;
  log?: Logger;
  now?: () => number;
}

interface Waiting {
  createdAt: number;
  seconds: number;
}

class HttpFailure extends Error {
  readonly status: number;
  readonly code: TranscriberErrorCode;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: TranscriberErrorCode, extra: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function send(res: http.ServerResponse, status: number, body?: unknown) {
  if (res.headersSent) return;
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" }).end(text);
}

export class TranscriberService {
  readonly limits: TranscriberLimits;
  private readonly options: TranscriberOptions;
  private readonly token: Buffer;
  private readonly waiting = new Map<string, Waiting>();
  private uploads = 0;
  private transcribing: string | null = null;
  private sweeper: NodeJS.Timeout | null = null;
  private readonly now: () => number;

  constructor(options: TranscriberOptions) {
    if (options.token.length < 32) throw new Error("TRANSCRIBER_TOKEN: almeno 32 caratteri");
    this.options = options;
    this.token = Buffer.from(options.token);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.now = options.now ?? Date.now;
  }

  /** Empties the work folder (leftovers of a crash) and starts the hourly sweep. */
  async start(): Promise<void> {
    await mkdir(this.options.workDir, { recursive: true });
    for (const name of await readdir(this.options.workDir)) await rm(join(this.options.workDir, name), { recursive: true, force: true });
    this.sweeper = setInterval(() => void this.sweep().catch(() => {}), this.limits.sweepEveryMs);
    this.sweeper.unref();
  }

  stop(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }

  /** Deletes the audio older than the time limit, and any file the service does not know. */
  async sweep(): Promise<number> {
    const cutoff = this.now() - this.limits.audioTtlMs;
    let removed = 0;
    for (const [id, w] of this.waiting) {
      if (w.createdAt < cutoff && this.transcribing !== id) {
        this.waiting.delete(id);
        await rm(this.audioPath(id), { force: true });
        removed++;
      }
    }
    for (const name of await readdir(this.options.workDir).catch(() => [] as string[])) {
      const id = name.replace(/\.(?:wav|video|json)$/, "");
      if (this.waiting.has(id) || this.transcribing === id) continue;
      const path = join(this.options.workDir, name);
      const info = await stat(path).catch(() => null);
      // A video being uploaded right now is young; anything else unknown is a leftover.
      if (info && info.mtimeMs < cutoff) {
        await rm(path, { force: true, recursive: true });
        removed++;
      }
    }
    if (removed) this.options.log?.info("transcriber_sweep", { removed });
    return removed;
  }

  get waitingCount(): number {
    return this.waiting.size;
  }

  private audioPath(id: string) {
    return join(this.options.workDir, `${id}.wav`);
  }

  private authorized(req: http.IncomingMessage): boolean {
    const given = req.headers[TRANSCRIBER_TOKEN_HEADER];
    if (typeof given !== "string") return false;
    const b = Buffer.from(given);
    return b.length === this.token.length && timingSafeEqual(b, this.token);
  }

  readonly handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    void this.route(req, res).catch((err: unknown) => {
      // An upload refused half-way is not read to the end: the answer closes the connection.
      if (!req.complete) res.setHeader("connection", "close");
      if (err instanceof HttpFailure) {
        send(res, err.status, { error: err.code, ...err.extra });
      } else {
        this.options.log?.error("transcriber_error", { error: err instanceof Error ? err.name : "unknown" });
        send(res, 500, { error: "failed" satisfies TranscriberErrorCode });
      }
      if (!req.complete) res.on("finish", () => req.destroy());
    });
  };

  private async route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const path = (req.url ?? "/").split("?")[0]!;
    if (req.method === "GET" && path === "/health") return send(res, 200, { status: "ok" });
    if (!this.authorized(req)) throw new HttpFailure(401, "unauthorized");
    if (req.method === "POST" && path === "/v1/videos") return send(res, 201, await this.upload(req));
    const m = /^\/v1\/audio\/([^/]+)(\/transcript)?$/.exec(path);
    if (m && AUDIO_ID.test(m[1]!)) {
      const id = m[1]!;
      if (req.method === "POST" && m[2]) return send(res, 200, await this.transcribeOne(id, res));
      if (req.method === "DELETE" && !m[2]) {
        await this.remove(id);
        return send(res, 204);
      }
    }
    throw new HttpFailure(404, "not_found");
  }

  private async upload(req: http.IncomingMessage): Promise<ExtractResult> {
    const { limits } = this;
    const declared = Number(req.headers["content-length"] ?? Number.NaN);
    if (Number.isFinite(declared) && declared > limits.maxBytes) throw new HttpFailure(413, "too_large");
    if (this.waiting.size + this.uploads >= limits.maxWaiting) throw new HttpFailure(503, "queue_full");
    if (this.uploads >= limits.maxConcurrentUploads) throw new HttpFailure(503, "busy");
    this.uploads++;
    const id = randomUUID();
    const video = join(this.options.workDir, `${id}.video`);
    const audio = this.audioPath(id);
    const started = this.now();
    let bytes = 0;
    try {
      const counter = new Transform({
        transform(chunk: Buffer, _enc, done) {
          bytes += chunk.length;
          if (bytes > limits.maxBytes) done(new HttpFailure(413, "too_large"));
          else done(null, chunk);
        },
      });
      try {
        await pipeline(req, counter, createWriteStream(video, { mode: 0o600 }));
      } catch (err) {
        if (err instanceof HttpFailure) throw err;
        // The app hung up mid-upload: nothing to answer to.
        throw new HttpFailure(400, "empty");
      }
      if (bytes === 0) throw new HttpFailure(400, "empty");

      const head = Buffer.alloc(16);
      const fh = await open(video, "r");
      try {
        await fh.read(head, 0, 16, 0);
      } finally {
        await fh.close();
      }
      const container = sniffContainer(head);
      if (!container) throw new HttpFailure(415, "unsupported");

      // A WebM recorded in a browser often has no duration in its header: then the audio itself
      // is measured, extracting one second more than allowed to tell «too long» apart.
      const declared = await probeSeconds(this.options.tools, video, container);
      if (declared !== null && declared > limits.maxSeconds + 0.5) throw new HttpFailure(422, "too_long", { seconds: Math.round(declared) });

      const ok = await extractAudio(this.options.tools, video, container, audio, declared === null ? limits.maxSeconds + 1 : limits.maxSeconds, limits.extractTimeoutMs);
      if (!ok) throw new HttpFailure(declared === null ? 415 : 422, declared === null ? "unsupported" : "no_audio");
      const seconds = declared ?? wavSeconds((await stat(audio)).size);
      if (seconds > limits.maxSeconds + 0.5) throw new HttpFailure(422, "too_long", { seconds: Math.round(seconds) });
      this.waiting.set(id, { createdAt: this.now(), seconds });
      this.options.log?.info("transcriber_upload", { audioId: id, bytes, seconds: Math.round(seconds), ms: this.now() - started });
      return { audioId: id, seconds: Math.round(seconds * 10) / 10 };
    } catch (err) {
      await rm(audio, { force: true });
      if (err instanceof ToolError) {
        this.options.log?.warn("transcriber_upload_failed", { bytes, reason: err.reason });
        throw new HttpFailure(err.reason === "timeout" ? 422 : 500, err.reason === "timeout" ? "unsupported" : "failed");
      }
      if (err instanceof HttpFailure) this.options.log?.info("transcriber_upload_refused", { bytes, reason: err.code });
      throw err;
    } finally {
      // The video never outlives its request (decision 10).
      await rm(video, { force: true });
      this.uploads--;
    }
  }

  private async transcribeOne(id: string, res: http.ServerResponse): Promise<TranscriptResult> {
    if (this.transcribing) throw new HttpFailure(409, "busy");
    // Taken before any await: two requests must never run two whispers (1.5 GB for one).
    this.transcribing = id;
    const entry = this.waiting.get(id);
    const file = this.audioPath(id);
    const info = entry ? await stat(file).catch(() => null) : null;
    if (!entry || !info) {
      this.transcribing = null;
      this.waiting.delete(id);
      throw new HttpFailure(404, "not_found");
    }
    const hangUp = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) hangUp.abort();
    };
    res.on("close", onClose);
    const started = this.now();
    let keep = false;
    try {
      const { text, language } = await transcribe(this.options.tools, file, this.limits.transcribeTimeoutMs, hangUp.signal);
      const ms = this.now() - started;
      const audioSeconds = Math.round(wavSeconds(info.size) * 10) / 10;
      this.options.log?.info("transcriber_done", { audioId: id, audioSeconds, chars: text.length, language, ms });
      return { text, language, audioSeconds, engine: "whisper.cpp", engineVersion: this.options.engineVersion, model: this.options.modelName, ms };
    } catch (err) {
      if (err instanceof ToolError && err.reason === "aborted") {
        // The app went away (restart, deploy): the job will ask again.
        keep = true;
        this.options.log?.warn("transcriber_abandoned", { audioId: id, ms: this.now() - started });
        throw new HttpFailure(499, "failed");
      }
      const timeout = err instanceof ToolError && err.reason === "timeout";
      this.options.log?.warn("transcriber_failed", { audioId: id, reason: err instanceof ToolError ? err.reason : "internal", ms: this.now() - started });
      throw timeout ? new HttpFailure(504, "timeout") : new HttpFailure(500, "failed");
    } finally {
      res.off("close", onClose);
      this.transcribing = null;
      if (!keep) {
        this.waiting.delete(id);
        await rm(file, { force: true });
      }
    }
  }

  async remove(id: string): Promise<void> {
    if (this.transcribing === id) return;
    this.waiting.delete(id);
    await rm(this.audioPath(id), { force: true });
  }

  /** An http server around the service. Uploads arrive at the client's pace: up to 15 minutes. */
  createServer(): http.Server {
    const server = http.createServer(this.handle);
    server.requestTimeout = 15 * 60_000;
    server.headersTimeout = 30_000;
    return server;
  }
}
