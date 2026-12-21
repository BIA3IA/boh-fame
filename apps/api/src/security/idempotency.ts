import { createHash } from "node:crypto";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, eq, gt } from "drizzle-orm";
import type { Context } from "hono";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";

const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Replays the stored result when the same principal repeats an operation with
 * the same Idempotency-Key and payload (spec §21.5). A different payload under
 * the same key is a client bug and is refused.
 */
export async function withIdempotency<T>(
  c: Context<AppEnv>,
  principalId: string,
  operation: string,
  payload: unknown,
  run: () => Promise<{ status: 200 | 201 | 202; body: T }>,
  db: Database | Tx = c.get("deps").db,
): Promise<{ status: 200 | 201 | 202; body: T }> {
  const key = c.req.header("idempotency-key");
  if (!key) return run();
  if (key.length > 128) throw new AppError(400, "BAD_REQUEST", "Idempotency-Key troppo lunga.");

  const payloadHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const where = and(
    eq(s.idempotencyRecords.principalId, principalId),
    eq(s.idempotencyRecords.operation, operation),
    eq(s.idempotencyRecords.key, key),
  );
  const [existing] = await db.select().from(s.idempotencyRecords).where(and(where, gt(s.idempotencyRecords.expiresAt, new Date())));
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new AppError(422, "VALIDATION_FAILED", "Questa chiave è già stata usata per una richiesta diversa.");
    }
    return { status: existing.statusCode as 200 | 201 | 202, body: existing.response as T };
  }

  const result = await run();
  await db
    .insert(s.idempotencyRecords)
    .values({ principalId, operation, key, payloadHash, statusCode: result.status, response: result.body, expiresAt: new Date(Date.now() + TTL_MS) })
    .onConflictDoNothing();
  return result;
}
