import { schema as s } from "@boh/db";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RETENTION, RETENTION_JOB, runRetention } from "../src/jobs/retention.ts";
import { createJobRuntime } from "../src/jobs/runtime.ts";
import { scheduleDailyJobs } from "../src/jobs/scheduler.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Retention cleanup (spec §23.7) against a real database: what is past its
 * window goes, everything else stays, and a second run deletes nothing.
 * Rows are aged by rewriting their timestamps, never by waiting.
 */

const DAY = 24 * 60 * 60 * 1000;
let ctx: Awaited<ReturnType<typeof createTestContext>>;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

const ago = (days: number) => new Date(Date.now() - days * DAY);

/** A guest with a session, a pantry and a quote, through the API. */
async function guestWithData() {
  const c = new Client(ctx.app);
  const me = (await c.guest()).json as { principalId: string };
  await c.req("POST", "/pantries", { name: "Casa" });
  return { c, principalId: me.principalId };
}

/** Moves a principal's last activity (and expiry) into the past, as if idle for `days`. */
async function idle(principalId: string, days: number, idleWindowDays: number) {
  await ctx.db
    .update(s.principals)
    .set({ lastActiveAt: ago(days), expiresAt: new Date(ago(days).getTime() + idleWindowDays * DAY) })
    .where(eq(s.principals.id, principalId));
}

const exists = async (principalId: string) => (await ctx.db.select({ id: s.principals.id }).from(s.principals).where(eq(s.principals.id, principalId))).length === 1;

