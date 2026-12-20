import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0018 (docs/algoritmi/calendario.md §14, step 1) on a database stopped at 0017
 * with synthetic accounts, a guest, a house and its pantry: every row of before is still
 * there and the same, every account and every house gets one calendar (guests none), running
 * the backfill again changes nothing, and accounts and houses made afterwards get theirs.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "pantries"] as const;
const before: Record<string, unknown[]> = {};
let accounts: string[] = [];
let guestId: string;
let houseId: string;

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
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((e) => e.idx <= 17);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const rows = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01'), ('account', '2099-01-01'), ('guest', '2099-01-01') returning id, kind`;
  accounts = rows.filter((r) => r.kind === "account").map((r) => r.id as string);
  guestId = rows.find((r) => r.kind === "guest")!.id as string;
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Milano', ${accounts[0]!}) returning id`;
  houseId = house!.id as string;
  await db`insert into house_members (house_id, principal_id, display_name, role) values (${houseId}, ${accounts[0]!}, 'Bianca', 'admin')`;
  await db`insert into pantries (house_id, name) values (${houseId}, 'Frigo di casa')`;
  for (const t of TABLES) before[t] = await db.unsafe(`select * from ${t} order by id`);

  // Deploy: everything up to now.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0018: personal calendar", () => {
  it("keeps every row of before, unchanged", async () => {
    for (const t of TABLES) expect([t, await db.unsafe(`select * from ${t} order by id`)]).toEqual([t, before[t]]);
  });

  it("gives every account and every house one calendar, and guests none", async () => {
    const rows = await db`select owner_principal_id, house_id, settings, version from calendars`;
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.owner_principal_id).map((r) => r.owner_principal_id).sort()).toEqual([...accounts].sort());
    expect(rows.filter((r) => r.house_id).map((r) => r.house_id)).toEqual([houseId]);
    expect(rows.some((r) => r.owner_principal_id === guestId)).toBe(false);
    for (const r of rows) expect(r).toMatchObject({ settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 });
  });

  it("the backfill can run again without changing anything", async () => {
    const sqlText = readFileSync(join(MIGRATIONS_FOLDER, "0018_calendar-personal.sql"), "utf8");
    const inserts = sqlText
      .split("--> statement-breakpoint")
      .map((stmt) => stmt.replace(/^--.*$/gm, "").trim())
      .filter((stmt) => stmt.startsWith("INSERT"));
    expect(inserts).toHaveLength(2);
    for (const i of inserts) expect((await db.unsafe(i)).count).toBe(0);
  });

  it("creates the calendar with a new account, a guest who becomes one, and a new house", async () => {
    const [p] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
    expect(await db`select 1 from calendars where owner_principal_id = ${p!.id}`).toHaveLength(1);
    await db`update principals set kind = 'account' where id = ${guestId}`;
    expect(await db`select 1 from calendars where owner_principal_id = ${guestId}`).toHaveLength(1);
    // Again (a later update of the same row) changes nothing.
    await db`update principals set kind = 'account' where id = ${guestId}`;
    expect(await db`select 1 from calendars where owner_principal_id = ${guestId}`).toHaveLength(1);
    const [h] = await db`insert into houses (name) values ('Casa di mamma') returning id`;
    expect(await db`select 1 from calendars where house_id = ${h!.id}`).toHaveLength(1);
    const [g] = await db`insert into principals (kind, expires_at) values ('guest', '2099-01-01') returning id`;
    expect(await db`select 1 from calendars where owner_principal_id = ${g!.id}`).toHaveLength(0);
  });

  it("enforces one owner, one calendar each, and the shape of a meal", async () => {
    const [cal] = await db`select id from calendars where owner_principal_id = ${accounts[0]!}`;
    await expect(db`insert into calendars (owner_principal_id) values (${accounts[0]!})`).rejects.toThrow(/calendars_owner_uq/);
    await expect(db`insert into calendars (owner_principal_id, house_id) values (${accounts[1]!}, ${houseId})`).rejects.toThrow(/calendars_one_owner/);
    await expect(db`insert into calendars (owner_principal_id, house_id) values (null, null)`).rejects.toThrow(/calendars_one_owner/);
    const meal = (extra: Record<string, unknown>) => ({ calendar_id: cal!.id, date: "2026-12-21", slot: "dinner", position: 0, kind: "free", title: "pizza fuori", ...extra });
    await db`insert into meals ${db(meal({}))}`;
    await expect(db`insert into meals ${db(meal({ title: "x".repeat(81) }))}`).rejects.toThrow(/meals_free_shape/);
    await expect(db`insert into meals ${db(meal({ servings: 2 }))}`).rejects.toThrow(/meals_free_shape/);
    await expect(db`insert into meals ${db(meal({ kind: "recipe", title: "Carbonara" }))}`).rejects.toThrow(/meals_servings_known/);
    await expect(db`insert into meals ${db(meal({ kind: "recipe", title: "Carbonara", servings: 51 }))}`).rejects.toThrow(/meals_servings_range/);
    await expect(db`insert into meals ${db(meal({ position: 3 }))}`).rejects.toThrow(/meals_position_range/);
    await expect(db`insert into meals ${db(meal({ note: "n".repeat(201) }))}`).rejects.toThrow(/meals_note_len/);
  });
});
