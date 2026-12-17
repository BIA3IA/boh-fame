import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import type { AppEnv } from "./http/env.ts";

/**
 * Same-origin deploy (spec §24.4): the API also serves the built SPA.
 *
 * - Hashed files under /assets are immutable for a year; a missing one is a
 *   real 404, never index.html: after a deploy an open tab may ask for a lazy
 *   chunk of the previous build, and HTML served as JavaScript only produces
 *   a MIME error instead of a clean "reload" (the page reloads itself on it).
 * - index.html (and the client-route fallback) is revalidated on every visit,
 *   so a new deploy is picked up at once and never points to removed chunks.
 * - Unknown /api paths keep their JSON 404 from the API.
 */
export function withWebApp(api: Hono<AppEnv>, webDistDir: string): Hono<AppEnv> {
  const root = resolve(webDistDir);
  const indexHtml = readFileSync(join(root, "index.html"), "utf8");
  const app = new Hono<AppEnv>();
  app.route("/", api);
  app.use("/assets/*", serveStatic({ root, onFound: (_p, c) => c.header("Cache-Control", "public, max-age=31536000, immutable") }));
  app.get("/assets/*", (c) => c.text("Not found", 404, { "Cache-Control": "no-store" }));
  app.use("*", serveStatic({ root, onFound: (path, c) => (path.endsWith(".html") ? c.header("Cache-Control", "no-cache") : undefined) }));
  app.get("*", (c) => {
    if (c.req.path.startsWith("/api/")) return c.notFound();
    c.header("Cache-Control", "no-cache");
    return c.html(indexHtml);
  });
  return app;
}
