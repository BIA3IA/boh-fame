import { AiKeyPut } from "@boh/contracts";
import { type Context, Hono } from "hono";
import { aiProviderFor, keyStatus, removeKey, saveKey } from "../ai/keys.ts";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { hasAccount, requireAccount } from "../security/session.ts";

/**
 * The account's own AI key (docs/algoritmi/chiavi-ai.md §3). It comes in once and never goes out:
 * answers carry provider, last 4 characters, date and state.
 */

async function answer(c: Context<AppEnv>, principalId: string | null) {
  const { db, config } = c.get("deps");
  c.header("Cache-Control", "private, no-store");
  return c.json(await keyStatus(db, config.AI_KEYS_SECRET, principalId));
}

const refusedKey = (message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { key: [message] } });

export const aiKeyRoutes = new Hono<AppEnv>()
  /** Guests get an answer too (never a key): the import page says what TikTok needs before asking to sign in. */
  .get("/me/ai-key", async (c) => {
    const session = c.get("session");
    return answer(c, hasAccount(session) ? session.principalId : null);
  })
  .put("/me/ai-key", async (c) => {
    const session = requireAccount(c);
    const deps = c.get("deps");
    const secret = deps.config.AI_KEYS_SECRET;
    if (!secret) throw new AppError(503, "AI_UNAVAILABLE", "Per ora non si possono salvare chiavi AI.");
    const body = await jsonBody(c, AiKeyPut);
    // Wrong keys count too: this field must not become a way to try keys found around.
    enforceLimit(c, LIMITS.aiKeySaves);
    // Tried before saving, outside any transaction: «Chiave salvata» always means it worked.
    switch (await aiProviderFor(deps).verify(body.key)) {
      case "refused":
        throw refusedKey("Anthropic non accetta questa chiave: controlla di averla copiata tutta e che sia ancora attiva.");
      case "no_model":
        throw refusedKey("Questa chiave non può usare il modello che ci serve: creane un'altra nella console di Anthropic.");
      case "unreachable":
        throw new AppError(503, "DEPENDENCY_UNAVAILABLE", "Anthropic non risponde, quindi non possiamo provare la chiave. Non l'abbiamo salvata: riprova tra poco.", { retryable: true });
    }
    if (!(await saveKey(deps.db, secret, session.principalId, body.provider, body.key, deps.now?.() ?? new Date()))) {
      throw new AppError(401, "SESSION_REQUIRED", "Questo account non c'è più.");
    }
    return answer(c, session.principalId);
  })
  .delete("/me/ai-key", async (c) => {
    const session = requireAccount(c);
    await removeKey(c.get("deps").db, session.principalId, "anthropic");
    return answer(c, session.principalId);
  });