describe("retention cleanup (spec §23.7)", () => {
  it("deletes idle guests and accounts with everything they own, keeps the rest", async () => {
    const { SESSION_IDLE_DAYS: guestDays, ACCOUNT_IDLE_DAYS: accountDays } = ctx.config;
    const staleGuest = await guestWithData();
    const freshGuest = await guestWithData();
    const almostGuest = await guestWithData();
    await idle(staleGuest.principalId, guestDays + 1, guestDays);
    await idle(almostGuest.principalId, guestDays - 1, guestDays);

    const staleAccount = await guestWithData();
    const youngAccount = await guestWithData();
    await ctx.db.update(s.principals).set({ kind: "account" }).where(inArray(s.principals.id, [staleAccount.principalId, youngAccount.principalId]));
    await idle(staleAccount.principalId, accountDays + 1, accountDays);
    // Idle longer than a guest may be, but an account keeps its data for ACCOUNT_IDLE_DAYS.
    await idle(youngAccount.principalId, guestDays + 30, accountDays);

    const counts = await runRetention(ctx.db, ctx.config, new Date());
    expect(counts.guests).toBeGreaterThanOrEqual(1);
    expect(counts.accounts).toBeGreaterThanOrEqual(1);
    expect(await exists(staleGuest.principalId)).toBe(false);
    expect(await exists(staleAccount.principalId)).toBe(false);
    expect(await exists(freshGuest.principalId)).toBe(true);
    expect(await exists(almostGuest.principalId)).toBe(true);
    expect(await exists(youngAccount.principalId)).toBe(true);
    // Cascade: the stale guest's pantry and session are gone, the fresh guest's are not.
    const pantries = await ctx.db.select({ owner: s.pantries.ownerPrincipalId }).from(s.pantries);
    expect(pantries.some((p) => p.owner === staleGuest.principalId)).toBe(false);
    expect(pantries.some((p) => p.owner === freshGuest.principalId)).toBe(true);
    expect((await freshGuest.c.req("GET", "/me")).status).toBe(200);
    expect((await staleGuest.c.req("GET", "/me")).status).toBe(401);
  });

  it("never deletes before the promised expiry, even with a shorter setting", async () => {
    const g = await guestWithData();
    // Idle for 100 days but promised until next week (expiry computed under an older, longer setting).
    await ctx.db.update(s.principals).set({ lastActiveAt: ago(100), expiresAt: new Date(Date.now() + 7 * DAY) }).where(eq(s.principals.id, g.principalId));
    await runRetention(ctx.db, ctx.config, new Date());
    expect(await exists(g.principalId)).toBe(true);
    // Operators are never removed by retention.
    await ctx.db.update(s.principals).set({ kind: "operator", lastActiveAt: ago(5000), expiresAt: ago(4000) }).where(eq(s.principals.id, g.principalId));
    await runRetention(ctx.db, ctx.config, new Date());
    expect(await exists(g.principalId)).toBe(true);
  });

  it("removes expired sessions, login attempts, idempotency records, old jobs, drafts, batches and unlinked quotes", async () => {
    const { c, principalId } = await guestWithData();
    const [session] = await ctx.db.select().from(s.sessions).where(eq(s.sessions.principalId, principalId));
    const expired = await ctx.db
      .insert(s.sessions)
      .values({ principalId, tokenHash: "x".repeat(64), expiresAt: ago(1), lastSeenAt: ago(91) })
      .returning({ id: s.sessions.id });
    const revoked = await ctx.db
      .insert(s.sessions)
      .values({ principalId, tokenHash: "y".repeat(64), expiresAt: new Date(Date.now() + DAY), revokedAt: ago(2) })
      .returning({ id: s.sessions.id });
    await ctx.db.insert(s.authLoginAttempts).values([
      { browserTokenHash: "old", provider: "pocketid", state: "s", nonce: "n", codeVerifier: "v", expiresAt: ago(1) },
      { browserTokenHash: "new", provider: "pocketid", state: "s", nonce: "n", codeVerifier: "v", expiresAt: new Date(Date.now() + 600_000) },
    ]);
    await ctx.db.insert(s.idempotencyRecords).values([
      { principalId, operation: "t", key: "old", payloadHash: "h", expiresAt: ago(1) },
      { principalId, operation: "t", key: "new", payloadHash: "h", expiresAt: new Date(Date.now() + DAY) },
    ]);
    const jobs = await ctx.db
      .insert(s.jobs)
      .values([
        { type: "t", status: "succeeded", updatedAt: ago(RETENTION.finishedJobsDays + 1) },
        { type: "t", status: "failed", updatedAt: ago(RETENTION.finishedJobsDays + 1) },
        { type: "t", status: "succeeded", updatedAt: ago(1) },
        { type: "t", status: "queued", updatedAt: ago(30), runAt: new Date(Date.now() + 365 * DAY) },
      ])
      .returning({ id: s.jobs.id });

    // Import leftovers: a finished batch, a committed and a reviewed-but-open draft.
    const source = (await ctx.db.select().from(s.recipeSources).where(eq(s.recipeSources.key, "giallozafferano")))[0]!;
    const [oldBatch, newBatch] = await ctx.db
      .insert(s.importBatches)
      .values([
        { ownerPrincipalId: principalId, requestedCount: 1, createdAt: ago(RETENTION.importBatchesDays + 1) },
        { ownerPrincipalId: principalId, requestedCount: 1 },
      ])
      .returning({ id: s.importBatches.id });
    const draft = (status: "ready" | "committed" | "discarded", days: number) => ({
      ownerPrincipalId: principalId,
      sourceId: source.id,
      canonicalUrl: `https://www.giallozafferano.it/${status}-${days}.html`,
      extracted: {},
      recipe: {},
      sourceContentHash: "h",
      status,
      updatedAt: ago(days),
    });
    const drafts = await ctx.db
      .insert(s.recipeDrafts)
      .values([
        draft("committed", RETENTION.closedDraftsDays + 1),
        draft("discarded", RETENTION.closedDraftsDays + 1),
        draft("committed", 1),
        draft("ready", RETENTION.closedDraftsDays + 1),
        draft("ready", RETENTION.openDraftsDays + 1),
      ])
      .returning({ id: s.recipeDrafts.id });

    const quote = (days: number) => ({
      ownerPrincipalId: principalId,
      requestHash: "h",
      engineVersion: "1",
      dataMode: "manual" as const,
      inputSnapshot: {},
      outputSnapshot: {},
      createdAt: ago(days),
      recheckAfter: ago(days),
    });
    const quotes = await ctx.db
      .insert(s.quotes)
      .values([quote(RETENTION.unlinkedQuotesDays + 1), quote(1)])
      .returning({ id: s.quotes.id });

    const counts = await runRetention(ctx.db, ctx.config, new Date(), { batchSize: 2 });

    const ids = async <T extends { id: string }>(rows: Promise<T[]>) => (await rows).map((r) => r.id);
    const sessionIds = await ids(ctx.db.select({ id: s.sessions.id }).from(s.sessions).where(eq(s.sessions.principalId, principalId)));
    expect(sessionIds).toContain(session!.id);
    expect(sessionIds).not.toContain(expired[0]!.id);
    expect(sessionIds).not.toContain(revoked[0]!.id);
    expect((await ctx.db.select().from(s.authLoginAttempts)).map((a) => a.browserTokenHash)).toEqual(["new"]);
    expect((await ctx.db.select().from(s.idempotencyRecords).where(eq(s.idempotencyRecords.principalId, principalId))).map((r) => r.key)).toEqual(["new"]);
    const jobIds = await ids(ctx.db.select({ id: s.jobs.id }).from(s.jobs).where(inArray(s.jobs.id, jobs.map((j) => j.id))));
    expect(jobIds).toEqual([jobs[2]!.id, jobs[3]!.id].filter((id) => jobIds.includes(id)));
    expect(jobIds).toHaveLength(2);
    const batchIds = await ids(ctx.db.select({ id: s.importBatches.id }).from(s.importBatches).where(eq(s.importBatches.ownerPrincipalId, principalId)));
    expect(batchIds).toEqual([newBatch!.id]);
    expect(batchIds).not.toContain(oldBatch!.id);
    const draftIds = await ids(ctx.db.select({ id: s.recipeDrafts.id }).from(s.recipeDrafts).where(inArray(s.recipeDrafts.id, drafts.map((d) => d.id))));
    expect(draftIds.sort()).toEqual([drafts[2]!.id, drafts[3]!.id].sort());
    const quoteIds = await ids(ctx.db.select({ id: s.quotes.id }).from(s.quotes).where(inArray(s.quotes.id, quotes.map((q) => q.id))));
    expect(quoteIds).toEqual([quotes[1]!.id]);
    expect(counts).toMatchObject({ sessions: 2, loginAttempts: 1, idempotencyRecords: 1, jobs: 2, drafts: 3, importBatches: 1, quotes: 1 });

    // Idempotent: a second run finds nothing more to delete for this guest.
    const again = await runRetention(ctx.db, ctx.config, new Date());
    expect(again).toMatchObject({ sessions: 0, loginAttempts: 0, idempotencyRecords: 0, jobs: 0, drafts: 0, importBatches: 0, quotes: 0 });
    expect((await c.req("GET", "/me")).status).toBe(200);
  });

  it("removes rooms 7 days after they expire, keeps them readable before that (M5)", async () => {
    const host = new Client(ctx.app);
    await host.guest();
    const old = (await host.req("POST", "/rooms", { displayName: "Anna" })).json.room.id as string;
    const recent = (await host.req("POST", "/rooms", { displayName: "Anna" })).json.room.id as string;
    await ctx.db.update(s.rooms).set({ expiresAt: ago(RETENTION.roomsAfterExpiryDays + 1) }).where(eq(s.rooms.id, old));
    await ctx.db.update(s.rooms).set({ expiresAt: ago(RETENTION.roomsAfterExpiryDays - 1) }).where(eq(s.rooms.id, recent));

    const counts = await runRetention(ctx.db, ctx.config, new Date());
    expect(counts.rooms).toBeGreaterThanOrEqual(1);
    expect((await host.req("GET", `/rooms/${old}`)).status).toBe(404);
    // Expired but within the grace period: still readable.
    expect((await host.req("GET", `/rooms/${recent}`)).status).toBe(200);
    expect((await runRetention(ctx.db, ctx.config, new Date())).rooms).toBe(0);
  });

  it("keeps a quote that another record still points to", async () => {
    const { principalId } = await guestWithData();
    const [q] = await ctx.db
      .insert(s.quotes)
      .values({ ownerPrincipalId: principalId, requestHash: "h", engineVersion: "1", dataMode: "manual", inputSnapshot: {}, outputSnapshot: {}, createdAt: ago(60), recheckAfter: ago(60) })
      .returning({ id: s.quotes.id });
    // A later milestone's table (e.g. shopping lists) referencing quotes, discovered from the catalog.
    await ctx.db.execute(sql`create table if not exists test_quote_refs (id serial primary key, quote_id uuid references quotes(id) on delete set null)`);
    await ctx.db.execute(sql`insert into test_quote_refs (quote_id) values (${q!.id})`);
    await runRetention(ctx.db, ctx.config, new Date());
    expect((await ctx.db.select().from(s.quotes).where(eq(s.quotes.id, q!.id))).length).toBe(1);
    await ctx.db.execute(sql`drop table test_quote_refs`);
    await runRetention(ctx.db, ctx.config, new Date());
    expect((await ctx.db.select().from(s.quotes).where(eq(s.quotes.id, q!.id))).length).toBe(0);
  });

  it("runs once a day through the worker and logs counts only", async () => {
    const lines: { msg: string; fields?: Record<string, unknown> }[] = [];
    const log = {
      debug: () => {},
      info: (msg: string, fields?: Record<string, unknown>) => lines.push({ msg, fields }),
      warn: (msg: string, fields?: Record<string, unknown>) => lines.push({ msg, fields }),
      error: (msg: string, fields?: Record<string, unknown>) => lines.push({ msg, fields }),
    };
    const stale = await guestWithData();
    await idle(stale.principalId, ctx.config.SESSION_IDLE_DAYS + 1, ctx.config.SESSION_IDLE_DAYS);
    // Late in the day, so today's 03:30 slot has passed.
    const day = new Date(Date.now() + DAY);
    day.setUTCHours(20, 0, 0, 0);
    const clock = () => day;
    const worker = createJobRuntime({ db: ctx.db, config: ctx.config, now: clock, log });
    const first = await scheduleDailyJobs(ctx.db, ctx.config, day, log);
    expect(first.filter((k) => k.startsWith("retention:"))).toHaveLength(1);
    expect(await scheduleDailyJobs(ctx.db, ctx.config, day, log)).toEqual([]);
    await worker.drain();
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.type, RETENTION_JOB));
    expect(job!.status).toBe("succeeded");
    expect(await exists(stale.principalId)).toBe(false);
    const summary = lines.find((l) => l.msg === "retention")!;
    expect(summary.fields).toMatchObject({ guests: expect.any(Number), sessions: expect.any(Number), quotes: expect.any(Number) });
    expect((summary.fields!.guests as number) >= 1).toBe(true);
    const jobLine = lines.find((l) => l.msg === "job" && l.fields?.type === RETENTION_JOB)!;
    expect(jobLine.fields).toMatchObject({ outcome: "done", attempt: 1, ms: expect.any(Number) });
    // Counts and ids of jobs only: no principal ids, emails or URLs in any line.
    const text = JSON.stringify(lines);
    expect(text).not.toContain(stale.principalId);
    expect(text).not.toMatch(/@|https?:\/\//);
  });
});
