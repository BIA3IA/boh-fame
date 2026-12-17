import { schema as s, type Database } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import type { Logger } from "../log.ts";

/**
 * Persistent job runner (spec §22.1–22.3). One in-process worker, no Redis.
 *
 * - Claim in a short transaction with `FOR UPDATE SKIP LOCKED` and a lease.
 * - The handler runs outside any transaction (network calls included).
 * - A job whose lease expired is claimed again: execution is "at least once",
 *   so handlers must be idempotent (AC-50).
 * - The attempt number is a fencing token: a worker that lost its lease cannot
 *   overwrite the outcome written by the worker that took the job over.
 */

export type JobRow = typeof s.jobs.$inferSelect;

export type JobOutcome =
  /** Finished (successfully or with a classified, already recorded failure). */
  | { kind: "done" }
  /** Temporary problem: try again later; counts as an attempt. */
  | { kind: "retry"; error: string; delayMs?: number }
  /** Not now (rate limit): reschedule without spending an attempt. */
  | { kind: "defer"; until: Date }
  /** Permanent problem: no more attempts. */
  | { kind: "fail"; error: string };

export interface JobHandler {
  run(job: JobRow, attempt: number): Promise<JobOutcome>;
  /** Called once when the last attempt fails, to record the failure on the domain side. */
  onExhausted?(job: JobRow, error: string): Promise<void>;
}

export interface WorkerOptions {
  db: Database;
  handlers: Record<string, JobHandler>;
  now?: () => Date;
  leaseMs?: number;
  pollMs?: number;
  random?: () => number;
  onError?: (err: unknown, job: JobRow | null) => void;
  /** Structured job log (spec §24.3): type, id, attempt, outcome, duration. Never the payload. */
  log?: Logger;
}

export class JobWorker {
  private readonly db: Database;
  private readonly handlers: Record<string, JobHandler>;
  private readonly now: () => Date;
  private readonly leaseMs: number;
  private readonly pollMs: number;
  private readonly random: () => number;
  private readonly onError: (err: unknown, job: JobRow | null) => void;
  private readonly log: Logger | null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;

  constructor(options: WorkerOptions) {
    this.db = options.db;
    this.handlers = options.handlers;
    this.now = options.now ?? (() => new Date());
    this.leaseMs = options.leaseMs ?? 60_000;
    this.pollMs = options.pollMs ?? 1_000;
    this.random = options.random ?? Math.random;
    this.onError = options.onError ?? (() => {});
    this.log = options.log ?? null;
  }

  /** Takes one due job (or one whose lease expired) and leases it. */
  async claim(): Promise<JobRow | null> {
    // Raw SQL parameters travel as ISO strings (postgres-js does not serialize Date here).
    const now = this.now().toISOString();
    const leaseUntil = new Date(this.now().getTime() + this.leaseMs).toISOString();
    const types = Object.keys(this.handlers);
    if (types.length === 0) return null;
    const rows = await this.db.execute<Record<string, unknown>>(sql`
      update ${s.jobs} set status = 'running', attempts = attempts + 1, lease_until = ${leaseUntil}::timestamptz, updated_at = ${now}::timestamptz
      where id = (
        select id from ${s.jobs}
        where type in ${types}
          and ((status = 'queued' and run_at <= ${now}::timestamptz) or (status = 'running' and lease_until < ${now}::timestamptz))
        order by run_at, created_at
        limit 1
        for update skip locked)
      returning id`);
    const id = rows[0]?.id as string | undefined;
    if (!id) return null;
    const [job] = await this.db.select().from(s.jobs).where(eq(s.jobs.id, id));
    return job ?? null;
  }

  /** Processes at most one job. Returns false when nothing was due. */
  async runOnce(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    await this.execute(job);
    return true;
  }

  /** Runs due jobs until none is left (tests and maintenance). */
  async drain(max = 200): Promise<number> {
    let n = 0;
    while (n < max && (await this.runOnce())) n++;
    return n;
  }

  async execute(job: JobRow): Promise<void> {
    const handler = this.handlers[job.type];
    const attempt = job.attempts;
    if (!handler) {
      await this.finish(job, attempt, { status: "failed", lastError: "no_handler" });
      return;
    }
    if (attempt > job.maxAttempts) {
      // Lease expired on the last attempt (crash): give up cleanly.
      if (await this.finish(job, attempt, { status: "failed", lastError: job.lastError ?? "lease_expired" })) {
        await handler.onExhausted?.(job, job.lastError ?? "lease_expired");
      }
      return;
    }
    let outcome: JobOutcome;
    const started = performance.now();
    try {
      outcome = await handler.run(job, attempt);
    } catch (err) {
      this.onError(err, job);
      outcome = { kind: "retry", error: "internal" };
    }
    if (this.log) {
      const fields = {
        jobId: job.id,
        type: job.type,
        attempt,
        maxAttempts: job.maxAttempts,
        outcome: outcome.kind,
        ms: Math.round(performance.now() - started),
        ...(outcome.kind === "retry" || outcome.kind === "fail" ? { error: outcome.error } : {}),
      };
      if (outcome.kind === "fail" || (outcome.kind === "retry" && attempt >= job.maxAttempts)) this.log.warn("job", fields);
      else this.log.info("job", fields);
    }
    const now = this.now();
    switch (outcome.kind) {
      case "done":
        await this.finish(job, attempt, { status: "succeeded", lastError: null });
        return;
      case "fail":
        await this.finish(job, attempt, { status: "failed", lastError: outcome.error });
        return;
      case "defer":
        await this.finish(job, attempt, { status: "queued", runAt: outcome.until, attempts: attempt - 1 });
        return;
      case "retry": {
        if (attempt >= job.maxAttempts) {
          if (await this.finish(job, attempt, { status: "failed", lastError: outcome.error })) {
            await handler.onExhausted?.(job, outcome.error);
          }
          return;
        }
        const backoff = outcome.delayMs ?? 5_000 * 2 ** (attempt - 1) * (0.5 + this.random());
        await this.finish(job, attempt, { status: "queued", lastError: outcome.error, runAt: new Date(now.getTime() + Math.min(backoff, 15 * 60_000)) });
        return;
      }
    }
  }

  /** Writes the outcome only if this worker still owns the job (fencing on attempts). */
  private async finish(
    job: JobRow,
    attempt: number,
    set: { status: JobRow["status"]; lastError?: string | null; runAt?: Date; attempts?: number },
  ): Promise<boolean> {
    const rows = await this.db
      .update(s.jobs)
      .set({ ...set, leaseUntil: null, updatedAt: this.now() })
      .where(and(eq(s.jobs.id, job.id), eq(s.jobs.status, "running"), eq(s.jobs.attempts, attempt)))
      .returning({ id: s.jobs.id });
    return rows.length > 0;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      try {
        while (!this.stopped && (await this.runOnce())) {
          /* keep going while jobs are due */
        }
      } catch (err) {
        this.onError(err, null);
      }
      if (!this.stopped) this.timer = setTimeout(() => void (this.running = tick()), this.pollMs);
    };
    this.running = tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }
}
