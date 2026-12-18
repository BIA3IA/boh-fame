import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { z } from "zod";
import { createLogger } from "../log.ts";
import { TranscriberService } from "./service.ts";

/**
 * Entry point of the `transcriber` service: the boh-fame image started with the
 * command `transcriber` (deploy/entrypoint.sh). No database, no outside network,
 * no migrations: docs/algoritmi/import.md §7.4, docs/deploy.md.
 */

const Env = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  /** Shared with the app (TRANSCRIBER_TOKEN there too). A secret. */
  TRANSCRIBER_TOKEN: z.string().min(32, "TRANSCRIBER_TOKEN: almeno 32 caratteri"),
  /** Where videos (seconds) and audio (at most 2 hours) live. Emptied at start. */
  TRANSCRIBER_WORK_DIR: z.string().min(1).default("/work"),
  FFMPEG_PATH: z.string().min(1).default("/opt/transcriber/bin/ffmpeg"),
  FFPROBE_PATH: z.string().min(1).default("/opt/transcriber/bin/ffprobe"),
  WHISPER_CLI_PATH: z.string().min(1).default("/opt/transcriber/bin/whisper-cli"),
  /** whisper.cpp ggml weights, baked into the image with a checked sha256 (Dockerfile). */
  WHISPER_MODEL_PATH: z.string().min(1).default("/opt/transcriber/models/ggml-small.bin"),
  WHISPER_MODEL_NAME: z.string().min(1).default("small"),
  /** Pinned in the Dockerfile. */
  WHISPER_VERSION: z.string().min(1).default("unknown"),
  /** 1: a 3-minute video fits the 10-minute limit even on a slow core (docs/algoritmi/import.md §7.4). */
  WHISPER_THREADS: z.coerce.number().int().min(1).max(8).default(1),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

const present = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ""));
const parsed = Env.safeParse(present);
if (!parsed.success) {
  process.stderr.write(`Configurazione non valida:\n${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n")}\n`);
  process.exit(1);
}
const env = parsed.data;
const log = createLogger(env.LOG_LEVEL);

// A tool or a model this user cannot use would fail every video: better not to start at all.
const unusable: string[] = [];
for (const [path, mode] of [
  [env.FFMPEG_PATH, constants.X_OK],
  [env.FFPROBE_PATH, constants.X_OK],
  [env.WHISPER_CLI_PATH, constants.X_OK],
  [env.WHISPER_MODEL_PATH, constants.R_OK],
] as const) {
  await access(path, mode).catch(() => unusable.push(path));
}
if (unusable.length) {
  log.error("transcriber_tools_unusable", { paths: unusable });
  process.exit(1);
}

const service = new TranscriberService({
  token: env.TRANSCRIBER_TOKEN,
  workDir: env.TRANSCRIBER_WORK_DIR,
  tools: { ffmpeg: env.FFMPEG_PATH, ffprobe: env.FFPROBE_PATH, whisper: env.WHISPER_CLI_PATH, model: env.WHISPER_MODEL_PATH, threads: env.WHISPER_THREADS },
  engineVersion: env.WHISPER_VERSION,
  modelName: env.WHISPER_MODEL_NAME,
  log,
});
await service.start();
const server = service.createServer();
server.listen(env.PORT, "0.0.0.0", () => log.info("transcriber_listening", { port: env.PORT, model: env.WHISPER_MODEL_NAME, threads: env.WHISPER_THREADS }));

const shutdown = () => {
  service.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
