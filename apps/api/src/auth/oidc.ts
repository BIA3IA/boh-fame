import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, errors as joseErrors, type JWTVerifyGetKey, jwtVerify } from "jose";

/**
 * OpenID Connect Authorization Code flow with PKCE, state and nonce (spec §17.1,
 * §23.5), server-side only: the browser never sees a provider token. The ID
 * token is verified against the provider's JWKS (signature, issuer, audience,
 * expiry), then nonce and `email_verified` are checked here.
 *
 * Endpoints, key set and HTTP client are injectable: tests run a fake provider
 * and never contact Google.
 */

export interface OidcEndpoints {
  /** Accepted `iss` values (Google issues both forms). */
  issuers: string[];
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
}

/** https://accounts.google.com/.well-known/openid-configuration, pinned. */
export const GOOGLE_ENDPOINTS: OidcEndpoints = {
  issuers: ["https://accounts.google.com", "accounts.google.com"],
  authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenEndpoint: "https://oauth2.googleapis.com/token",
  jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
};

/** Test provider (GOOGLE_OIDC_TEST_ISSUER): same paths as tests/e2e/fake-oidc.mjs. */
export function testEndpoints(issuer: string): OidcEndpoints {
  const base = issuer.replace(/\/$/, "");
  return { issuers: [base], authorizationEndpoint: `${base}/authorize`, tokenEndpoint: `${base}/token`, jwksUri: `${base}/jwks` };
}

export type OidcFailure = "token_exchange" | "invalid_token" | "nonce" | "unverified_email" | "claims";

export class OidcError extends Error {
  readonly reason: OidcFailure;
  constructor(reason: OidcFailure, detail?: string) {
    // The detail never contains tokens or codes: only a short technical cause.
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "OidcError";
    this.reason = reason;
  }
}

export interface VerifiedIdentity {
  subject: string;
  /** Lowercased verified email. */
  email: string;
}

export interface OidcClientOptions {
  endpoints: OidcEndpoints;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Key set for ID token signatures; default: the provider's remote JWKS (cached). */
  keys?: JWTVerifyGetKey;
  /** HTTP client for the token endpoint; default: global fetch. */
  fetch?: typeof fetch;
  now?: () => Date;
}

export const randomUrlToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");

export class OidcClient {
  private readonly options: OidcClientOptions;
  private readonly keys: JWTVerifyGetKey;
  private readonly httpFetch: typeof fetch;

  constructor(options: OidcClientOptions) {
    this.options = options;
    this.keys = options.keys ?? createRemoteJWKSet(new URL(options.endpoints.jwksUri), { timeoutDuration: 10_000, cooldownDuration: 30_000 });
    this.httpFetch = options.fetch ?? fetch;
  }

  authorizationUrl(params: { state: string; nonce: string; codeVerifier: string }): string {
    const url = new URL(this.options.endpoints.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      // Minimization (spec §23.7): identity and email only, no profile, no offline access.
      scope: "openid email",
      state: params.state,
      nonce: params.nonce,
      code_challenge: pkceChallenge(params.codeVerifier),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return url.href;
  }

  /** Exchanges the code (with the PKCE verifier) and verifies the returned ID token. */
  async complete(params: { code: string; codeVerifier: string; nonce: string }): Promise<VerifiedIdentity> {
    const idToken = await this.exchange(params.code, params.codeVerifier);
    return this.verify(idToken, params.nonce);
  }

  private async exchange(code: string, codeVerifier: string): Promise<string> {
    let res: Response;
    try {
      res = await this.httpFetch(this.options.endpoints.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: this.options.redirectUri,
          client_id: this.options.clientId,
          client_secret: this.options.clientSecret,
          code_verifier: codeVerifier,
        }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OidcError("token_exchange", "network");
    }
    if (!res.ok) throw new OidcError("token_exchange", `status ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new OidcError("token_exchange", "body");
    }
    // Only the ID token is used; access and refresh tokens are dropped unread.
    const idToken = (body as { id_token?: unknown } | null)?.id_token;
    if (typeof idToken !== "string" || idToken.length > 8192) throw new OidcError("token_exchange", "no id_token");
    return idToken;
  }

  async verify(idToken: string, expectedNonce: string): Promise<VerifiedIdentity> {
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, this.keys, {
        issuer: this.options.endpoints.issuers,
        audience: this.options.clientId,
        algorithms: ["RS256"],
        clockTolerance: 60,
        requiredClaims: ["sub", "exp", "iat"],
        ...(this.options.now ? { currentDate: this.options.now() } : {}),
      }));
    } catch (err) {
      const kind = err instanceof joseErrors.JOSEError ? err.code : "unknown";
      throw new OidcError("invalid_token", kind);
    }
    // Several audiences: the token must have been issued to us (OIDC Core §3.1.3.7).
    if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== this.options.clientId) throw new OidcError("claims", "azp");
    if (typeof payload.nonce !== "string" || payload.nonce !== expectedNonce) throw new OidcError("nonce");
    const sub = payload.sub;
    if (typeof sub !== "string" || sub.length === 0 || sub.length > 255) throw new OidcError("claims", "sub");
    const email = payload.email;
    const verified = payload.email_verified === true || payload.email_verified === "true";
    if (typeof email !== "string" || email.length > 320 || !email.includes("@")) throw new OidcError("unverified_email", "no email");
    if (!verified) throw new OidcError("unverified_email");
    return { subject: sub, email: email.toLowerCase() };
  }
}
