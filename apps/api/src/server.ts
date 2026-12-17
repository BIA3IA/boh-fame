import { serve } from "@hono/node-server";
import { createDb } from "@boh/db";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createJobRuntime } from "./jobs/runtime.ts";
import { scheduleDailyJobs } from "./jobs/scheduler.ts";
import { createLogger, errorFields } from "./log.ts";
import { withWebApp } from "./web.ts";

const config = loadConfig();
const { db, close } = createDb(config.DATABASE_URL);
const api = createApp({ config, db });

const app = config.WEB_DIST_DIR ? withWebApp(api, config.WEB_DIST_DIR) : api;

// One in-process worker (spec §22.1: no Redis): imports, price refreshes and the
// daily retention cleanup. The scheduler queues the daily jobs (deduplicated per day).
const log = createLogger(config.LOG_LEVEL);
const worker = config.IMPORT_WORKER_ENABLED
  ? createJobRuntime({
      db,
      config,
      log,
      onError: (err, job) => log.error("job_error", { jobId: job?.id ?? null, type: job?.type ?? null, ...errorFields(err) }),
    })
  : null;
if (config.IMPORT_TEST_UPSTREAM) {
  log.warn("import fetches go to the test upstream", { upstream: config.IMPORT_TEST_UPSTREAM });
}
worker?.start();
const schedule = () =>
  void scheduleDailyJobs(db, config, new Date(), log).catch((err) => log.error("schedule_error", errorFields(err)));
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
