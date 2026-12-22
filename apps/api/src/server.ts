import { serve } from "@hono/node-server";
import { createDb } from "@boh/db";
import { createApp, defaultTranscriber } from "./app.ts";
import { TRANSCRIBE_JOB_TYPE, TRANSCRIBE_LEASE_MS, transcribeJobHandler } from "./import/transcript.ts";
import { sweepVoteDeadlines } from "./calendar/deadline.ts";
import { JobWorker } from "./jobs/worker.ts";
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
// Transcriptions (TRANSCRIBE_ENABLED) take minutes: a second worker that only takes
// them, one at a time, with a lease longer than their 10-minute limit, so imports,
// prices and retention never wait behind a video (docs/algoritmi/import.md §7.4).
const transcriber = defaultTranscriber(config);
const stopping = new AbortController();
const transcribeWorker =
  worker && transcriber
    ? new JobWorker({
        db,
        handlers: { [TRANSCRIBE_JOB_TYPE]: transcribeJobHandler({ db, client: transcriber, log, signal: stopping.signal }) },
        leaseMs: TRANSCRIBE_LEASE_MS,
        pollMs: 2_000,
        onError: (err, job) => log.error("job_error", { jobId: job?.id ?? null, type: job?.type ?? null, ...errorFields(err) }),
        log,
      })
    : null;
transcribeWorker?.start();
const schedule = () => {
  const failed = (err: unknown) => log.error("schedule_error", errorFields(err));
  void scheduleDailyJobs(db, config, new Date(), log).catch(failed);
  // The deadlines of the meals to be decided left behind by a restart (calendario-proposte.md A.4).
  void sweepVoteDeadlines(db, new Date()).catch(failed);
};
let scheduler: NodeJS.Timeout | null = null;
if (worker) {
  schedule();
  scheduler = setInterval(schedule, 10 * 60_000);
  scheduler.unref();
}
log.info("jobs", { worker: !!worker, retention: config.RETENTION_ENABLED, providerRefresh: config.PROVIDER_REFRESH_ENABLED, transcribe: !!transcribeWorker });

// A video upload arrives at the phone's pace (up to 100 MB): with the feature on, a
// request may take up to 15 minutes instead of Node's default 5.
const serverOptions = config.TRANSCRIBE_ENABLED ? { requestTimeout: 15 * 60_000 } : {};
const server = serve({ fetch: app.fetch, port: config.PORT, hostname: "0.0.0.0", serverOptions }, (info) => {
  log.info("listening", { port: info.port, demoMode: config.DEMO_MODE, trustProxy: config.TRUST_PROXY });
});

const shutdown = () => {
  if (scheduler) clearInterval(scheduler);
  // A transcription in progress goes back to the queue now, not after its 15-minute lease.
  stopping.abort();
  void Promise.all([worker?.stop(), transcribeWorker?.stop()]).finally(() => server.close(() => void close().finally(() => process.exit(0))));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
