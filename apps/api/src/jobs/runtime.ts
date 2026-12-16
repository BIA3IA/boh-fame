import type { Database } from "@boh/db";
import type { Config } from "../config.ts";
import { importHandlers, type ImportRuntimeOptions } from "../import/runtime.ts";
import { SourceRateLimiter } from "../import/rate-limit.ts";
import { SafeFetcher } from "../import/safe-fetch.ts";
import type { Logger } from "../log.ts";
import { OPEN_PRICES_USER_AGENT } from "../providers/open-prices.ts";
import { createRefreshHandlers, type RefreshDeps } from "../providers/refresh.ts";
import { getPriceProvider } from "../providers/registry.ts";
import { RETENTION_JOB, retentionHandler } from "./retention.ts";
import { JobWorker } from "./worker.ts";

export interface JobRuntimeOptions extends Omit<ImportRuntimeOptions, "config"> {
  config: Config;
  log?: Logger;
  /** Tests: a provider factory that never touches the network. */
  providerFor?: RefreshDeps["providerFor"];
}

/**
 * The single in-process worker of the server (spec §22.1): imports, price
 * refreshes and the daily retention cleanup share one queue and one poll loop.
 */
export function createJobRuntime(options: JobRuntimeOptions): JobWorker {
  const { db, config, log } = options;
  const providerFetcher = new SafeFetcher({ userAgent: OPEN_PRICES_USER_AGENT });
  const providerFor: RefreshDeps["providerFor"] =
    options.providerFor ??
    ((key, policy) =>
      getPriceProvider(key, config, {
        fetcher: providerFetcher,
        limits: { timeoutMs: policy.timeoutMs, maxResponseBytes: policy.maxResponseBytes },
        now: options.now,
      }));
  return new JobWorker({
    db,
    handlers: {
      ...importHandlers(options),
      ...createRefreshHandlers({ db, config, providerFor, limiter: new SourceRateLimiter(), now: options.now, log }),
      [RETENTION_JOB]: retentionHandler({ db: db as Database, config, now: options.now, log }),
    },
    now: options.now,
    leaseMs: options.leaseMs,
    pollMs: options.pollMs,
    onError: options.onError,
    log,
  });
}
