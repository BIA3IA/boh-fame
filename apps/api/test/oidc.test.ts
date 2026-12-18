import { describe, expect, it } from "vitest";
import { discoveryUrl, ID_TOKEN_ALGORITHMS, OidcClient, OidcError } from "../src/auth/oidc.ts";

/** Discovery rules of the OIDC client, without a database or a provider. */

const ISSUER = "https://id.example.test";

function clientWith(doc: Record<string, unknown> | (() => Response), opts: { issuer?: string; allowHttp?: boolean } = {}) {
  const calls: string[] = [];
  const fetchStub: typeof fetch = async (input) => {
    calls.push(String(input));
    return typeof doc === "function" ? doc() : Response.json(doc);
  };
  const client = new OidcClient({
    issuer: opts.issuer ?? ISSUER,
    clientId: "client",
    clientSecret: "secret",
    redirectUri: "http://localhost:5173/api/v1/auth/oidc/callback",
    allowHttp: opts.allowHttp ?? false,
    fetch: fetchStub,
  });
  return { client, calls };
}

const pocketId = (base = ISSUER) => ({
  issuer: base,
  authorization_endpoint: `${base}/authorize`,
  token_endpoint: `${base}/api/oidc/token`,
  jwks_uri: `${base}/.well-known/jwks.json`,
});

const params = { state: "s", nonce: "n", codeVerifier: "v".repeat(43) };

async function failure(p: Promise<unknown>): Promise<OidcError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(OidcError);
  return err as OidcError;
}

describe("OIDC discovery", () => {
  it("reads the endpoints from /.well-known/openid-configuration under the issuer", async () => {
    const { client, calls } = clientWith(pocketId());
    const url = new URL(await client.authorizationUrl(params));
    expect(calls).toEqual([`${ISSUER}/.well-known/openid-configuration`]);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get("scope")).toBe("openid email");
    expect(url.searchParams.has("prompt")).toBe(false);
  });

  it("caches the document", async () => {
    const { client, calls } = clientWith(pocketId());
    await client.authorizationUrl(params);
    await client.authorizationUrl(params);
    await Promise.all([client.authorizationUrl(params), client.authorizationUrl(params)]);
    expect(calls).toHaveLength(1);
  });

  it("drops one trailing slash before the well-known path, and still compares the issuer exactly", async () => {
    expect(discoveryUrl("https://id.example.test/")).toBe("https://id.example.test/.well-known/openid-configuration");
    expect(discoveryUrl("https://example.test/tenant")).toBe("https://example.test/tenant/.well-known/openid-configuration");
    const { client } = clientWith(pocketId(), { issuer: `${ISSUER}/` });
    expect((await failure(client.authorizationUrl(params))).detail).toMatch(/issuer mismatch/);
  });

  it("refuses a document whose issuer is not the configured one", async () => {
    const { client } = clientWith({ ...pocketId(), issuer: "https://evil.example" });
    const err = await failure(client.authorizationUrl(params));
    expect(err.reason).toBe("discovery");
    expect(err.detail).toMatch(/issuer mismatch/);
  });

  it("does not cache a failure", async () => {
    let status = 503;
    const { client, calls } = clientWith(() => (status === 200 ? Response.json(pocketId()) : new Response("down", { status })));
    expect((await failure(client.authorizationUrl(params))).detail).toBe("status 503");
    status = 200;
    await expect(client.authorizationUrl(params)).resolves.toMatch(/^https:\/\/id\.example\.test\/authorize\?/);
    expect(calls).toHaveLength(2);
  });

  it("refuses incomplete documents and non-https endpoints (http only when allowed)", async () => {
    const { jwks_uri: _, ...noJwks } = pocketId();
    expect((await failure(clientWith(noJwks).client.authorizationUrl(params))).detail).toBe("document");
    const plain = { ...pocketId(), token_endpoint: "http://id.example.test/api/oidc/token" };
    expect((await failure(clientWith(plain).client.authorizationUrl(params))).detail).toBe("token_endpoint not https");
    const local = pocketId("http://127.0.0.1:4175");
    await expect(clientWith(local, { issuer: "http://127.0.0.1:4175", allowHttp: true }).client.authorizationUrl(params)).resolves.toMatch(/^http:/);
    expect((await failure(clientWith(local, { issuer: "http://127.0.0.1:4175" }).client.authorizationUrl(params))).detail).toMatch(/not https/);
  });

  it("allows only asymmetric signature algorithms for ID tokens", () => {
    expect(ID_TOKEN_ALGORITHMS).toEqual(expect.arrayContaining(["RS256", "PS256", "ES256", "ES384", "EdDSA", "ML-DSA-65", "ML-DSA-87"]));
    for (const alg of ID_TOKEN_ALGORITHMS) expect(alg).not.toMatch(/^(HS|none)/i);
  });
});
