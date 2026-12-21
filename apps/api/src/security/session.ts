import { createHash, randomBytes } from "node:crypto";
import { schema as s, type Tx } from "@boh/db";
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

export const now = (deps: Deps) => (deps.now ? deps.now() : new Date());

type Kind = SessionPrincipal["kind"];

/** Each browser session ends after SESSION_IDLE_DAYS of disuse. */
export function sessionExpiry(config: Deps["config"], at: Date): Date {
  return new Date(at.getTime() + config.SESSION_IDLE_DAYS * DAY_MS);
}

/** Guests vanish with their last session; accounts keep their data for ACCOUNT_IDLE_DAYS (docs/decisions.md). */
export function principalExpiry(config: Deps["config"], kind: Kind, at: Date): Date {
  const days = kind === "guest" ? config.SESSION_IDLE_DAYS : config.ACCOUNT_IDLE_DAYS;
  return new Date(at.getTime() + days * DAY_MS);
}

/** New session row with a fresh token; the caller sets the cookie once the transaction commits. */
export async function insertSession(tx: Tx, config: Deps["config"], principalId: string, at: Date) {
  const token = newSessionToken();
  const expiresAt = sessionExpiry(config, at);
  const [sess] = await tx
    .insert(s.sessions)
    .values({ principalId, tokenHash: hashToken(token), expiresAt, lastSeenAt: at })
    .returning({ id: s.sessions.id });
  if (!sess) throw new Error("session insert failed");
  return { token, sessionId: sess.id, expiresAt };
}

export function writeCookie(c: Context<AppEnv>, token: string, expiresAt: Date) {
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
        expiresAt = sessionExpiry(deps.config, at);
        await deps.db.transaction(async (tx) => {
          await tx.update(s.sessions).set({ lastSeenAt: at, expiresAt }).where(eq(s.sessions.id, row.sessionId));
          await tx
            .update(s.principals)
            .set({ lastActiveAt: at, expiresAt: principalExpiry(deps.config, row.kind, at) })
            .where(eq(s.principals.id, row.principalId));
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

/**
 * Pantries, personal lists, private stores and prices, own recipes, favorites
 * and cooking history need an account (docs/decisions.md, «Cosa serve
 * l'account»). Guests keep the open site and group rooms. Without any session
 * the answer is 401, with a guest session 403; the code is the same, so the
 * site can show one sign-in panel for both.
 */
export function accountRequired(session: SessionPrincipal | null): AppError {
  return new AppError(
    session ? 403 : 401,
    "ACCOUNT_REQUIRED",
    "Questa parte serve a chi ha un account: accedi per usarla. Se avevi già salvato qualcosa su questo browser, lo ritrovi dopo l'accesso.",
  );
}

export const ACCOUNT_KINDS = ["account", "operator"] as const;

export const hasAccount = <T extends { kind: SessionPrincipal["kind"] }>(session: T | null): session is T =>
  session !== null && (ACCOUNT_KINDS as readonly string[]).includes(session.kind);

export function requireAccount(c: Context<AppEnv>): SessionPrincipal {
  const session = c.get("session");
  if (!hasAccount(session)) throw accountRequired(session);
  return session;
}

/**
 * Catalogue operator routes (docs/algoritmi/alimenti.md §3.4, §10 step 9a): only
 * principals with `kind === "operator"`. No session answers 401; a guest or
 * normal account answers 403 FORBIDDEN.
 */
export function requireOperator(c: Context<AppEnv>): SessionPrincipal {
  const session = c.get("session");
  if (!session) {
    throw new AppError(401, "SESSION_REQUIRED", "Serve l'accesso dell'operatrice per questa sezione.");
  }
  if (session.kind !== "operator") {
    throw new AppError(403, "FORBIDDEN", "Questa sezione è riservata all'operatrice del catalogo.");
  }
  return session;
}

/**
 * The principal whose private data (own recipes, private stores and prices,
 * favorites) a request may read: signed-in accounts (including operators). A
 * guest's data from before accounts were required stays in the database,
 * hidden, until they sign in and the merge moves it to their account.
 */
export function accountIdOf(c: Context<AppEnv>): string | null {
  const session = c.get("session");
  return hasAccount(session) ? session.principalId : null;
}

/** POST /sessions/guest: reuse the current session or create a guest principal. */
export async function createGuestSession(c: Context<AppEnv>): Promise<{ session: SessionPrincipal; created: boolean }> {
  const existing = c.get("session");
  if (existing) return { session: existing, created: false };

  const deps = c.get("deps");
  const at = now(deps);

  const { session, token } = await deps.db.transaction(async (tx) => {
    const [principal] = await tx
      .insert(s.principals)
      .values({ kind: "guest", lastActiveAt: at, expiresAt: principalExpiry(deps.config, "guest", at) })
      .returning({ id: s.principals.id });
    if (!principal) throw new Error("principal insert failed");
    await tx.insert(s.preferences).values({ principalId: principal.id });
    const issued = await insertSession(tx, deps.config, principal.id, at);
    return { token: issued.token, session: { principalId: principal.id, kind: "guest" as const, sessionId: issued.sessionId, expiresAt: issued.expiresAt } };
  });

  writeCookie(c, token, session.expiresAt);
  c.set("session", session);
  return { session, created: true };
}

export async function revokeSession(deps: Deps, sessionId: string) {
  await deps.db.update(s.sessions).set({ revokedAt: sql`now()` }).where(and(eq(s.sessions.id, sessionId), isNull(s.sessions.revokedAt)));
}

export async function revokeAllSessions(deps: Deps, principalId: string) {
  await deps.db
    .update(s.sessions)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(s.sessions.principalId, principalId), isNull(s.sessions.revokedAt)));
}
