import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { discoveryUrl, OidcClient } from "../src/auth/oidc.ts";
import { ORIGIN } from "./harness.ts";

/**
 * In-process fake OIDC provider shaped like PocketID: a discovery document, a
 * JWKS and a token endpoint, all answered through an injected fetch. It signs
 * ID tokens with RS256 (PocketID's default) or, on request, ES256 / EdDSA or a
 * forbidden algorithm. Nothing leaves the process.
 */
export const ISSUER = "https://id.example.test";
export const CLIENT_ID = "3f0c9a52-6b1e-4f7a-9d2c-0e8b7a6c5d4e";
const CLIENT_SECRET = "test-secret";

const ENDPOINTS = {
  authorization: `${ISSUER}/authorize`,
  token: `${ISSUER}/api/oidc/token`,
  jwks: `${ISSUER}/.well-known/jwks.json`,
};

type SigningAlg = "RS256" | "PS256" | "ES256" | "EdDSA" | "ML-DSA-65";
type Key = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

export interface NextLogin {
  sub: string;
  /** null: no email claim at all (a PocketID user without an address). */
  email?: string | null;
  /** null: no email_verified claim. */
  email_verified?: boolean | string | null;
  /** Overrides, e.g. a wrong audience or nonce. */
  claims?: Partial<JWTPayload> & Record<string, unknown>;
  /** Sign with a key the client does not trust. */
  foreignKey?: boolean;
  /** Signature algorithm (default RS256); "HS256" signs with the client secret, "none" leaves it unsigned. */
  alg?: SigningAlg | "HS256" | "none";
}

export async function createFakeOidc(options: { discovery?: Record<string, unknown> } = {}) {
  const trusted = {} as Record<SigningAlg, Key>;
  const publicKeys = await Promise.all(
    (["RS256", "PS256", "ES256", "EdDSA", "ML-DSA-65"] as const).map(async (alg) => {
      const { publicKey, privateKey } = await generateKeyPair(alg, { extractable: true });
      trusted[alg] = privateKey;
      return { ...(await exportJWK(publicKey)), kid: `k-${alg}`, alg, use: "sig" };
    }),
  );
  const foreign = (await generateKeyPair("RS256")).privateKey;
  const codes = new Map<string, { login: NextLogin; nonce: string; challenge: string }>();
  let counter = 0;
  const tokenRequests: URLSearchParams[] = [];
  const requests = { discovery: 0, jwks: 0 };
  const discovery = {
    issuer: ISSUER,
    authorization_endpoint: ENDPOINTS.authorization,
    token_endpoint: ENDPOINTS.token,
    jwks_uri: ENDPOINTS.jwks,
    id_token_signing_alg_values_supported: ["RS256"],
    code_challenge_methods_supported: ["S256", "plain"],
    ...options.discovery,
  };

  async function sign(payload: JWTPayload, login: NextLogin): Promise<string> {
    const alg = login.alg ?? "RS256";
    if (alg === "none") {
      const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
      return `${part({ alg: "none", typ: "JWT" })}.${part(payload)}.`;
    }
    if (alg === "HS256") {
      return new SignJWT(payload).setProtectedHeader({ alg, kid: "k-RS256" }).sign(new TextEncoder().encode(CLIENT_SECRET.padEnd(32, "x")));
    }
    const key = login.foreignKey ? foreign : trusted[alg];
    return new SignJWT(payload).setProtectedHeader({ alg: login.foreignKey ? "RS256" : alg, kid: `k-${login.foreignKey ? "RS256" : alg}` }).sign(key);
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === discoveryUrl(ISSUER)) {
      requests.discovery++;
      return Response.json(discovery);
    }
    if (url === ENDPOINTS.jwks) {
      requests.jwks++;
      return Response.json({ keys: publicKeys });
    }
    if (url !== ENDPOINTS.token) return new Response("not found", { status: 404 });
    const form = new URLSearchParams(String(init?.body ?? ""));
    tokenRequests.push(form);
    const entry = codes.get(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    const pkceOk = entry && createHash("sha256").update(verifier).digest("base64url") === entry.challenge;
    if (!entry || !pkceOk || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    codes.delete(form.get("code")!);
    const now = Math.floor(Date.now() / 1000);
    const { login } = entry;
    const email = login.email === undefined ? `${login.sub}@example.test` : login.email;
    const verified = login.email_verified === undefined ? true : login.email_verified;
    const idToken = await sign(
      {
        iss: ISSUER,
        aud: CLIENT_ID,
        sub: login.sub,
        ...(email !== null ? { email } : {}),
        ...(verified !== null ? { email_verified: verified } : {}),
        nonce: entry.nonce,
        iat: now,
        exp: now + 3600,
        ...login.claims,
      },
      login,
    );
    return Response.json({ access_token: "dropped", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
  };

  const client = new OidcClient({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: `${ORIGIN}/api/v1/auth/oidc/callback`,
    fetch: fakeFetch,
  });

  return {
    client,
    fetch: fakeFetch,
    tokenRequests,
    requests,
    /**
     * What the provider does after the user confirms with a passkey: remembers the
     * login for the authorization request and returns the code it would send back.
     */
    approve(authorizationUrl: string, login: NextLogin): { code: string; state: string } {
      const u = new URL(authorizationUrl);
      const code = `code-${++counter}`;
      codes.set(code, { login, nonce: u.searchParams.get("nonce")!, challenge: u.searchParams.get("code_challenge")! });
      return { code, state: u.searchParams.get("state")! };
    },
  };
}
