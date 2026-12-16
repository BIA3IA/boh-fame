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
    const cfg = loadConfig({ DATABASE_URL: "postgres://x", GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: " ", AUTH_ALLOWED_EMAILS: "", ANTHROPIC_API_KEY: "" });
    expect(cfg.googleAuthEnabled).toBe(false);
    expect(cfg.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it("explains missing variables", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
