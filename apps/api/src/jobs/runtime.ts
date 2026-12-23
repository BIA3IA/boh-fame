import type { Database } from "@boh/db";
import { VOTE_CLOSE_JOB, voteCloseHandler } from "../calendar/deadline.ts";
import type { Config } from "../config.ts";
import { importHandlers, type ImportRuntimeOptions } from "../import/runtime.ts";
import { SourceRateLimiter } from "../import/rate-limit.ts";
import { SafeFetcher } from "../import/safe-fetch.ts";
import type { Logger } from "../log.ts";
import { ESSELUNGA_USER_AGENT } from "../providers/esselunga.ts";
import { OPEN_PRICES_USER_AGENT } from "../providers/open-prices.ts";
import { createRefreshHandlers, type RefreshDeps } from "../providers/refresh.ts";
import { getPriceProvider } from "../providers/registry.ts";
import { RELINK_JOB, relinkHandler } from "./relink.ts";
import { RETENTION_JOB, retentionHandler } from "./retention.ts";
import { JobWorker } from "./worker.ts";

export interface JobRuntimeOptions extends Omit<ImportRuntimeOptions, "config"> {
  config: Config;
  log?: Logger;
  /** Tests: a provider factory that never touches the network. */
  providerFor?: RefreshDeps["providerFor"];
}

/** The pause between two requests of the same call: one every 60/rateLimitPerMinute seconds. */
export const requestIntervalMs = (policy: { rateLimitPerMinute: number }) => Math.ceil(60_000 / policy.rateLimitPerMinute);

/**
 * The single in-process worker of the server (spec §22.1): imports, price
 * refreshes, the daily retention cleanup, the re-reading of recipe lines and the deadlines of the
 * meals to be decided share one queue and one poll loop.
 */
export function createJobRuntime(options: JobRuntimeOptions): JobWorker {
  const { db, config, log } = options;
  // Each provider is told who we are with its own honest User-Agent (docs/sources.md).
  const fetchers = {
    "open-prices": new SafeFetcher({ userAgent: OPEN_PRICES_USER_AGENT }),
    esselunga: new SafeFetcher({ userAgent: ESSELUNGA_USER_AGENT }),
  };
  const providerFor: RefreshDeps["providerFor"] =
    options.providerFor ??
    ((key, policy) =>
      getPriceProvider(key, config, {
        fetcher: key === "esselunga" ? fetchers.esselunga : fetchers["open-prices"],
        limits: {
          timeoutMs: policy.timeoutMs,
          maxResponseBytes: policy.maxResponseBytes,
          minIntervalMs: requestIntervalMs(policy),
        },
        now: options.now,
      }));
  return new JobWorker({
    db,
    handlers: {
      ...importHandlers(options),
      ...createRefreshHandlers({ db, config, providerFor, limiter: new SourceRateLimiter(), now: options.now, log }),
      [RETENTION_JOB]: retentionHandler({ db: db as Database, config, now: options.now, log }),
      [VOTE_CLOSE_JOB]: voteCloseHandler({ db: db as Database, now: options.now }),
      [RELINK_JOB]: relinkHandler({ db: db as Database, config, now: options.now, log }),
    },
    now: options.now,
    leaseMs: options.leaseMs,
    pollMs: options.pollMs,
    onError: options.onError,
    log,
  });
}
