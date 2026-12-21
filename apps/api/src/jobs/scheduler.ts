import { createHash } from "node:crypto";
import { schema as s, type Database } from "@boh/db";
import { zonedDate, zonedStartOfDay } from "@boh/domain";
import { sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Logger } from "../log.ts";
import { PRICE_REFRESH_AREA_JOB, refreshGate } from "../providers/refresh.ts";
import { RELINK_JOB } from "./relink.ts";
import { RETENTION_JOB } from "./retention.ts";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Daily jobs (spec §22.4, §23.7). Called at start-up and every few minutes by
 * the server; each job has a per-day dedupe key and is inserted only if no job
 * with that key exists in any state, so restarts and repeated calls never queue
 * the same day twice.
 *
 * - Retention: from 03:30 (Rome) every day.
 * - Re-reading of recipe lines (alimenti.md §6.8): from 04:30 (Rome), unless CATALOG_RELINK is off.
 * - Provider refresh: one job per area from 05:00 (Rome), spread over an hour
 *   by a stable hash of the area, only while the gate is open.
 */
export async function scheduleDailyJobs(
  db: Database,
  config: Pick<Config, "PROVIDER_REFRESH_ENABLED" | "RETENTION_ENABLED" | "CATALOG_RELINK">,
  now: Date,
  log?: Logger,
): Promise<string[]> {
  const day = zonedDate(now);
  const startOfDay = zonedStartOfDay(day).getTime();
  const scheduled: string[] = [];

  const ensure = async (type: string, payload: unknown, dedupeKey: string, runAt: Date) => {
    const rows = await db.execute(sql`
      insert into ${s.jobs} (type, payload, dedupe_key, run_at, max_attempts)
      select ${type}, ${JSON.stringify(payload)}::jsonb, ${dedupeKey}, ${runAt.toISOString()}::timestamptz, 3
      where not exists (select 1 from ${s.jobs} where dedupe_key = ${dedupeKey})
      on conflict do nothing
      returning id`);
    if (rows.length) scheduled.push(dedupeKey);
  };

  if (config.RETENTION_ENABLED) {
    await ensure(RETENTION_JOB, {}, `retention:${day}`, new Date(Math.max(now.getTime(), startOfDay + 3.5 * HOUR_MS)));
  }

  if (config.CATALOG_RELINK !== "off") {
    await ensure(RELINK_JOB, {}, `relink:${day}`, new Date(Math.max(now.getTime(), startOfDay + 4.5 * HOUR_MS)));
  }

  if (config.PROVIDER_REFRESH_ENABLED) {
    const providers = await db.select().from(s.priceProviders);
    for (const p of providers) {
      const gate = refreshGate(config, p);
      if (!gate.open) continue;
      for (const area of gate.policy.areas) {
        const spread = Number.parseInt(createHash("sha256").update(`${p.key}:${area.key}`).digest("hex").slice(0, 6), 16) % 3_600_000;
        const runAt = new Date(Math.max(now.getTime(), startOfDay + 5 * HOUR_MS + spread));
        await ensure(PRICE_REFRESH_AREA_JOB, { provider: p.key, area: area.key }, `price-refresh-area:${p.key}:${area.key}:${day}`, runAt);
      }
    }
  }

  if (scheduled.length) log?.info("jobs_scheduled", { day, jobs: scheduled });
  return scheduled;
}
