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
  it("explains missing variables", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });
});
