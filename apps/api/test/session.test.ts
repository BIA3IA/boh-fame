import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

describe("guest sessions (spec §23.1)", () => {
  it("creates a guest once, then reuses it", async () => {
    const c = new Client(ctx.app);
    const first = await c.guest();
    expect(first.status).toBe(201);
    const setCookie = first.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    const second = await c.guest();
    expect(second.status).toBe(200);
    expect(second.json.principalId).toBe(first.json.principalId);
  });

  it("never returns the token in JSON and stores only its hash", async () => {
    const c = new Client(ctx.app);
    const res = await c.guest();
    const token = c.cookie!.split("=")[1]!;
    expect(token.length).toBeGreaterThanOrEqual(43); // 32 random bytes, base64url
    expect(JSON.stringify(res.json)).not.toContain(token);
    const rows = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from sessions where token_hash = ${token}`);
    expect(rows[0]!.n).toBe(0);
  });

  it("requires a session for private reads", async () => {
    const res = await new Client(ctx.app).req("GET", "/me");
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("SESSION_REQUIRED");
    expect(res.json.error.requestId).toBeTruthy();
  });

  it("updates preferences with optimistic versioning", async () => {
    const c = new Client(ctx.app);
    await c.guest();
    const ok = await c.req("PATCH", "/me/preferences", { theme: "light", expectedVersion: 0 });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ theme: "light", version: 1 });
    const stale = await c.req("PATCH", "/me/preferences", { theme: "dark", expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1, retryable: true });
  });

  it("exports and deletes personal data, then forgets the session", async () => {
    // Export and deletion stay open to any principal with data, also a guest whose
    // pantry predates accounts being required.
    const { c } = await ctx.legacyGuest((c) => c.req("POST", "/pantries", { name: "Casa" }));
    const exp = await c.req("GET", "/me/export");
    expect(exp.status).toBe(200);
    expect(exp.json.pantries).toHaveLength(1);

    const refused = await c.req("DELETE", "/me/data", {});
    expect(refused.status).toBe(422);
    const del = await c.req("DELETE", "/me/data", { confirm: true });
    expect(del.status).toBe(204);
    expect((await c.req("GET", "/me")).status).toBe(401);
  });
});
