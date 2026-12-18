import { randomBytes } from "node:crypto";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, eq, gt, isNull, or, sql, lt } from "drizzle-orm";
import { hashToken } from "../security/session.ts";

/**
 * Invite links shared by rooms and houses (docs/algoritmi/condivisione.md §5):
 * 192 random bits in the URL fragment, only the SHA-256 on the server, an
 * expiry, an optional number of uses and a revocation. Each feature keeps its
 * own rules on who may enter; this module only knows about links.
 */

type Db = Database | Tx;

/** 192 random bits, base64url. Only the SHA-256 reaches the database. */
export const newInviteToken = () => randomBytes(24).toString("base64url");
export const inviteHash = (token: string) => hashToken(token);

const tables = { room: s.roomInvites, house: s.houseInvites } as const;

/** A link is valid while it is not revoked, not expired and has uses left (no limit: always). */
export function validInvite(kind: keyof typeof tables, now: Date) {
  const t = tables[kind];
  return and(isNull(t.revokedAt), gt(t.expiresAt, now), or(isNull(t.maxUses), lt(t.uses, t.maxUses)));
}

/**
 * Spend one use of a link (appendice A.2). It runs last, after the locks and
 * the checks, inside the caller's transaction: when anything else fails the
 * transaction rolls back and the link keeps its use. Two people racing for the
 * last use: one gets the row, the other gets null («Questo invito non vale più»).
 */
export async function consumeInvite(tx: Db, kind: keyof typeof tables, token: string, now: Date): Promise<{ id: string } | null> {
  const t = tables[kind];
  const [row] = await tx
    .update(t)
    .set({ uses: sql`${t.uses} + 1` })
    .where(and(eq(t.tokenHash, inviteHash(token)), validInvite(kind, now)))
    .returning({ id: t.id });
  return row ?? null;
}
