// Fake OpenID provider for E2E runs only, shaped like PocketID. The API is started
// with OIDC_ISSUER pointing here (http, so never in production). It plays the
// provider's part of the code flow: the discovery document lists the endpoints,
// /authorize approves at once (no passkey prompt) and redirects back with a code,
// /api/oidc/token checks PKCE and the client, /.well-known/jwks.json serves the key.
// Synthetic identity only.
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import http from "node:http";

const port = Number(process.env.E2E_OIDC_PORT ?? 4175);
const issuer = `http://127.0.0.1:${port}`;
const clientId = process.env.E2E_OIDC_CLIENT_ID ?? "e2e-client";
const clientSecret = process.env.E2E_OIDC_CLIENT_SECRET ?? "e2e-secret";
// Every sign-in is a new person (fresh `sub`, same synthetic email): tests that run in
// parallel each get their own account and never see each other's pantries or lists.
const EMAIL = "persona.e2e@example.com";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = randomBytes(8).toString("hex");
const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
const codes = new Map();

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function idToken(claims) {
  const head = b64({ alg: "RS256", typ: "JWT", kid });
  const body = b64(claims);
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${signature}`;
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });
}

const json = (res, status, value) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", issuer);
    if (url.pathname === "/health") return res.writeHead(200, { "content-type": "text/plain" }).end("ok");
    if (url.pathname === "/.well-known/openid-configuration") {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/api/oidc/token`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        response_types_supported: ["code"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256", "plain"],
      });
    }
    if (url.pathname === "/.well-known/jwks.json") return json(res, 200, { keys: [jwk] });
    if (url.pathname === "/authorize") {
      const q = url.searchParams;
      if (q.get("client_id") !== clientId || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256") {
        return res.writeHead(400, { "content-type": "text/plain" }).end("bad authorization request");
      }
      const code = randomBytes(16).toString("base64url");
      codes.set(code, { nonce: q.get("nonce"), challenge: q.get("code_challenge"), redirectUri: q.get("redirect_uri"), sub: `e2e-${randomBytes(8).toString("hex")}` });
      const back = new URL(q.get("redirect_uri"));
      back.searchParams.set("code", code);
      back.searchParams.set("state", q.get("state") ?? "");
      return res.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === "/api/oidc/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      const entry = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      const ok =
        entry &&
        form.get("grant_type") === "authorization_code" &&
        form.get("client_id") === clientId &&
        form.get("client_secret") === clientSecret &&
        form.get("redirect_uri") === entry.redirectUri &&
        createHash("sha256").update(verifier).digest("base64url") === entry.challenge;
      if (!ok) return json(res, 400, { error: "invalid_grant" });
      const now = Math.floor(Date.now() / 1000);
      return json(res, 200, {
        access_token: "unused",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: idToken({ iss: issuer, aud: clientId, sub: entry.sub, email: EMAIL, email_verified: true, nonce: entry.nonce, iat: now, exp: now + 600 }),
      });
    }
    res.writeHead(404, { "content-type": "text/plain" }).end("not found");
  })
  .listen(port, "127.0.0.1");
