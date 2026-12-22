import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The migration `meal-cooked` (docs/algoritmi/calendario.md §14, step 7) on a database stopped just
 * before it, with synthetic rows: they stay the same, not cooked; the version already deployed can
 * still write and delete without naming the new columns; what a cooking points to can go.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
let owner: string;
let calendarId: string;
let mealId: string;
let recordId: string;
const before: Record<string, Record<string, unknown>> = {};
const TABLES = ["calendars", "meals", "cooking_records"] as const;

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
  const own = journal.entries.find((e) => e.tag.endsWith("_meal-cooked"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  [owner, calendarId] = await account();
  mealId = (await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${calendarId}, '2026-12-20', 'dinner', 0, 'recipe', 'Carbonara', 2) returning id`)[0]!.id as string;
  recordId = (await db`insert into cooking_records (owner_principal_id, operation_id, payload_hash, title) values (${owner}, 'cook-prima', 'x', 'Carbonara') returning id`)[0]!.id as string;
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

const meal = async (id = mealId) => (await db`select * from meals where id = ${id}`)[0]!;

describe("migration meal-cooked", () => {
  it("keeps the rows of before: nothing cooked, nothing skipped, no pantry chosen", async () => {
    for (const t of TABLES) expect((await db.unsafe(`select * from ${t}`))[0], t).toMatchObject(before[t]!);
    expect(await meal()).toMatchObject({ cooked_at: null, cooked_by_principal_id: null, cooked_recipe_version_id: null, cook_count: 0, skipped_at: null });
    expect((await db`select pantry_id, notice from calendars where id = ${calendarId}`)[0]).toEqual({ pantry_id: null, notice: null });
    expect((await db`select meal_id from cooking_records where id = ${recordId}`)[0]).toEqual({ meal_id: null });
  });

  it("lets the version already deployed write, without the new columns, also on a cooked meal", async () => {
    await db`update meals set cooked_at = now(), cooked_by_principal_id = ${owner}, cook_count = 1 where id = ${mealId}`;
    await db`update meals set date = '2026-12-24', note = 'spostato', version = version + 1 where id = ${mealId}`;
    expect(await meal()).toMatchObject({ cook_count: 1, note: "spostato" });
    // Its «Proponi un'alternativa» makes the meal undecided without knowing it is cooked: refused, not broken.
    await expect(db`update meals set kind = 'undecided', servings = null where id = ${mealId}`).rejects.toThrow(/meals_/);
    const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title) values (${calendarId}, '2026-12-25', 'lunch', 0, 'free', 'Da mamma') returning id`;
    await db`insert into cooking_records (owner_principal_id, operation_id, payload_hash, title) values (${owner}, 'cook-dopo', 'x', 'Gricia')`;
    await db`delete from meals where id = ${m!.id}`;
    await db`update meals set cooked_at = null, cooked_by_principal_id = null where id = ${mealId}`;
  });

  it("the pantry, the person and the meal go, the rows that pointed to them stay", async () => {
    const [p] = await db`insert into pantries (owner_principal_id, name) values (${owner}, 'Casa') returning id`;
    await db`update calendars set pantry_id = ${p!.id} where id = ${calendarId}`;
    await db`delete from pantries where id = ${p!.id}`;
    expect((await db`select pantry_id from calendars where id = ${calendarId}`)[0]).toEqual({ pantry_id: null });

    const [guest, guestCalendar] = await account();
    await db`update meals set cooked_at = now(), cooked_by_principal_id = ${guest}, cook_count = 2 where id = ${mealId}`;
    await db`insert into meals (calendar_id, date, slot, position, kind, title, servings, cooked_at, cooked_by_principal_id, cook_count) values (${guestCalendar}, '2026-12-20', 'dinner', 0, 'recipe', 'Gricia', 2, now(), ${guest}, 1)`;
    // As the version of before deletes an account: it knows nothing of who cooked.
    await db`delete from principals where id = ${guest}`;
    expect(await meal()).toMatchObject({ cooked_at: expect.any(Date), cooked_by_principal_id: null, cook_count: 2 });

    await db`update cooking_records set meal_id = ${mealId} where id = ${recordId}`;
    await db`delete from meals where id = ${mealId}`;
    expect((await db`select title, meal_id from cooking_records where id = ${recordId}`)[0]).toEqual({ title: "Carbonara", meal_id: null });
  });

  it("refuses a meal both cooked and skipped, and a count that goes below zero", async () => {
    const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${calendarId}, '2026-12-20', 'lunch', 0, 'recipe', 'Gricia', 2) returning id`;
    await expect(db`update meals set cooked_at = now(), skipped_at = now(), cook_count = 1 where id = ${m!.id}`).rejects.toThrow(/meals_cooked_or_skipped/);
    await expect(db`update meals set cook_count = -1 where id = ${m!.id}`).rejects.toThrow(/meals_cook_count_range/);
  });
});
