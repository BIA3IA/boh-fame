import { CALENDAR_LIMITS, ImportLimits } from "@boh/contracts";
import { type Database } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { sql, type SQL } from "drizzle-orm";
import { resyncHouseTables } from "../calendar/table.ts";
import type { Config } from "../config.ts";
import { supersededItems } from "../import/superseded.ts";
import { errorFields, type Logger } from "../log.ts";
import { eraseEach } from "../principals.ts";
import { cleanVoice } from "../voice/store.ts";
import type { JobHandler } from "./worker.ts";

/**
 * Daily retention cleanup (spec §23.7, docs/decisions.md "M6").
 *
 * - Batched: each step deletes at most `batchSize` rows per statement and loops,
 *   so no single transaction locks a large part of a table.
 * - Idempotent: every rule is "older than X at `now`"; running it twice deletes
 *   nothing more the second time.
 * - Logged with counts only: no ids, emails, URLs or contents.
 */

export const RETENTION_JOB = "maintenance.retention";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Retention windows that are not environment variables (spec §23.7 table). */
export const RETENTION = {
  /** Finished, failed or cancelled jobs. */
  finishedJobsDays: 7,
  /** Drafts already saved or discarded keep the raw import payload (spec: max 7 days). */
  closedDraftsDays: ImportLimits.discardedDraftDays,
  /** Drafts never reviewed: kept longer so a guest does not lose unfinished work in a week. */
  openDraftsDays: 30,
  /** Import batches (progress view of finished imports). */
  importBatchesDays: 30,
  /** Quotes that no list or other record points to. */
  unlinkedQuotesDays: 30,
  /** Revoked sessions (sign-out, rotation) are kept one day for diagnosis. */
  revokedSessionsDays: 1,
  /** Rooms stay readable to members for 7 days after they expire, then go (spec §23.7). */
  roomsAfterExpiryDays: 7,
  /** House links expired or revoked this long ago (docs/algoritmi/condivisione.md §9.3). */
  houseInvitesDays: 30,
  /**
   * OpenStreetMap answers stay this long after they expire: a search falls back on
   * them while the services are down (docs/decisions.md, «Negozi vicini»).
   */
  placeCacheAfterExpiryDays: 30,
  /** Rows behind the limit of 10 videos a day: who and when, nothing else. */
  videoUploadsDays: 2,
  /** Meals deleted with «Annulla» stay restorable 10 minutes, then go after a day (calendario.md A.7). */
  deletedMealsDays: 1,
  /** Meals are kept 13 months after their date (calendario.md §11); their comments go with them. */
  mealsMonths: 13,
  /** A comment deleted by who wrote it can come back for a day, then goes (calendario.md A.7)… */
  deletedMealCommentsDays: 1,
  /** …and one taken away by who manages the house loses its text after a day: «Commento tolto da…» stays. */
  removedMealCommentBodiesDays: 1,
  /** An option withdrawn before anyone else voted for it is only kept for «Annulla» (calendario-proposte.md A.7). */
  withdrawnMealOptionsDays: 1,
  /** A guest's needs go this many days after the meal; «Luca (ospite)» stays (condivisione.md §7.3). */
  guestNeedsDays: CALENDAR_LIMITS.guestNeedsDays,
} as const;

export interface RetentionCounts {
  videoUploads: number;
  guests: number;
  accounts: number;
  sessions: number;
  loginAttempts: number;
  idempotencyRecords: number;
  jobs: number;
  importFailures: number;
  drafts: number;
  importBatches: number;
  quotes: number;
  rooms: number;
  houses: number;
  houseInvites: number;
  placeCache: number;
  meals: number;
  mealComments: number;
  mealCommentBodies: number;
  mealOptions: number;
  guestNeeds: number;
  tables: number;
  voiceTexts: number;
}

type Cfg = Pick<Config, "SESSION_IDLE_DAYS" | "ACCOUNT_IDLE_DAYS">;

/** Deletes `select ctid … limit n` batches until a batch comes back short. */
async function deleteInBatches(db: Database, table: string, where: SQL, batchSize: number, maxBatches = 1_000): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const rows = await db.execute(sql`
      delete from ${sql.identifier(table)}
      where ctid in (select ctid from ${sql.identifier(table)} where ${where} limit ${batchSize})
      returning 1`);
    total += rows.length;
    if (rows.length < batchSize) break;
  }
  return total;
}

/** Like deleteInBatches, for an update: `set` on the rows matching `where`, a batch at a time. */
async function updateInBatches(db: Database, table: string, set: SQL, where: SQL, batchSize: number, maxBatches = 1_000): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const rows = await db.execute(sql`
      update ${sql.identifier(table)} set ${set}
      where ctid in (select ctid from ${sql.identifier(table)} where ${where} limit ${batchSize})
      returning 1`);
    total += rows.length;
    if (rows.length < batchSize) break;
  }
  return total;
}

