import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

describe("configuration (spec §24.5)", () => {
  it("defaults DEMO_MODE to off", () => {
    expect(loadConfig({ DATABASE_URL: "postgres://x" }).DEMO_MODE).toBe(false);
  });
  it("requires https and uses a __Host- cookie in production", () => {
    expect(() => loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x", APP_ORIGIN: "http://a.example" })).toThrow();
    const cfg = loadConfig({ NODE_ENV: "production", DATABASE_URL: "postgres://x", APP_ORIGIN: "https://a.example" });
    expect(cfg.sessionCookieName).toBe("__Host-bohfame");
    expect(cfg.secureCookies).toBe(true);
  });
  it("treats empty variables (VAR= in a .env file) as unset", () => {
    const cfg = loadConfig({ DATABASE_URL: "postgres://x", OIDC_ISSUER: "", OIDC_CLIENT_ID: "", OIDC_CLIENT_SECRET: " ", AUTH_ALLOWED_EMAILS: "", AI_KEYS_SECRET: "" });
    expect(cfg.oidcEnabled).toBe(false);
    expect(cfg.AI_KEYS_SECRET).toBeUndefined();
  });
  it("wants a long secret for the personal AI keys, and no fake provider in production", () => {
    const base = { DATABASE_URL: "postgres://x", APP_ORIGIN: "https://a.example" };
    expect(loadConfig({ ...base, NODE_ENV: "production" }).AI_KEYS_SECRET).toBeUndefined();
    expect(() => loadConfig({ ...base, AI_KEYS_SECRET: "corto" })).toThrow(/AI_KEYS_SECRET/);
    expect(() => loadConfig({ ...base, NODE_ENV: "production", AI_TEST_UPSTREAM: "http://127.0.0.1:1" })).toThrow(/AI_TEST_UPSTREAM/);
    // The server's own key is gone: nobody uses someone else's.
    expect(loadConfig({ ...base, ANTHROPIC_API_KEY: "sk-test" })).not.toHaveProperty("ANTHROPIC_API_KEY");
  });
  it("wants a long key for the recorded steps, and another one than the prices'", () => {
    const base = { DATABASE_URL: "postgres://x" };
    expect(loadConfig(base).VOICE_TOKEN).toBeUndefined();
    expect(() => loadConfig({ ...base, VOICE_TOKEN: "corta" })).toThrow(/VOICE_TOKEN/);
    expect(() => loadConfig({ ...base, VOICE_TOKEN: "a".repeat(40), INGEST_TOKEN: "a".repeat(40) })).toThrow(/VOICE_TOKEN/);
    expect(loadConfig({ ...base, VOICE_TOKEN: "a".repeat(40), INGEST_TOKEN: "b".repeat(40) }).VOICE_TOKEN).toBe("a".repeat(40));
  });
  it("keeps Open Food Facts off unless asked, and only over https", () => {
    const base = { DATABASE_URL: "postgres://x" };
    expect(loadConfig(base)).toMatchObject({ OFF_LOOKUP_ENABLED: false, OFF_BASE_URL: "https://world.openfoodfacts.org" });
    expect(() => loadConfig({ ...base, OFF_BASE_URL: "http://world.openfoodfacts.org" })).toThrow(/OFF_BASE_URL/);
  });
  it("explains missing variables", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
  it("normalizes APP_ORIGIN to an origin, so the CSRF check and the OIDC redirect URI still match", () => {
    expect(loadConfig({ DATABASE_URL: "postgres://x", APP_ORIGIN: "https://fame.example.org/" }).APP_ORIGIN).toBe("https://fame.example.org");
    expect(loadConfig({ DATABASE_URL: "postgres://x", APP_ORIGIN: "https://Fame.Example.org:443/x" }).APP_ORIGIN).toBe("https://fame.example.org");
    expect(loadConfig({ DATABASE_URL: "postgres://x", APP_ORIGIN: "http://localhost:5173/" }).APP_ORIGIN).toBe("http://localhost:5173");
    expect(() => loadConfig({ DATABASE_URL: "postgres://x", APP_ORIGIN: "ftp://fame.example.org" })).toThrow(/APP_ORIGIN/);
  });
});


describe("production compose file (deploy)", () => {
  it("keeps the database password out of DATABASE_URL, so any generated password works", async () => {
    const { readFileSync } = await import("node:fs");
    const compose = readFileSync(new URL("../../../compose.prod.yml", import.meta.url), "utf8");
    const app = compose.slice(compose.indexOf("\n  app:"), compose.indexOf("\n  caddy:"));
    const url = /DATABASE_URL: (\S+)/.exec(app)?.[1];
    expect(url).toBeDefined();
    expect(url).not.toContain("POSTGRES_PASSWORD");
    expect(new URL(url!).password).toBe("");
    expect(app).toMatch(/PGPASSWORD: \$\{POSTGRES_PASSWORD\}/);
    // What postgres-js does with it: the password comes from PGPASSWORD, "/" included.
    const postgres = (await import("postgres")).default;
    const prev = process.env.PGPASSWORD;
    process.env.PGPASSWORD = "ab/cd+ef==";
    try {
      const sql = postgres(url!.replace("db:5432", "127.0.0.1:1"), { max: 1 });
      expect(sql.options.pass).toBe("ab/cd+ef==");
      await sql.end({ timeout: 0 });
    } finally {
      if (prev === undefined) delete process.env.PGPASSWORD;
      else process.env.PGPASSWORD = prev;
    }
  });
});

describe("Caddy (deploy)", () => {
  it("drops the OAuth code and state (and free-text searches) from the access log", async () => {
    const { readFileSync } = await import("node:fs");
    const caddyfile = readFileSync(new URL("../../../deploy/Caddyfile", import.meta.url), "utf8");
    const filter = /request>uri query \{([^}]*)\}/.exec(caddyfile)?.[1] ?? "";
    for (const key of ["code", "state", "q"]) expect(filter).toMatch(new RegExp(`delete ${key}\\b`));
  });
});
