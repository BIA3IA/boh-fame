import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Stand-ins for ffprobe, ffmpeg and whisper-cli, so the real transcriber service
 * (apps/api/src/transcriber) runs in tests and in the e2e without native tools,
 * models or real videos. A synthetic "video" is a container magic number followed
 * by markers the fakes read:
 *
 *   DURATION=<s>;      what ffprobe answers (missing: ffprobe fails)
 *   LENGTH=<s>;        how long the audio really is (default 1 s; ffmpeg honours -t)
 *   NOAUDIO;           ffmpeg finds no audio track
 *   SAY=<base64>;      the words whisper "hears"
 *   LANG=<code>;       the language whisper detects (default it), written to its JSON
 *   SLEEP=<ms>;        whisper takes this long
 *   WHISPERFAIL;       whisper exits with an error
 *
 * Every file is synthetic and tiny: nothing is downloaded, nothing is a real video.
 * Plain JavaScript with this Node's own path in the shebang: the service runs tools
 * with a minimal PATH.
 */

export interface SyntheticVideo {
  container?: "mp4" | "webm" | "text";
  /** What the container declares; null: no duration in the header (ffprobe gives none). */
  seconds?: number | null;
  /** How long the audio track really is, in seconds (default 1). */
  length?: number;
  say?: string;
  /** What whisper "detects" with -l auto (default it). */
  language?: string;
  noAudio?: boolean;
  sleepMs?: number;
  whisperFails?: boolean;
  /** Extra bytes, to test size limits. */
  padding?: number;
}

const MP4_HEAD = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]);
const WEBM_HEAD = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81]);

export function syntheticVideo(v: SyntheticVideo = {}): Buffer {
  const head = v.container === "webm" ? WEBM_HEAD : v.container === "text" ? Buffer.from("not a video at all") : MP4_HEAD;
  const markers = [
    v.seconds === null ? "" : `DURATION=${v.seconds ?? 42};`,
    v.length !== undefined ? `LENGTH=${v.length};` : "",
    v.noAudio ? "NOAUDIO;" : "",
    `SAY=${Buffer.from(v.say ?? "", "utf8").toString("base64")};`,
    v.language ? `LANG=${v.language};` : "",
    v.sleepMs ? `SLEEP=${v.sleepMs};` : "",
    v.whisperFails ? "WHISPERFAIL;" : "",
  ].join("");
  return Buffer.concat([head, Buffer.from(markers, "latin1"), Buffer.alloc(v.padding ?? 64)]);
}

const FFPROBE = `
import { readFileSync } from "node:fs";
const file = process.argv.at(-1).replace(/^file:/, "");
const m = /DURATION=([0-9.]+);/.exec(readFileSync(file, "latin1"));
if (!m) process.exit(1);
process.stdout.write(m[1] + "\\n");
`;

const FFMPEG = `
import { readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const input = args[args.indexOf("-i") + 1].replace(/^file:/, "");
const output = args.at(-1).replace(/^file:/, "");
const text = readFileSync(input, "latin1");
if (text.includes("NOAUDIO;")) process.exit(1);
const keep = (text.match(/(?:SAY|SLEEP|LANG)=[^;]*;|WHISPERFAIL;/g) ?? []).join("");
const length = Number(/LENGTH=([0-9.]+);/.exec(text)?.[1] ?? 1);
const limit = args.includes("-t") ? Number(args[args.indexOf("-t") + 1]) : Infinity;
const pcm = Math.round(Math.min(length, limit) * 32000) - keep.length;
const header = Buffer.alloc(44);
header.write("RIFF", 0, "latin1");
header.write("WAVE", 8, "latin1");
writeFileSync(output, Buffer.concat([header, Buffer.from(keep, "latin1"), Buffer.alloc(Math.max(0, pcm))]));
`;

const WHISPER = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(new URL("./whisper.args", import.meta.url), JSON.stringify(args) + "\\n");
const text = readFileSync(args[args.indexOf("-f") + 1], "latin1");
if (text.includes("WHISPERFAIL;")) process.exit(1);
const sleep = Number(/SLEEP=(\\d+);/.exec(text)?.[1] ?? 0);
if (sleep) await new Promise((r) => setTimeout(r, sleep));
const say = /SAY=([A-Za-z0-9+/=]*);/.exec(text)?.[1] ?? "";
const words = Buffer.from(say, "base64").toString("utf8");
// Like whisper-cli -oj -of <base>: the result as JSON, with the detected language.
if (args.includes("-oj")) {
  const lang = args[args.indexOf("-l") + 1] === "auto" ? (/LANG=([a-z]+);/.exec(text)?.[1] ?? "it") : args[args.indexOf("-l") + 1];
  writeFileSync(args[args.indexOf("-of") + 1] + ".json", JSON.stringify({ result: { language: lang }, transcription: [{ text: words }] }));
}
process.stdout.write(words + "\\n");
`;

export interface FakeTools {
  ffmpeg: string;
  ffprobe: string;
  whisper: string;
  model: string;
  threads: number;
  /** One JSON array of arguments per whisper run. */
  whisperArgsLog: string;
}

export async function installFakeMediaTools(dir: string): Promise<FakeTools> {
  await mkdir(dir, { recursive: true });
  const write = async (name: string, body: string) => {
    const path = join(dir, `${name}.mjs`);
    await writeFile(path, `#!${process.execPath}\n${body}`);
    await chmod(path, 0o755);
    return path;
  };
  const model = join(dir, "ggml-fake.bin");
  await writeFile(model, "not a model");
  return {
    ffprobe: await write("ffprobe", FFPROBE),
    ffmpeg: await write("ffmpeg", FFMPEG),
    whisper: await write("whisper", WHISPER),
    model,
    threads: 1,
    whisperArgsLog: join(dir, "whisper.args"),
  };
}
