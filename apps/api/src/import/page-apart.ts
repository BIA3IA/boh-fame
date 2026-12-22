import { Worker } from "node:worker_threads";
import type { PageRead } from "./page-read.ts";
import type { PageInput } from "./page-worker.ts";

/**
 * Reads a page of a site nobody checked in a thread of its own, with a time and a memory limit. The
 * API is one process: a page written to be slow or huge once parsed would stop it for everyone.
 */

/** The source in development and tests, the bundle in production (build.mjs, `page-worker`). */
const WORKER = new URL(import.meta.url.endsWith(".ts") ? "./page-worker.ts" : "./page-worker.js", import.meta.url);
const MAX_MS = 10_000;
const MAX_HEAP_MB = 256;

export function readPageApart(page: PageInput, maxMs = MAX_MS, onError?: (err: Error) => void): Promise<PageRead> {
  return new Promise((resolve) => {
    // No environment: the thread that reads a stranger's page has no use for our keys.
    const worker = new Worker(WORKER, { workerData: page, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB } });
    const end = (read: PageRead) => {
      clearTimeout(timer);
      resolve(read);
      void worker.terminate();
    };
    const timer = setTimeout(() => end({ kind: "too_heavy" }), maxMs);
    worker.once("message", (read: PageRead) => end(read));
    worker.once("error", (err: NodeJS.ErrnoException) => {
      // Also a thread that cannot start, for every page alike: without a trace it would look like the pages' fault.
      onError?.(err);
      end({ kind: err.code === "ERR_WORKER_OUT_OF_MEMORY" ? "too_heavy" : "unreadable" });
    });
    worker.once("exit", () => end({ kind: "unreadable" }));
  });
}
