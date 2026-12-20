import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import type { AppEnv } from "../src/http/env.ts";
import { withWebApp } from "../src/web.ts";

/** The production static layer (server.ts) on a tiny synthetic build. */
const dist = mkdtempSync(join(tmpdir(), "bohfame-web-"));
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), "<!doctype html><title>Boh, fame.</title>");
writeFileSync(join(dist, "assets", "index-abc123.js"), "export {};");
// The barcode reader's WebAssembly (an empty module: magic number and version).
writeFileSync(join(dist, "assets", "zxing_reader-abc123.wasm"), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
writeFileSync(join(dist, "theme-init.js"), "void 0;");
afterAll(() => rmSync(dist, { recursive: true, force: true }));

const api = new Hono<AppEnv>();
api.get("/api/v1/meta", (c) => c.json({ ok: true }));
const app = withWebApp(api, dist);

describe("static web app (spec §24.4)", () => {
  it("serves hashed assets as immutable and a missing one as a real 404, never as index.html", async () => {
    const hit = await app.request("/assets/index-abc123.js");
    expect(hit.status).toBe(200);
    expect(hit.headers.get("cache-control")).toContain("immutable");
    const stale = await app.request("/assets/CookPage-old999.js");
    expect(stale.status).toBe(404);
    expect(stale.headers.get("content-type") ?? "").not.toContain("text/html");
  });

  it("serves the barcode reader's WebAssembly as application/wasm, immutable", async () => {
    const res = await app.request("/assets/zxing_reader-abc123.wasm");
    expect(res.status).toBe(200);
    // WebAssembly.instantiateStreaming refuses any other type.
    expect(res.headers.get("content-type")).toBe("application/wasm");
    expect(res.headers.get("cache-control")).toContain("immutable");
  });

  it("revalidates index.html and client routes on every visit", async () => {
    for (const path of ["/", "/index.html", "/ricette/123/carbonara", "/liste"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-cache");
    }
  });

  it("keeps the API in front and unknown API paths out of the SPA fallback", async () => {
    expect((await (await app.request("/api/v1/meta")).json()) as unknown).toEqual({ ok: true });
    expect((await app.request("/api/v1/nope")).status).toBe(404);
    expect((await app.request("/theme-init.js")).status).toBe(200);
  });
});
