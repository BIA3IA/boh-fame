import type { AiKeyInfo, AiKeyState, AiKeyStatus, AiProviderName } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { and, eq } from "drizzle-orm";
import type { Config } from "../config.ts";
import { AppError } from "../http/errors.ts";
import { IMPORT_MESSAGES, type ItemFailure } from "../import/messages.ts";
import { AnthropicProvider } from "./anthropic.ts";
import { openKey, sealKey } from "./crypto.ts";
import type { AiProvider } from "./provider.ts";

/** Personal AI keys (docs/algoritmi/chiavi-ai.md): each account's own, never someone else's. */

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Db = Database | Tx;

/** A key that can be used now, or why there is none. `iv` tells this write from the next one. */
export type KeyLookup = { state: "ok"; key: string; rowId: string; iv: string } | { state: "none" | "refused" | "unreadable" | "unavailable" };
export type KeyProblem = Exclude<KeyLookup["state"], "ok">;

export function aiProviderFor(deps: { config: Pick<Config, "AI_TEST_UPSTREAM">; aiProvider?: AiProvider }): AiProvider {
  return deps.aiProvider ?? new AnthropicProvider(deps.config.AI_TEST_UPSTREAM);
}

async function readRow(db: Db, principalId: string, provider: AiProviderName) {
  const [row] = await db
    .select()
    .from(s.aiProviderKeys)
    .where(and(eq(s.aiProviderKeys.principalId, principalId), eq(s.aiProviderKeys.provider, provider)));
  return row;
}

export async function lookupKey(db: Db, secret: string | undefined, principalId: string, provider: AiProviderName = "anthropic"): Promise<KeyLookup> {
  if (!secret) return { state: "unavailable" };
  const row = await readRow(db, principalId, provider);
  if (!row) return { state: "none" };
  const key = openKey(secret, row);
  if (key === null) return { state: "unreadable" };
  return row.status === "refused" ? { state: "refused" } : { state: "ok", key, rowId: row.id, iv: row.iv };
}

/** Everything the API and the data export say about a key. */
export async function keyStatus(db: Db, secret: string | undefined, principalId: string | null, provider: AiProviderName = "anthropic"): Promise<AiKeyStatus> {
  const row = principalId ? await readRow(db, principalId, provider) : undefined;
  if (!row) return { available: !!secret, key: null };
  // Without the secret nobody can tell whether it still opens: its own state is shown.
  const state: AiKeyState = secret && openKey(secret, row) === null ? "unreadable" : (row.status as AiKeyState);
  const key: AiKeyInfo = { provider, last4: row.last4, savedAt: row.savedAt.toISOString(), state };
  return { available: !!secret, key };
}

/** Saves or replaces a key already tried with the provider. false: the account is gone. */
export async function saveKey(db: Database, secret: string, principalId: string, provider: AiProviderName, key: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    // The account first, then its key: the order of a deletion, which takes the row with it.
    const [account] = await tx.select({ id: s.principals.id }).from(s.principals).where(eq(s.principals.id, principalId)).for("key share");
    if (!account) return false;
    const values = { ...sealKey(secret, principalId, provider, key), last4: key.slice(-4), status: "ok", savedAt: now };
    await tx
      .insert(s.aiProviderKeys)
      .values({ principalId, provider, ...values })
      .onConflictDoUpdate({ target: [s.aiProviderKeys.principalId, s.aiProviderKeys.provider], set: values });
    return true;
  });
}

export async function removeKey(db: Database, principalId: string, provider: AiProviderName): Promise<void> {
  await db.delete(s.aiProviderKeys).where(and(eq(s.aiProviderKeys.principalId, principalId), eq(s.aiProviderKeys.provider, provider)));
}

/** The provider refused it while it was used. A key typed meanwhile (another iv) is left alone. */
export async function markRefused(db: Database, used: { rowId: string; iv: string }): Promise<void> {
  await db
    .update(s.aiProviderKeys)
    .set({ status: "refused" })
    .where(and(eq(s.aiProviderKeys.id, used.rowId), eq(s.aiProviderKeys.iv, used.iv)));
}

/** Why TikTok is closed, for one link of an import. «Riprova» helps once the key is in place. */
export function keyFailure(problem: KeyProblem): ItemFailure {
  switch (problem) {
    case "unavailable":
      return { code: "AI_UNAVAILABLE", message: IMPORT_MESSAGES.aiUnavailable, retryable: true };
    case "refused":
      return { code: "AI_KEY_REFUSED", message: IMPORT_MESSAGES.aiKeyRefused, retryable: true };
    case "unreadable":
      return { code: "AI_KEY_REQUIRED", message: IMPORT_MESSAGES.aiKeyUnreadable, retryable: true };
    case "none":
      return { code: "AI_KEY_REQUIRED", message: IMPORT_MESSAGES.aiKeyMissing, retryable: true };
  }
}

/** The same, when the whole request is refused. */
export function keyError(problem: KeyProblem): AppError {
  const f = keyFailure(problem);
  return new AppError(problem === "unavailable" ? 503 : 403, f.code, f.message);
}
