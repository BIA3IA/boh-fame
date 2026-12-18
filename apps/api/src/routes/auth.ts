import { createHash, timingSafeEqual } from "node:crypto";
import type { SignInOutcome } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, lt, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { completeSignIn } from "../auth/accounts.ts";
import { OidcClient, OidcError, randomUrlToken } from "../auth/oidc.ts";
import type { AppEnv, Deps } from "../http/env.ts";
import { createLogger } from "../log.ts";
import { LIMITS, rateLimit } from "../security/rate-limit.ts";
import { clearSessionCookie, hashToken, now, requireSession, revokeSession, writeCookie } from "../security/session.ts";

/**
 * Sign in with OpenID Connect, i.e. PocketID (spec §17.1, docs/decisions.md
 * "Accesso con PocketID"). Both endpoints answer with redirects: the site shows
 * the outcome from `?accesso=<code>`. Nothing here renders HTML or puts a token
 * in a URL, a log line or a JSON body. The paths say `oidc`, not the product:
 * the callback registered in the provider is `${APP_ORIGIN}/api/v1/auth/oidc/callback`.
 */

/** Stored in auth_identities.provider and auth_login_attempts.provider. */
const PROVIDER = "pocketid" as const;
const ATTEMPT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_RETURN = "/impostazioni";

const clients = new WeakMap<Deps, OidcClient | null>();

/** The OIDC client for this deploy (one per app, so discovery and JWKS caches live), or null when not configured. */
export function oidcClientFor(deps: Deps): OidcClient | null {
  if (deps.oidc !== undefined) return deps.oidc;
  if (!clients.has(deps)) clients.set(deps, buildClient(deps));
  return clients.get(deps)!;
}

function buildClient(deps: Deps): OidcClient | null {
  const { config } = deps;
  if (!config.oidcEnabled) return null;
  return new OidcClient({
    issuer: config.OIDC_ISSUER!,
    clientId: config.OIDC_CLIENT_ID!,
    clientSecret: config.OIDC_CLIENT_SECRET!,
    redirectUri: `${config.APP_ORIGIN}/api/v1/auth/oidc/callback`,
    allowHttp: config.NODE_ENV !== "production",
    now: deps.now,
  });
}

/** Only same-site paths of the web app: no scheme, no `//host`, no backslashes, not the API. */
export function safeReturnTo(raw: string | undefined): string {
  if (!raw || raw.length > 200) return DEFAULT_RETURN;
  if (!/^\/(?![/\\])[^\s\\]*$/.test(raw) || raw.startsWith("/api/")) return DEFAULT_RETURN;
  return raw;
}

function withOutcome(returnTo: string, outcome: SignInOutcome): string {
  const url = new URL(returnTo, "http://x");
  url.searchParams.set("accesso", outcome);
  return `${url.pathname}${url.search}`;
}

const attemptCookieName = (deps: Deps) => (deps.config.secureCookies ? "__Host-bohfame-login" : "bohfame_login");

const sameText = (a: string, b: string) => {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};

function finish(c: Context<AppEnv>, returnTo: string, outcome: SignInOutcome) {
  c.header("Cache-Control", "no-store");
  return c.redirect(withOutcome(returnTo, outcome), 303);
}

