import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createDb } from "@boh/db";
import { Hono } from "hono";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { AppEnv } from "./http/env.ts";
import { createImportWorker } from "./import/runtime.ts";

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);
const api = createApp({ config, db });

let app: Hono<AppEnv> = api;
if (config.WEB_DIST_DIR) {
  // Same-origin deploy (spec §24.4): the API serves the built SPA and falls back to
  // index.html for client routes. Unknown /api paths still get JSON 404s.
  const root = resolve(config.WEB_DIST_DIR);
  const indexHtml = readFileSync(join(root, "index.html"), "utf8");
  app = new Hono<AppEnv>();
  app.route("/", api);
  app.use("/assets/*", serveStatic({ root, onFound: (_p, c) => c.header("Cache-Control", "public, max-age=31536000, immutable") }));
  app.use("*", serveStatic({ root }));
  app.get("*", (c) => (c.req.path.startsWith("/api/") ? c.notFound() : c.html(indexHtml)));
}

// Import jobs run in this process (spec §22.1: one worker, no Redis).
const worker = config.IMPORT_WORKER_ENABLED
  ? createImportWorker({
      db,
      config,
      onError: (err) => console.error(JSON.stringify({ level: "error", msg: "job_error", error: err instanceof Error ? err.message : String(err) })),
    })
  : null;
if (config.IMPORT_TEST_UPSTREAM) {
  console.warn(JSON.stringify({ level: "warn", msg: "import fetches go to the test upstream", upstream: config.IMPORT_TEST_UPSTREAM }));
}
worker?.start();

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "0.0.0.0" }, (info) => {
  console.log(JSON.stringify({ level: "info", msg: "listening", port: info.port, demoMode: config.DEMO_MODE }));
});

const shutdown = () => {
  void (worker?.stop() ?? Promise.resolve()).finally(() => server.close(() => void close().finally(() => process.exit(0))));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
