import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_IDS } from "@boh/db";
import { sql } from "drizzle-orm";
import { errorFields } from "../src/log.ts";
import { Client, createTestContext } from "./harness.ts";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

describe("isolation between principals (AC-49)", () => {
  it("B cannot read, modify or delete A's pantry even knowing its UUID", async () => {
    const a = new Client(ctx.app);
    const b = new Client(ctx.app);
    await ctx.account(a);
    await ctx.account(b);
    const created = await a.req("POST", "/pantries", { name: "Casa di A" });
    expect(created.status).toBe(201);
    const id = created.json.id as string;

    const read = await b.req("GET", `/pantries/${id}`);
    expect(read.status).toBe(404);
    expect(JSON.stringify(read.json)).not.toContain("Casa di A");
    expect((await b.req("PATCH", `/pantries/${id}`, { name: "preso", expectedVersion: 0 })).status).toBe(404);
    expect((await b.req("DELETE", `/pantries/${id}`)).status).toBe(404);
    expect((await b.req("GET", "/pantries")).json.items).toEqual([]);

    const stillThere = await a.req("GET", `/pantries/${id}`);
    expect(stillThere.json).toMatchObject({ name: "Casa di A", version: 0 });
  });

  it("seeded principals' pantries stay invisible to a new guest", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    expect((await c.req("GET", `/pantries/${DEMO_IDS.pantryA}`)).status).toBe(404);
  });

  it("answers malformed ids like missing ones", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    expect((await c.req("GET", "/pantries/not-a-uuid")).status).toBe(404);
  });
});

describe("CSRF and input validation (AC-49)", () => {
  it("refuses mutations from another origin or with no origin", async () => {
    const c = new Client(ctx.app);
    await c.guest();
    const evil = await c.req("POST", "/pantries", { name: "x" }, { origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    const res = await ctx.app.request("/api/v1/pantries", {
      method: "POST",
      headers: { cookie: c.cookie!, "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    });
    expect(res.status).toBe(403);
  });

  it("accepts same-origin requests signalled by Sec-Fetch-Site", async () => {
    const res = await ctx.app.request("/api/v1/sessions/guest", { method: "POST", headers: { "sec-fetch-site": "same-origin" } });
    expect(res.status).toBe(201);
  });

  it("rejects unreadable and invalid bodies with distinct codes", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    const bad = await ctx.app.request("/api/v1/pantries", {
      method: "POST",
      headers: { cookie: c.cookie!, origin: "http://localhost:5173", "content-type": "application/json" },
      body: "{nope",
    });
    expect(bad.status).toBe(400);
    const invalid = await c.req("POST", "/pantries", { name: "" });
    expect(invalid.status).toBe(422);
    expect(invalid.json.error.fieldErrors.name).toBeTruthy();
    const tooLong = await c.req("POST", "/pantries", { name: "x".repeat(81) });
    expect(tooLong.status).toBe(422);
  });

  it("answers malformed query parameters with 422, never 500", async () => {
    const c = new Client(ctx.app);
    const cursor = Buffer.from(JSON.stringify(["a", "not-a-uuid"])).toString("base64url");
    const badCursor = await c.req("GET", `/recipes?cursor=${cursor}`);
    expect(badCursor.status).toBe(422);
    expect(badCursor.json.error.code).toBe("VALIDATION_FAILED");
    const longQuery = await c.req("GET", `/sales-contexts?q=${"a".repeat(81)}`);
    expect(longQuery.status).toBe(422);
    expect(longQuery.json.error.code).toBe("VALIDATION_FAILED");
  });

  it("never logs the SQL parameters of a failed query (private data)", async () => {
    let caught: unknown;
    try {
      await ctx.db.execute(sql`select ${"persona.privata@example.com"}::uuid`);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("persona.privata@example.com"); // what used to be logged
    const fields = errorFields(caught);
    expect(JSON.stringify(fields)).not.toContain("persona.privata");
    expect(fields).toMatchObject({ dbCode: "22P02" });
    expect(errorFields(new Error("Failed query: insert into x\nparams: segreto"))).toEqual({ error: "Error" });
    expect(errorFields(new Error("boom\nparams: segreto")).message).toBe("boom");
  });

  it("replays an idempotent creation instead of duplicating it", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    const h = { "idempotency-key": "k-1" };
    const one = await c.req("POST", "/pantries", { name: "Casa" }, h);
    const two = await c.req("POST", "/pantries", { name: "Casa" }, h);
    expect(two.json.id).toBe(one.json.id);
    expect((await c.req("GET", "/pantries")).json.items).toHaveLength(1);
    const clash = await c.req("POST", "/pantries", { name: "Altro" }, h);
    expect(clash.status).toBe(422);
  });

  it("sets security headers", async () => {
    const res = await ctx.app.request("/api/v1/meta");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    // The barcode reader: WebAssembly may compile, JavaScript eval stays off; camera only here.
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/'unsafe-eval'|'unsafe-inline'/);
    expect(csp).toContain("connect-src 'self'");
    // The recorded steps play from memory (voce-cucina.md): nothing from other sites.
    expect(csp).toContain("media-src 'self' blob:");
    expect(res.headers.get("permissions-policy")).toBe("camera=(self)");
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const res = await new Client(ctx.app).req("GET", "/nope");
    expect(res.status).toBe(404);
    expect(res.json.error.code).toBe("NOT_FOUND");
  });
});
