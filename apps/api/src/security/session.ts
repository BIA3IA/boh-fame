import { createHash, randomBytes } from "node:crypto";
import { schema as s } from "@boh/db";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { AppError } from "../http/errors.ts";
import type { AppEnv, Deps, SessionPrincipal } from "../http/env.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 256-bit opaque token (spec §23.1). Only its hash reaches the database. */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const now = (deps: Deps) => (deps.now ? deps.now() : new Date());

function writeCookie(c: Context<AppEnv>, token: string, expiresAt: Date) {
  const { config } = c.get("deps");
  setCookie(c, config.sessionCookieName, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(c: Context<AppEnv>) {
  const { config } = c.get("deps");
  deleteCookie(c, config.sessionCookieName, { path: "/", secure: config.secureCookies });
}

/**
 * Resolves the cookie to a principal. Activity is written at most once a day
 * (spec §23.1) so polling never turns into a write per request.
 */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const deps = c.get("deps");
  c.set("session", null);
  const token = getCookie(c, deps.config.sessionCookieName);
  if (token && token.length <= 128) {
    const at = now(deps);
    const [row] = await deps.db
      .select({
        sessionId: s.sessions.id,
        principalId: s.principals.id,
        kind: s.principals.kind,
        lastSeenAt: s.sessions.lastSeenAt,
        expiresAt: s.sessions.expiresAt,
      })
      .from(s.sessions)
      .innerJoin(s.principals, eq(s.principals.id, s.sessions.principalId))
      .where(
        and(
          eq(s.sessions.tokenHash, hashToken(token)),
          isNull(s.sessions.revokedAt),
          gt(s.sessions.expiresAt, at),
          gt(s.principals.expiresAt, at),
        ),
      )
      .limit(1);
    if (row) {
      let expiresAt = row.expiresAt;
      if (at.getTime() - row.lastSeenAt.getTime() >= DAY_MS) {
        expiresAt = new Date(at.getTime() + deps.config.SESSION_IDLE_DAYS * DAY_MS);
        await deps.db.transaction(async (tx) => {
          await tx.update(s.sessions).set({ lastSeenAt: at, expiresAt }).where(eq(s.sessions.id, row.sessionId));
          await tx.update(s.principals).set({ lastActiveAt: at, expiresAt }).where(eq(s.principals.id, row.principalId));
        });
        writeCookie(c, token, expiresAt);
      }
      c.set("session", { principalId: row.principalId, kind: row.kind, sessionId: row.sessionId, expiresAt });
    }
  }
  await next();
};

export function requireSession(c: Context<AppEnv>): SessionPrincipal {
  const session = c.get("session");
  if (!session) {
    throw new AppError(401, "SESSION_REQUIRED", "Serve una sessione: salva qualcosa e la creiamo per te.", { retryable: true });
  }
  return session;
}

/** POST /sessions/guest: reuse the current session or create a guest principal. */
export async function createGuestSession(c: Context<AppEnv>): Promise<{ session: SessionPrincipal; created: boolean }> {
  const existing = c.get("session");
  if (existing) return { session: existing, created: false };

  const deps = c.get("deps");
  const at = now(deps);
  const expiresAt = new Date(at.getTime() + deps.config.SESSION_IDLE_DAYS * DAY_MS);
  const token = newSessionToken();

  const session = await deps.db.transaction(async (tx) => {
    const [principal] = await tx
      .insert(s.principals)
      .values({ kind: "guest", lastActiveAt: at, expiresAt })
      .returning({ id: s.principals.id });
    if (!principal) throw new Error("principal insert failed");
    await tx.insert(s.preferences).values({ principalId: principal.id });
    const [sess] = await tx
      .insert(s.sessions)
      .values({ principalId: principal.id, tokenHash: hashToken(token), expiresAt, lastSeenAt: at })
      .returning({ id: s.sessions.id });
    if (!sess) throw new Error("session insert failed");
    return { principalId: principal.id, kind: "guest" as const, sessionId: sess.id, expiresAt };
  });

  writeCookie(c, token, expiresAt);
  c.set("session", session);
  return { session, created: true };
}

export async function revokeAllSessions(deps: Deps, principalId: string) {
  await deps.db
    .update(s.sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(s.sessions.principalId, principalId), isNull(s.sessions.revokedAt)));
}
