import { createHash } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { OidcClient, testEndpoints } from "../src/auth/oidc.ts";
import { ORIGIN } from "./harness.ts";

/**
 * In-process fake OIDC provider: issues RS256 ID tokens from a local key and
 * answers the token endpoint through an injected fetch. Nothing leaves the process.
 */
export const ISSUER = "https://oidc.test";
export const CLIENT_ID = "test-client.apps.example";

type Key = Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

export interface NextLogin {
  sub: string;
  email?: string;
  email_verified?: boolean | string;
  /** Overrides, e.g. a wrong audience or nonce. */
  claims?: Partial<JWTPayload> & Record<string, unknown>;
  /** Sign with a key the client does not trust. */
  foreignKey?: boolean;
}

export async function createFakeOidc() {
  const trusted = await generateKeyPair("RS256");
  const foreign = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(trusted.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { login: NextLogin; nonce: string; challenge: string }>();
  let counter = 0;
  const tokenRequests: URLSearchParams[] = [];

  async function sign(payload: JWTPayload, key: Key) {
    return new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(key);
  }

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== testEndpoints(ISSUER).tokenEndpoint) return new Response("not found", { status: 404 });
    const form = new URLSearchParams(String(init?.body ?? ""));
    tokenRequests.push(form);
    const entry = codes.get(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    const pkceOk = entry && createHash("sha256").update(verifier).digest("base64url") === entry.challenge;
    if (!entry || !pkceOk || form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== "test-secret") {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    codes.delete(form.get("code")!);
    const now = Math.floor(Date.now() / 1000);
    const { login } = entry;
    const idToken = await sign(
      {
        iss: ISSUER,
        aud: CLIENT_ID,
        sub: login.sub,
        email: login.email ?? `${login.sub}@example.test`,
        email_verified: login.email_verified ?? true,
        nonce: entry.nonce,
        iat: now,
        exp: now + 3600,
        ...login.claims,
      },
      login.foreignKey ? foreign.privateKey : trusted.privateKey,
    );
    return Response.json({ access_token: "dropped", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
  };

  const client = new OidcClient({
    endpoints: testEndpoints(ISSUER),
    clientId: CLIENT_ID,
    clientSecret: "test-secret",
    redirectUri: `${ORIGIN}/api/v1/auth/google/callback`,
    keys: createLocalJWKSet({ keys: [jwk] }),
    fetch: fakeFetch,
  });

  return {
    client,
    tokenRequests,
    /**
     * What the provider does after the user picks an account: remembers the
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
