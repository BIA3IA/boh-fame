import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createDb } from "@boh/db";
import { Hono } from "hono";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import type { AppEnv } from "./http/env.ts";
import { createJobRuntime } from "./jobs/runtime.ts";
import { scheduleDailyJobs } from "./jobs/scheduler.ts";
import { createLogger } from "./log.ts";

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

// One in-process worker (spec §22.1: no Redis): imports, price refreshes and the
// daily retention cleanup. The scheduler queues the daily jobs (deduplicated per day).
const log = createLogger(config.LOG_LEVEL);
const worker = config.IMPORT_WORKER_ENABLED
  ? createJobRuntime({
      db,
      config,
      log,
      onError: (err, job) => log.error("job_error", { jobId: job?.id ?? null, type: job?.type ?? null, error: err instanceof Error ? err.message : String(err) }),
    })
  : null;
if (config.IMPORT_TEST_UPSTREAM) {
  log.warn("import fetches go to the test upstream", { upstream: config.IMPORT_TEST_UPSTREAM });
}
worker?.start();
const schedule = () =>
  void scheduleDailyJobs(db, config, new Date(), log).catch((err) => log.error("schedule_error", { error: err instanceof Error ? err.message : String(err) }));
let scheduler: NodeJS.Timeout | null = null;
if (worker) {
  schedule();
  scheduler = setInterval(schedule, 10 * 60_000);
  scheduler.unref();
}
log.info("jobs", { worker: !!worker, retention: config.RETENTION_ENABLED, providerRefresh: config.PROVIDER_REFRESH_ENABLED });

const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "0.0.0.0" }, (info) => {
  log.info("listening", { port: info.port, demoMode: config.DEMO_MODE, trustProxy: config.TRUST_PROXY });
});

const shutdown = () => {
  if (scheduler) clearInterval(scheduler);
  void (worker?.stop() ?? Promise.resolve()).finally(() => server.close(() => void close().finally(() => process.exit(0))));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
