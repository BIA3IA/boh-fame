import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS, RateLimiter } from "../src/security/rate-limit.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Abuse limits (spec §23.6) and health endpoints (spec §24.3–24.4).
 * The limiter is per app, so each context starts from empty windows.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let clock = new Date();
beforeAll(async () => {
  ctx = await createTestContext({ now: () => clock });
});
afterAll(async () => {
  await ctx.dispose();
});

function expectLimited(res: { status: number; headers: Headers; json: { error: { code: string; message: string; retryable: boolean; requestId: string } } }) {
  expect(res.status).toBe(429);
  expect(res.json.error).toMatchObject({ code: "RATE_LIMITED", retryable: true, fieldErrors: {} });
  expect(res.json.error.message).toMatch(/^Troppe richieste in poco tempo\. Riprova tra \d+ (secondi|minuti)\.$/);
  expect(res.json.error.requestId).toBe(res.headers.get("x-request-id"));
  const retryAfter = Number(res.headers.get("retry-after"));
  expect(retryAfter).toBeGreaterThan(0);
  return retryAfter;
}

describe("abuse limits (spec §23.6)", () => {
  it("limits writes per principal, not per address", async () => {
    const a = new Client(ctx.app, "203.0.113.7");
    const b = new Client(ctx.app, "203.0.113.7"); // same flat, same address
    await a.guest();
    await b.guest();
    // Any write counts, valid or not (here: a 422 for the missing expectedVersion).
    // (The guest creation itself counted under the address: there was no session yet.)
    for (let i = 0; i < LIMITS.mutations.limit; i++) {
      expect((await a.req("PATCH", "/me/preferences", { theme: "dark" })).status).toBe(422);
    }
    const retry = expectLimited(await a.req("PATCH", "/me/preferences", { theme: "dark" }));
    expect(retry).toBeLessThanOrEqual(60);
    // Reads are not writes, and the flatmate is not affected.
    expect((await a.req("GET", "/me")).status).toBe(200);
    expect((await b.req("PATCH", "/me/preferences", { theme: "light" })).status).toBe(422);
    // A new window frees the slot.
    clock = new Date(clock.getTime() + 61_000);
    expect((await a.req("PATCH", "/me/preferences", { theme: "dark" })).status).toBe(422);
  });

  it("limits new guests per address", async () => {
    for (let i = 0; i < LIMITS.guestSessions.limit; i++) {
      expect((await new Client(ctx.app, "198.51.100.20").guest()).status).toBe(201);
    }
    expectLimited(await new Client(ctx.app, "198.51.100.20").guest());
    expect((await new Client(ctx.app, "198.51.100.21").guest()).status).toBe(201);
  });

  it("limits the Google sign-in endpoints", async () => {
    const c = new Client(ctx.app, "198.51.100.30");
    for (let i = 0; i < LIMITS.auth.limit / 2; i++) {
      expect((await c.req("GET", "/auth/google/start")).status).toBe(303);
      expect((await c.req("GET", "/auth/google/callback?state=x&code=y")).status).toBe(303);
    }
    expectLimited(await c.req("GET", "/auth/google/start"));
    expectLimited(await c.req("GET", "/auth/google/callback?state=x&code=y"));
  });

  it("counts every submitted link against the hourly import budget; replays are free", async () => {
    const c = new Client(ctx.app);
    await c.guest();
    const urls = (batch: number) => Array.from({ length: 20 }, (_, i) => `https://www.giallozafferano.it/ricette/Prova-${batch}-${i}.html`);
    for (let batch = 0; batch < LIMITS.importUrls.limit / 20; batch++) {
      const res = await c.req("POST", "/recipe-imports", { urls: urls(batch) }, { "idempotency-key": `batch-${batch}` });
      expect(res.status).toBe(202);
    }
    const retry = expectLimited(await c.req("POST", "/recipe-imports", { urls: ["https://www.giallozafferano.it/ricette/Ancora.html"] }));
    expect(retry).toBeGreaterThan(60);
    // The same request again (network retry) is answered from the idempotency record.
    expect((await c.req("POST", "/recipe-imports", { urls: urls(0) }, { "idempotency-key": "batch-0" })).status).toBe(202);
  });

  it("limits quotes per principal", async () => {
    const c = new Client(ctx.app);
    await c.guest();
    // Invalid bodies still count: the limit protects the endpoint, not only the engine.
    for (let i = 0; i < LIMITS.quotes.limit; i++) expect((await c.req("POST", "/quotes", {})).status).toBe(422);
    expectLimited(await c.req("POST", "/quotes", {}));
  });

  it("honours X-Forwarded-For only behind a trusted proxy", async () => {
    const direct = await createTestContext({ env: { TRUST_PROXY: "false" } });
    try {
      // Without TRUST_PROXY the header is ignored: both "addresses" are one client.
      for (let i = 0; i < LIMITS.guestSessions.limit; i++) {
        expect((await new Client(direct.app, `192.0.2.${i + 1}`).guest()).status).toBe(201);
      }
      expectLimited(await new Client(direct.app, "192.0.2.200").guest());
    } finally {
      await direct.dispose();
    }
    // Behind the proxy, the last hop is the one the proxy saw: a forged first entry does not help.
    const c = new Client(ctx.app, "203.0.113.50");
    for (let i = 0; i < LIMITS.auth.limit; i++) {
      expect((await c.req("GET", "/auth/google/start", undefined, { "x-forwarded-for": `1.1.1.${i}, 203.0.113.50` })).status).toBe(303);
    }
    expectLimited(await c.req("GET", "/auth/google/start", undefined, { "x-forwarded-for": "9.9.9.9, 203.0.113.50" }));
  });

  it("can be switched off for local experiments", async () => {
    const off = await createTestContext({ env: { RATE_LIMIT_ENABLED: "false" } });
    try {
      const c = new Client(off.app);
      for (let i = 0; i < LIMITS.auth.limit + 5; i++) expect((await c.req("GET", "/auth/google/start")).status).toBe(303);
    } finally {
      await off.dispose();
    }
  });

  it("keeps memory bounded", () => {
    const limiter = new RateLimiter(100);
    for (let i = 0; i < 1_000; i++) limiter.hit(LIMITS.quotes, `k${i}`, i);
    expect((limiter as unknown as { windows: Map<string, unknown> }).windows.size).toBeLessThanOrEqual(100);
  });
});

describe("health (spec §24.4)", () => {
  it("separates liveness from database readiness", async () => {
    const c = await createTestContext();
    expect(await (await c.app.request("/health")).json()).toEqual({ status: "ok" });
    const ready = await c.app.request("/health/ready");
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: "ready", checks: { database: "ok" } });
    expect((await c.app.request("/ready")).status).toBe(200);
    await c.dispose();
    // Database gone: not ready, but the process is still alive.
    const down = await c.app.request("/health/ready");
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ status: "not_ready", checks: { database: "unavailable" } });
    expect((await c.app.request("/health")).status).toBe(200);
  });
});
