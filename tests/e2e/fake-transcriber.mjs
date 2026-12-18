/**
 * The real transcriber service (apps/api/dist/transcriber.js, the same code the
 * `transcriber` container runs) with stand-ins for ffprobe, ffmpeg and whisper-cli
 * (apps/api/test/fake-media.ts): no native tools, no model, no real video.
 * The e2e uploads a tiny synthetic file whose markers say what "is heard".
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFakeMediaTools } from "../../apps/api/test/fake-media.ts";

const root = await mkdtemp(join(tmpdir(), "boh-e2e-transcriber-"));
const tools = await installFakeMediaTools(join(root, "bin"));
Object.assign(process.env, {
  PORT: process.env.E2E_TRANSCRIBER_PORT ?? "4176",
  TRANSCRIBER_WORK_DIR: join(root, "work"),
  FFMPEG_PATH: tools.ffmpeg,
  FFPROBE_PATH: tools.ffprobe,
  WHISPER_CLI_PATH: tools.whisper,
  WHISPER_MODEL_PATH: tools.model,
  WHISPER_MODEL_NAME: "fake",
  WHISPER_VERSION: "e2e",
  LOG_LEVEL: "warn",
});
await import("../../apps/api/dist/transcriber.js");