export function authRoutes() {
  const routes = new Hono<AppEnv>();
  // One logger per app, created lazily from the deploy's level.
  let log: ReturnType<typeof createLogger> | null = null;
  const logger = (deps: Deps) => (log ??= createLogger(deps.config.LOG_LEVEL));

  routes.get("/auth/oidc/start", rateLimit(LIMITS.auth), async (c) => {
    const deps = c.get("deps");
    const returnTo = safeReturnTo(c.req.query("returnTo"));
    const client = oidcClientFor(deps);
    if (!client) return finish(c, returnTo, "non-configurato");
    // A sign-in starts from our own pages (or a typed address), never from another site.
    if (c.req.header("sec-fetch-site") === "cross-site") return finish(c, returnTo, "errore");

    const at = now(deps);
    const browserToken = randomUrlToken();
    const state = randomUrlToken();
    const nonce = randomUrlToken();
    const codeVerifier = randomUrlToken(48);
    let authorizationUrl: string;
    try {
      // First use discovers the provider; if it is unreachable, nothing is stored.
      authorizationUrl = await client.authorizationUrl({ state, nonce, codeVerifier });
    } catch (err) {
      if (!(err instanceof OidcError)) throw err;
      logger(deps).warn("auth_failed", { requestId: c.get("requestId"), reason: err.reason, detail: err.detail });
      return finish(c, returnTo, "errore");
    }
    await deps.db.delete(s.authLoginAttempts).where(lt(s.authLoginAttempts.expiresAt, at));
    await deps.db.insert(s.authLoginAttempts).values({
      browserTokenHash: hashToken(browserToken),
      provider: PROVIDER,
      state,
      nonce,
      codeVerifier,
      returnTo,
      createdAt: at,
      expiresAt: new Date(at.getTime() + ATTEMPT_TTL_MS),
    });
    // Binds the attempt to this browser: a callback opened elsewhere (login CSRF) finds no attempt.
    setCookie(c, attemptCookieName(deps), browserToken, {
      httpOnly: true,
      secure: deps.config.secureCookies,
      sameSite: "Lax",
      path: "/",
      maxAge: ATTEMPT_TTL_MS / 1000,
    });
    c.header("Cache-Control", "no-store");
    return c.redirect(authorizationUrl, 302);
  });

  routes.get("/auth/oidc/callback", rateLimit(LIMITS.auth), async (c) => {
    const deps = c.get("deps");
    const client = oidcClientFor(deps);
    const browserToken = getCookie(c, attemptCookieName(deps));
    deleteCookie(c, attemptCookieName(deps), { path: "/", secure: deps.config.secureCookies });
    if (!client) return finish(c, DEFAULT_RETURN, "non-configurato");

    // Single use: the attempt is consumed whatever happens next.
    const [attempt] =
      browserToken && browserToken.length <= 128
        ? await deps.db.delete(s.authLoginAttempts).where(eq(s.authLoginAttempts.browserTokenHash, hashToken(browserToken))).returning()
        : [];
    const at = now(deps);
    if (!attempt || attempt.expiresAt <= at || attempt.provider !== PROVIDER) return finish(c, DEFAULT_RETURN, "scaduto");
    const returnTo = safeReturnTo(attempt.returnTo);
    const state = c.req.query("state") ?? "";
    if (!sameText(state, attempt.state)) {
      logger(deps).warn("auth_state_mismatch", { requestId: c.get("requestId") });
      return finish(c, returnTo, "scaduto");
    }
    const providerError = c.req.query("error");
    if (providerError) {
      // The OAuth error code (access_denied, invalid_client, …) is not a secret and tells a
      // user who said no apart from a misconfigured client. Only a short [\w.-] code is logged.
      const error = /^[\w.-]{1,64}$/.test(providerError) ? providerError : "altro";
      logger(deps).info("auth_provider_error", { requestId: c.get("requestId"), error });
      return finish(c, returnTo, "annullato");
    }
    const code = c.req.query("code");
    if (!code || code.length > 2048) return finish(c, returnTo, "errore");

    let identity;
    try {
      identity = await client.complete({ code, codeVerifier: attempt.codeVerifier, nonce: attempt.nonce });
    } catch (err) {
      if (!(err instanceof OidcError)) throw err;
      logger(deps).warn("auth_failed", { requestId: c.get("requestId"), reason: err.reason, detail: err.detail });
      return finish(c, returnTo, "errore");
    }
    const allowed = deps.config.authAllowedEmails;
    // Checked at every sign-in, so removing an address from the list also closes existing accounts.
    // The list needs an address the provider vouches for; without the list, none is required.
    if (allowed && identity.email === null) {
      logger(deps).warn("auth_unverified_email", { requestId: c.get("requestId") });
      return finish(c, returnTo, "non-verificato");
    }
    if (allowed && !allowed.includes(identity.email!)) {
      logger(deps).warn("auth_not_allowed", { requestId: c.get("requestId") });
      return finish(c, returnTo, "non-ammesso");
    }

    const result = await completeSignIn(deps, PROVIDER, identity, c.get("session"), at);
    writeCookie(c, result.token, result.expiresAt);
    logger(deps).info("auth_signed_in", { requestId: c.get("requestId"), outcome: result.outcome });
    return finish(c, returnTo, "ok");
  });

  routes.post("/auth/logout", async (c) => {
    const session = requireSession(c);
    const deps = c.get("deps");
    await revokeSession(deps, session.sessionId);
    // Only this browser: other devices of the same account stay signed in.
    clearSessionCookie(c);
    c.set("session", null);
    return c.body(null, 204);
  });

  return routes;
}

/** Account info for /me and the export. Never a token. */
export async function accountInfo(deps: Deps, principalId: string) {
  const [row] = await deps.db
    .select({ provider: s.authIdentities.provider, email: s.authIdentities.email, createdAt: s.authIdentities.createdAt, lastLoginAt: s.authIdentities.lastLoginAt })
    .from(s.authIdentities)
    .where(eq(s.authIdentities.principalId, principalId))
    .orderBy(sql`${s.authIdentities.lastLoginAt} desc`)
    .limit(1);
  return row ?? null;
}