/** Columns (other than quote_links) that point to a quote: such a quote is "linked" and kept. */
async function quoteReferences(db: Database): Promise<{ table_name: string; column_name: string }[]> {
  const rows = await db.execute<{ table_name: string; column_name: string }>(sql`
    select cl.relname as table_name, a.attname as column_name
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join lateral unnest(c.conkey) as k(attnum) on true
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
    where c.contype = 'f' and n.nspname = 'public' and c.confrelid = 'public.quotes'::regclass and cl.relname <> 'quote_links'
    order by 1, 2`);
  return [...rows];
}

export async function runRetention(db: Database, config: Cfg, now: Date, options: { batchSize?: number; log?: Pick<Logger, "error"> | undefined } = {}): Promise<RetentionCounts> {
  const batch = options.batchSize ?? 500;
  const at = now.toISOString();
  const ago = (days: number) => new Date(now.getTime() - days * DAY_MS).toISOString();

  // Principals: both the promised expiry and the idle window of the current
  // configuration must be past, so a shorter setting never deletes early.
  // Everything they own goes with them (ON DELETE CASCADE). One that can't go is written in the log
  // and tried again the next night; the rest of the cleanup goes on.
  const failed = (error: unknown) => options.log?.error("principal_not_erased", errorFields(error));
  const guests = await eraseEach(
    db,
    sql`kind = 'guest' and expires_at < ${at}::timestamptz and last_active_at < ${ago(config.SESSION_IDLE_DAYS)}::timestamptz`,
    failed,
    Math.min(batch, 100),
  );
  const accounts = await eraseEach(
    db,
    sql`kind = 'account' and expires_at < ${at}::timestamptz and last_active_at < ${ago(config.ACCOUNT_IDLE_DAYS)}::timestamptz`,
    failed,
    Math.min(batch, 100),
  );
  const sessions = await deleteInBatches(
    db,
    "sessions",
    sql`expires_at < ${at}::timestamptz or (revoked_at is not null and revoked_at < ${ago(RETENTION.revokedSessionsDays)}::timestamptz)`,
    batch,
  );
  const loginAttempts = await deleteInBatches(db, "auth_login_attempts", sql`expires_at < ${at}::timestamptz`, batch);
  const idempotencyRecords = await deleteInBatches(db, "idempotency_records", sql`expires_at < ${at}::timestamptz`, batch);
  const jobs = await deleteInBatches(
    db,
    "jobs",
    sql`status in ('succeeded', 'failed', 'cancelled') and updated_at < ${ago(RETENTION.finishedJobsDays)}::timestamptz`,
    batch,
  );
  // Failures the same page answered later. Before the drafts: one may be the only thing that says it
  // was the same page. All together, because the lines that repeated a failure go with it.
  const importFailures = (await db.execute(sql`delete from import_items where id in ${supersededItems()} returning 1`)).length;
  const drafts = await deleteInBatches(
    db,
    "recipe_drafts",
    sql`(status in ('committed', 'discarded') and updated_at < ${ago(RETENTION.closedDraftsDays)}::timestamptz)
      or (status = 'ready' and updated_at < ${ago(RETENTION.openDraftsDays)}::timestamptz)`,
    batch,
  );
  // A batch with work still queued or running is never removed.
  const importBatches = await deleteInBatches(
    db,
    "import_batches",
    sql`created_at < ${ago(RETENTION.importBatchesDays)}::timestamptz
      and not exists (select 1 from import_items i where i.batch_id = import_batches.id and i.status in ('queued', 'running'))`,
    batch,
  );
  const refs = await quoteReferences(db);
  const linked = refs.map((r) => sql`exists (select 1 from ${sql.identifier(r.table_name)} x where x.${sql.identifier(r.column_name)} = quotes.id)`);
  const quotes = await deleteInBatches(
    db,
    "quotes",
    linked.length
      ? sql`created_at < ${ago(RETENTION.unlinkedQuotesDays)}::timestamptz and not (${sql.join(linked, sql` or `)})`
      : sql`created_at < ${ago(RETENTION.unlinkedQuotesDays)}::timestamptz`,
    batch,
  );

  // Everything under a room (members, invites, rounds, votes, wheel draws, shared list) cascades.
  const rooms = await deleteInBatches(db, "rooms", sql`expires_at < ${ago(RETENTION.roomsAfterExpiryDays)}::timestamptz`, Math.min(batch, 100));

  // A house nobody lives in any more (the last person's account was deleted without leaving):
  // its pantries, lists, invites and members cascade (docs/algoritmi/condivisione.md §6.3).
  const houses = await deleteInBatches(
    db,
    "houses",
    sql`not exists (select 1 from house_members m where m.house_id = houses.id and m.state = 'active')`,
    Math.min(batch, 100),
  );
  const houseInvites = await deleteInBatches(
    db,
    "house_invites",
    sql`expires_at < ${ago(RETENTION.houseInvitesDays)}::timestamptz or (revoked_at is not null and revoked_at < ${ago(RETENTION.houseInvitesDays)}::timestamptz)`,
    batch,
  );

  const placeCache = await deleteInBatches(db, "place_cache", sql`expires_at < ${ago(RETENTION.placeCacheAfterExpiryDays)}::timestamptz`, batch);
  // The daily video limit only looks at the last 24 hours (docs/algoritmi/import.md §7.4).
  const videoUploads = await deleteInBatches(db, "video_uploads", sql`created_at < ${ago(RETENTION.videoUploadsDays)}::timestamptz`, batch);

  // Meals deleted more than a day ago, and every meal 13 months after its day in Rome. Locked by id
  // before they go, the order a list locks its meals in (`writeSelections`): the two never cross.
  let meals = 0;
  for (let i = 0; i < 1_000; i++) {
    const rows = await db.execute(sql`
      with old as materialized (
        select id from meals
        where (deleted_at is not null and deleted_at < ${ago(RETENTION.deletedMealsDays)}::timestamptz)
          or date < ((${at}::timestamptz at time zone 'Europe/Rome')::date - ${`${RETENTION.mealsMonths} months`}::interval)::date
        order by id limit ${batch} for update)
      delete from meals where id in (select id from old)
      returning 1`);
    meals += rows.length;
    if (rows.length < batch) break;
  }

  // Comments deleted by who wrote them, and the text of those taken away by who manages (A.7).
  const mealComments = await deleteInBatches(db, "meal_comments", sql`deleted_at is not null and deleted_at < ${ago(RETENTION.deletedMealCommentsDays)}::timestamptz`, batch);
  let mealCommentBodies = 0;
  for (let i = 0; i < 1_000; i++) {
    const rows = await db.execute(sql`
      update meal_comments set body = null
      where id in (select id from meal_comments where removed_at is not null and removed_at < ${ago(RETENTION.removedMealCommentBodiesDays)}::timestamptz and body is not null limit ${batch})
      returning 1`);
    mealCommentBodies += rows.length;
    if (rows.length < batch) break;
  }

  // Options withdrawn and not part of the history (calendario-proposte.md A.7): `keep_in_history` was
  // fixed when they were withdrawn. The rest goes with the meal.
  const mealOptions = await deleteInBatches(
    db,
    "meal_options",
    sql`status = 'withdrawn' and not keep_in_history and closed_at < ${ago(RETENTION.withdrawnMealOptionsDays)}::timestamptz`,
    batch,
  );

  // Guests' needs (condivisione.md §7.3, calendario.md A.7): 7 days after the meal's day in Rome;
  // at once when who wrote them deleted the account, since nobody sees them any more; and on a
  // deleted meal once «Annulla» can't bring it back (the row itself goes the day after).
  const guestNeeds = await updateInBatches(
    db,
    "meal_guests",
    sql`needs = null, needs_cleared_at = ${at}::timestamptz`,
    sql`needs is not null and (written_by_principal_id is null or exists (select 1 from meals m where m.id = meal_guests.meal_id
      and (m.date <= ((${at}::timestamptz at time zone 'Europe/Rome')::date - ${RETENTION.guestNeedsDays}::int)
        or m.deleted_at < ${at}::timestamptz - ${`${CALENDAR_LIMITS.restoreMinutes} minutes`}::interval)))`,
    batch,
  );
  // Accounts deleted above took their member rows with them: the open meals of their houses that
  // follow the table count again (calendario.md §3.3). Every night, not only after a deletion here:
  // it also mends a recount that failed after «Elimina i miei dati».
  const tables = await resyncHouseTables(db, zonedDate(now));

  // Recorded steps nobody uses any more, and old versions of the voice (voce-cucina.md, «File e spazio»).
  const voiceTexts = await cleanVoice(db, now);

  return { voiceTexts, meals, mealComments, mealCommentBodies, mealOptions, guestNeeds, tables, guests, accounts, sessions, loginAttempts, idempotencyRecords, jobs, importFailures, drafts, importBatches, quotes, rooms, houses, houseInvites, placeCache, videoUploads };
}

export function retentionHandler(deps: { db: Database; config: Cfg & Pick<Config, "RETENTION_ENABLED">; now?: () => Date; log?: Logger }): JobHandler {
  return {
    async run(job) {
      if (!deps.config.RETENTION_ENABLED) {
        deps.log?.info("retention_skipped", { jobId: job.id, reason: "disabled" });
        return { kind: "done" };
      }
      const started = performance.now();
      const counts = await runRetention(deps.db, deps.config, deps.now?.() ?? new Date(), { log: deps.log });
      deps.log?.info("retention", { jobId: job.id, ...counts, ms: Math.round(performance.now() - started) });
      return { kind: "done" };
    },
  };
}
