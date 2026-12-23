import { VOICE_LIMITS, VoiceKey, VoiceNextBody, type VoiceFailed, type VoiceNextResult, type VoiceSaved } from "@boh/contracts";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import type { Logger } from "../log.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { hasAccount, now } from "../security/session.ts";
import { isAskedKey, nextTexts, recipeAudio, recipeVoices, reportFailure, saveAudio } from "../voice/store.ts";
import { ingestTokenMatches } from "./ingest.ts";

/**
 * «Una voce personale» for the steps (docs/algoritmi/voce-cucina.md). The site calls nobody:
 * whoever generates the audio asks what is missing and uploads it, with `Authorization: Bearer
 * <VOICE_TOKEN>`. Without the variable, or with a wrong token, every path answers 404.
 */

const missing = () => new AppError(404, "NOT_FOUND", "Questa risorsa non esiste.");

const requireVoiceToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!ingestTokenMatches(c.get("deps").config.VOICE_TOKEN, c.req.header("authorization"))) throw missing();
  c.header("Cache-Control", "no-store");
  // One key, one caller: the limit is on the key, not on the address.
  enforceLimit(c, LIMITS.voiceGenerator, 1, "generator");
  await next();
};

/** Malformed keys are answered like the ones never asked for. */
function keyParam(c: Context): string {
  const key = VoiceKey.safeParse(c.req.param("key"));
  if (!key.success) throw missing();
  return key.data;
}

export function voiceGeneratorRoutes(log: Logger) {
  const refused = (reason: string) => log.info("voice_audio_refused", { reason });
  return (
    new Hono<AppEnv>()
      .use("*", requireVoiceToken)
      .post("/next", async (c) => {
        const { voiceVersion } = await jsonBody(c, VoiceNextBody);
        const deps = c.get("deps");
        const texts = await nextTexts(deps.db, voiceVersion, now(deps));
        if (texts.length === 0) return c.body(null, 204);
        // Counts only: the texts are in the answer, not in the log.
        log.info("voice_texts_handed", { texts: texts.length });
        const body: VoiceNextResult = { texts };
        return c.json(body);
      })
      .put(
        "/audio/:key",
        // Before the body is read: a key the site never asked for is worth nothing.
        async (c, next) => {
          if (!(await isAskedKey(c.get("deps").db, keyParam(c)))) throw missing();
          await next();
        },
        bodyLimit({
          maxSize: VOICE_LIMITS.fileBytes,
          onError: async (c) => {
            await reportFailure((c as Context<AppEnv>).get("deps").db, keyParam(c));
            refused("troppo grande");
            throw new AppError(413, "BAD_REQUEST", "Il file supera 1 MB.");
          },
        }),
        async (c) => {
          const deps = c.get("deps");
          const key = keyParam(c);
          const outcome = await saveAudio(deps.db, key, Buffer.from(await c.req.arrayBuffer()), now(deps));
          if (outcome.kind === "unknown") throw missing();
          if (outcome.kind === "full") throw new AppError(409, "LIMIT_REACHED", "Lo spazio per l'audio è finito.");
          if (outcome.kind === "invalid") {
            refused(outcome.reason);
            throw new AppError(422, "VALIDATION_FAILED", "Questo audio non va bene.", { fieldErrors: { audio: [outcome.reason] } });
          }
          const body: VoiceSaved = { key, saved: true };
          return c.json(body);
        },
      )
      .post("/failures/:key", async (c) => {
        const body: VoiceFailed | null = await reportFailure(c.get("deps").db, keyParam(c));
        if (!body) throw missing();
        return c.json(body);
      })
      // The session API is mounted after this one: an unknown path must not fall through to it.
      .all("*", () => {
        throw missing();
      })
  );
}

/** Only a signed-in account, on every request; anyone else gets the answer of a recipe that is not there. */
const requireListener: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("deps").config.VOICE_TOKEN || !hasAccount(c.get("session"))) throw notFound();
  c.header("Cache-Control", "private, no-store");
  await next();
};

/** What the cook page asks, behind the session. Not a link anyone can share: each file is checked again. */
export const recipeVoiceRoutes = new Hono<AppEnv>()
  /** POST because it may note that this recipe has no audio yet: opening it with «Leggi i passi» on is asking. */
  .post("/recipes/:id/voice", requireListener, async (c) => {
    const deps = c.get("deps");
    const voices = await recipeVoices(deps.db, uuidParam(c, "id"), now(deps));
    if (!voices) throw notFound();
    return c.json(voices);
  })
  .get("/recipes/:id/voice/:key", requireListener, async (c) => {
    enforceLimit(c, LIMITS.voiceFiles);
    const data = await recipeAudio(c.get("deps").db, uuidParam(c, "id"), keyParam(c));
    if (!data) throw notFound();
    return c.body(new Uint8Array(data), 200, { "Content-Type": "audio/mp4", "Content-Length": String(data.length) });
  });
