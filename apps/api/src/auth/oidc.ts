import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, customFetch, errors as joseErrors, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";

/**
 * OpenID Connect Authorization Code flow with PKCE, state and nonce (spec §17.1,
 * §23.5), server-side only: the browser never sees a provider token. The
 * provider is PocketID (docs/decisions.md, "Accesso con PocketID"), but nothing
 * here is specific to it: endpoints come from OIDC discovery under the
 * configured issuer. The ID token is verified against the discovered JWKS
 * (signature with an asymmetric algorithm, issuer, audience, expiry), then
 * nonce and the email claims are checked here.
 *
 * The HTTP client is injectable: tests run a fake provider and never leave the process.
 */

/**
 * Asymmetric signatures only: every algorithm PocketID can sign ID tokens with
 * (RS256 by default; PS256, ES256, ES384, ML-DSA-65 and ML-DSA-87 per client or
 * after a key rotation), plus the rest of their families for other OIDC
 * providers. Never `none` and never HS*: a shared-secret signature would let
 * anyone holding the client secret mint tokens.
 */
export const ID_TOKEN_ALGORITHMS = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
  "ML-DSA-44",
  "ML-DSA-65",
  "ML-DSA-87",
] as const;

const DISCOVERY_TIMEOUT_MS = 10_000;
const TOKEN_TIMEOUT_MS = 10_000;

export type OidcFailure = "discovery" | "token_exchange" | "invalid_token" | "nonce" | "claims";

export class OidcError extends Error {
  readonly reason: OidcFailure;
  /** Short technical cause, safe to log: never a token, a code or a secret. */
  readonly detail: string | undefined;
  constructor(reason: OidcFailure, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "OidcError";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface VerifiedIdentity {
  subject: string;
  /** Lowercased email, only when the provider says it is verified; otherwise null. */
  email: string | null;
}

export interface OidcClientOptions {
  /** Exactly the provider's `issuer` (for PocketID: its APP_URL, no trailing slash). */
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Accept http:// endpoints (development and tests; never in production). */
  allowHttp?: boolean;
  /** HTTP client for discovery, the token endpoint and the JWKS; default: global fetch. */
  fetch?: typeof fetch;
  now?: () => Date;
}

/** The part of the discovery document we use (OpenID Connect Discovery 1.0 §3). */
const DiscoveryDocument = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
});

interface Provider {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  keys: JWTVerifyGetKey;
}

export const randomUrlToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier, "ascii").digest("base64url");

/** Discovery URL for an issuer: a trailing slash is dropped before the well-known path (Discovery §4). */
export const discoveryUrl = (issuer: string) => `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;

export class OidcClient {
  private readonly options: OidcClientOptions;
  private readonly httpFetch: typeof fetch;
  /** Discovery result, fetched on first use and kept for the life of the process. */
  private provider: Promise<Provider> | null = null;

  constructor(options: OidcClientOptions) {
    this.options = options;
    this.httpFetch = options.fetch ?? fetch;
  }

  /**
   * Lazily discovers the provider. A failure is not cached: the next sign-in
   * tries again, so a provider that was down at startup does not need a restart.
   */
  private discover(): Promise<Provider> {
    this.provider ??= this.fetchProvider().catch((err: unknown) => {
      this.provider = null;
      throw err;
    });
    return this.provider;
  }

  private async fetchProvider(): Promise<Provider> {
    let res: Response;
    try {
      res = await this.httpFetch(discoveryUrl(this.options.issuer), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
    } catch {
      throw new OidcError("discovery", "network");
    }
    if (!res.ok) throw new OidcError("discovery", `status ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new OidcError("discovery", "body");
    }
    const doc = DiscoveryDocument.safeParse(body);
    if (!doc.success) throw new OidcError("discovery", "document");
    // OIDC Discovery §4.3: the issuer in the document must be identical to the configured one.
    if (doc.data.issuer !== this.options.issuer) throw new OidcError("discovery", `issuer mismatch (${doc.data.issuer.slice(0, 200)})`);
    const authorizationEndpoint = this.endpoint(doc.data.authorization_endpoint, "authorization_endpoint");
    const tokenEndpoint = this.endpoint(doc.data.token_endpoint, "token_endpoint");
    const jwksUri = this.endpoint(doc.data.jwks_uri, "jwks_uri");
    // Key rotation: an unknown `kid` refetches the set (at most every 30 s).
    const keys = createRemoteJWKSet(new URL(jwksUri), {
      timeoutDuration: 10_000,
      cooldownDuration: 30_000,
      ...(this.options.fetch ? { [customFetch]: this.options.fetch } : {}),
    });
    return { authorizationEndpoint, tokenEndpoint, keys };
  }

  private endpoint(raw: string, name: string): string {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new OidcError("discovery", `${name} not a URL`);
    }
    const ok = url.protocol === "https:" || (this.options.allowHttp === true && url.protocol === "http:");
    if (!ok) throw new OidcError("discovery", `${name} not https`);
    return url.href;
  }

  async authorizationUrl(params: { state: string; nonce: string; codeVerifier: string }): Promise<string> {
    const provider = await this.discover();
    const url = new URL(provider.authorizationEndpoint);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      // Minimization (spec §23.7): identity and email only, no profile, no groups, no offline access.
      scope: "openid email",
      state: params.state,
      nonce: params.nonce,
      code_challenge: pkceChallenge(params.codeVerifier),
      code_challenge_method: "S256",
    }).toString();
    return url.href;
  }

  /** Exchanges the code (with the PKCE verifier) and verifies the returned ID token. */
  async complete(params: { code: string; codeVerifier: string; nonce: string }): Promise<VerifiedIdentity> {
    const provider = await this.discover();
    const idToken = await this.exchange(provider, params.code, params.codeVerifier);
    return this.verify(provider, idToken, params.nonce);
  }

  private async exchange(provider: Provider, code: string, codeVerifier: string): Promise<string> {
    let res: Response;
    try {
      res = await this.httpFetch(provider.tokenEndpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        // client_secret_post: supported by PocketID and by every provider we would consider.
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: this.options.redirectUri,
          client_id: this.options.clientId,
          client_secret: this.options.clientSecret,
          code_verifier: codeVerifier,
        }).toString(),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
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

  private async verify(provider: Provider, idToken: string, expectedNonce: string): Promise<VerifiedIdentity> {
    let payload;
    try {
      ({ payload } = await jwtVerify(idToken, provider.keys, {
        issuer: this.options.issuer,
        audience: this.options.clientId,
        algorithms: [...ID_TOKEN_ALGORITHMS],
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
    // PocketID sends `email` and `email_verified` only when the user has an address, and
    // `email_verified` is false unless an admin verified it (or "Emails verified by default"
    // is on). An unverified address is not kept; whether sign-in needs one is up to the
    // caller (AUTH_ALLOWED_EMAILS).
    const email = payload.email;
    const verified = payload.email_verified === true || payload.email_verified === "true";
    const usable = typeof email === "string" && email.length <= 320 && email.includes("@");
    return { subject: sub, email: usable && verified ? email.toLowerCase() : null };
  }
}
