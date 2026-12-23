import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The migration `calendar-rules` (docs/algoritmi/calendario.md §14, step 10) on a database stopped just
 * before it, with synthetic rows: they stay the same, and the version already deployed, which does
 * not know the new table, can still write and delete; one rule per place and day, gone with its calendar.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
let owner: string;
let calendarId: string;
const before: Record<string, Record<string, unknown>> = {};
const TABLES = ["calendars", "meals"] as const;

beforeAll(async () => {
  if (!adminUrl) throw new Error("TEST_DATABASE_URL non impostata");
  name = `bohfame_test_${randomBytes(6).toString("hex")}`;
  admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const url = u.toString();

  oldFolder = mkdtempSync(join(tmpdir(), "bohfame-migrations-"));
  cpSync(MIGRATIONS_FOLDER, oldFolder, { recursive: true });
  const journalPath = join(oldFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number; tag: string }> };
  // By name: its number changes when another branch lands first.
  const own = journal.entries.find((e) => e.tag.endsWith("_calendar-rules"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  [owner, calendarId] = await account();
  await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${calendarId}, '2026-12-20', 'dinner', 0, 'recipe', 'Carbonara', 2)`;
  for (const t of TABLES) before[t] = (await db.unsafe(`select * from ${t}`))[0]!;
  await runMigrations(url);
});

async function account(): Promise<[string, string]> {
  const [a] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  const [cal] = await db`select id from calendars where owner_principal_id = ${a!.id}`;
  return [a!.id as string, cal!.id as string];
}

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration calendar-rules", () => {
  const rule = (calendar: string, weekday: number | null, foods = ["pesce"]) => db`insert into calendar_rules (calendar_id, slot, weekday, foods) values (${calendar}, 'dinner', ${weekday}, ${foods})`;

  it("keeps the rows of before", async () => {
    for (const t of TABLES) expect((await db.unsafe(`select * from ${t}`))[0], t).toEqual(before[t]);
  });

  it("one rule per place and day, the every-day one too", async () => {
    await rule(calendarId, 4);
    await rule(calendarId, null);
    await expect(rule(calendarId, 4)).rejects.toThrow(/calendar_rules_place_uq/);
    await expect(rule(calendarId, null)).rejects.toThrow(/calendar_rules_place_uq/);
    await expect(rule(calendarId, 7)).rejects.toThrow(/calendar_rules_/);
    await expect(rule(calendarId, 5, [])).rejects.toThrow(/calendar_rules_/);
  });

  it("the version already deployed changes and deletes a calendar that has rules", async () => {
    await db`update calendars set version = version + 1 where id = ${calendarId}`;
    await db`delete from principals where id = ${owner}`;
    expect(await db`select id from calendar_rules`).toHaveLength(0);
  });
});
