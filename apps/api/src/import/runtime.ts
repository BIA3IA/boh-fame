import http from "node:http";
import type { Database } from "@boh/db";
import { aiProviderFor } from "../ai/keys.ts";
import type { AiProvider } from "../ai/provider.ts";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { type JobHandler, type JobRow, JobWorker } from "../jobs/worker.ts";
import { IMPORT_JOB_TYPE, importJobHandler } from "./pipeline.ts";
import { SourceRateLimiter } from "./rate-limit.ts";
import { RobotsCache } from "./robots.ts";
import { type Resolver, SafeFetcher, type Transport } from "./safe-fetch.ts";

/**
 * Generic, honest User-Agent: names the app and what it does, no personal data
 * and no impersonation of a browser or of a known crawler.
 */
export const IMPORT_USER_AGENT = "BohFame/0.2 (ricettario privato; importa una ricetta su richiesta del suo utente)";

export interface ImportRuntimeOptions {
  db: Database;
  config: Pick<Config, "APP_ORIGIN" | "IMPORT_MAX_BYTES" | "IMPORT_TEST_UPSTREAM" | "AI_KEYS_SECRET" | "AI_TEST_UPSTREAM">;
  /** Tests: a fake AI provider. It is only ever called with the key of the person importing. */
  aiProvider?: AiProvider;
  log?: Logger;
  now?: () => Date;
  resolver?: Resolver;
  transport?: Transport;
  leaseMs?: number;
  pollMs?: number;
  onError?: (err: unknown, job: JobRow | null) => void;
}

/**
 * Tests only: every validated request goes to a local fixture server over http,
 * same path and query. Validation, DNS checks and allowlists still run on the
 * original https address first.
 */
export function upstreamTransport(upstream: string): { resolver: Resolver; transport: Transport } {
  const base = new URL(upstream);
  return {
    // A documentation-free public address: only used to pass the address checks.
    resolver: async () => [{ address: "93.184.215.14", family: 4 }],
    transport: ({ url, headers, signal }) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { hostname: base.hostname, port: base.port, path: `${url.pathname}${url.search}`, method: "GET", headers: { ...headers, "x-original-host": url.hostname }, signal },
          (res) => {
            const flat: Record<string, string | undefined> = {};
            for (const [k, v] of Object.entries(res.headers)) flat[k] = Array.isArray(v) ? v.join(", ") : v;
            resolve({ status: res.statusCode ?? 0, headers: flat, body: res, dispose: () => res.destroy() });
          },
        );
        req.on("error", reject);
        req.end();
      }),
  };
}

/** Import job handlers with their shared fetcher and per-source limiter. */
export function importHandlers(options: ImportRuntimeOptions): Record<string, JobHandler> {
  const injected = options.config.IMPORT_TEST_UPSTREAM ? upstreamTransport(options.config.IMPORT_TEST_UPSTREAM) : null;
  const fetcher = new SafeFetcher({
    userAgent: IMPORT_USER_AGENT,
    resolver: options.resolver ?? injected?.resolver,
    transport: options.transport ?? injected?.transport,
  });
  const deps = {
    db: options.db,
    fetcher,
    limiter: new SourceRateLimiter(),
    robots: new RobotsCache(),
    appOrigin: options.config.APP_ORIGIN,
    now: options.now,
    maxBytes: options.config.IMPORT_MAX_BYTES,
    aiKeysSecret: options.config.AI_KEYS_SECRET,
    aiProvider: aiProviderFor(options),
    log: options.log,
  };
  return { [IMPORT_JOB_TYPE]: importJobHandler(deps) };
}

/** A worker that runs only import jobs (tests). The server uses createJobRuntime. */
export function createImportWorker(options: ImportRuntimeOptions): JobWorker {
  return new JobWorker({
    db: options.db,
    handlers: importHandlers(options),
    now: options.now,
    leaseMs: options.leaseMs,
    pollMs: options.pollMs,
    onError: options.onError,
  });
}
