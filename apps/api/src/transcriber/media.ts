import { spawn } from "node:child_process";
import { readFile, rm } from "node:fs/promises";

/**
 * The three native tools the transcriber runs, each with a hard time limit and a
 * capped output. No shell: arguments are passed as an array. A file that arrives
 * from outside is read with the container format forced from its first bytes and
 * the `file` protocol only, so a fake file cannot open playlists or network
 * addresses (docs/algoritmi/import.md §7.4).
 */

export type Container = "mov" | "matroska";

/** MP4/MOV have an `ftyp` box at byte 4; WebM/Matroska start with the EBML magic. The name says nothing. */
export function sniffContainer(head: Uint8Array): Container | null {
  if (head.length >= 12 && head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70) return "mov";
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "matroska";
  return null;
}

export class ToolError extends Error {
  readonly reason: "timeout" | "exit" | "spawn" | "aborted";
  readonly exitCode: number | null;
  constructor(reason: ToolError["reason"], exitCode: number | null = null) {
    super(`tool ${reason}${exitCode === null ? "" : ` ${exitCode}`}`);
    this.name = "ToolError";
    this.reason = reason;
    this.exitCode = exitCode;
  }
}

interface RunOptions {
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

/** Runs a tool; resolves with its stdout. Killed with SIGKILL past the time limit or on abort. */
export function runTool(cmd: string, args: string[], options: RunOptions): Promise<string> {
  const max = options.maxOutputBytes ?? 256 * 1024;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) return reject(new ToolError("aborted"));
    let child;
    try {
      // A minimal environment: nothing of the service's own (the shared secret included).
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" } });
    } catch {
      return reject(new ToolError("spawn"));
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    let why: ToolError["reason"] | null = null;
    const kill = (reason: ToolError["reason"]) => {
      why ??= reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => kill("timeout"), options.timeoutMs);
    const onAbort = () => kill("aborted");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (b: Buffer) => {
      if (size >= max) return;
      chunks.push(b.subarray(0, max - size));
      size += Math.min(b.length, max - size);
    });
    // stderr may repeat parts of the file (metadata): read and thrown away, never logged.
    child.stderr.resume();
    const finish = (err: ToolError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    child.on("error", () => finish(new ToolError("spawn")));
    child.on("close", (code) => {
      if (why) finish(new ToolError(why));
      else if (code !== 0) finish(new ToolError("exit", code));
      else finish(null);
    });
  });
}

export interface MediaTools {
  ffmpeg: string;
  ffprobe: string;
  whisper: string;
  model: string;
  threads: number;
}

const ffmpegFormat = (c: Container) => (c === "mov" ? "mov" : "matroska");

/** Duration in seconds from the container, or null when ffprobe cannot read the file. */
export async function probeSeconds(tools: MediaTools, file: string, container: Container, timeoutMs = 30_000): Promise<number | null> {
  let out: string;
  try {
    out = await runTool(
      tools.ffprobe,
      ["-v", "error", "-protocol_whitelist", "file", "-f", ffmpegFormat(container), "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", `file:${file}`],
      { timeoutMs, maxOutputBytes: 1024 },
    );
  } catch (err) {
    if (err instanceof ToolError && err.reason === "exit") return null;
    throw err;
  }
  const seconds = Number.parseFloat(out.trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

/** The first audio track as 16 kHz mono WAV, at most `maxSeconds` long. false: the file has no readable audio. */
export async function extractAudio(tools: MediaTools, input: string, container: Container, output: string, maxSeconds: number, timeoutMs = 60_000): Promise<boolean> {
  try {
    await runTool(
      tools.ffmpeg,
      [
        "-nostdin",
        "-hide_banner",
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        ffmpegFormat(container),
        "-i",
        `file:${input}`,
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        // No title, comment or encoder tag from the video in the WAV: just a 44-byte header and the sound.
        "-map_metadata",
        "-1",
        "-bitexact",
        "-t",
        String(maxSeconds),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "-y",
        `file:${output}`,
      ],
      { timeoutMs, maxOutputBytes: 1024 },
    );
    return true;
  } catch (err) {
    if (err instanceof ToolError && err.reason === "exit") return false;
    throw err;
  }
}

/** Length of a 16-bit mono WAV written by extractAudio, from its size. */
export function wavSeconds(bytes: number): number {
  return Math.max(0, (bytes - 44) / (16_000 * 2));
}

/** whisper.cpp's answer: the words on stdout and the language it detected (from its JSON file). */
export interface Heard {
  text: string;
  /** ISO 639-1 code as whisper writes it («it», «en», «ro»); null when it did not say. */
  language: string | null;
}

/** «en», «ro», «it»…: whisper.cpp's own language codes are two or three lowercase letters. */
const LANGUAGE_CODE = /^[a-z]{2,3}$/;

/**
 * whisper.cpp with the language detected from the audio (`-l auto`, on the first 30
 * seconds), no timestamps, nothing but the text on stdout. `-oj -of` also writes the
 * result as JSON next to the audio, only to read `result.language`; that file is
 * deleted before returning, whatever happens (it holds the words too).
 */
export async function transcribe(tools: MediaTools, wav: string, timeoutMs: number, signal?: AbortSignal): Promise<Heard> {
  const base = wav.replace(/\.wav$/u, "");
  const json = `${base}.json`;
  try {
    const text = await runTool(tools.whisper, ["-m", tools.model, "-f", wav, "-l", "auto", "-t", String(tools.threads), "-nt", "-np", "-oj", "-of", base], {
      timeoutMs,
      maxOutputBytes: 200 * 1024,
      signal,
    });
    return { text, language: await readLanguage(json) };
  } finally {
    await rm(json, { force: true });
  }
}

async function readLanguage(json: string): Promise<string | null> {
  try {
    const raw = await readFile(json, { encoding: "utf8" });
    if (raw.length > 4 * 1024 * 1024) return null;
    const lang = (JSON.parse(raw) as { result?: { language?: unknown } }).result?.language;
    return typeof lang === "string" && LANGUAGE_CODE.test(lang) ? lang : null;
  } catch {
    return null;
  }
}
