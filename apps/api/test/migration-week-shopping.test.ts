import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The migration `week-shopping` (docs/algoritmi/calendario.md §14, step 6) on a database stopped
 * just before it, with a synthetic list: the rows of before stay the same, the version already
 * deployed can still write lists without naming the new columns, and deleting a meal or a
 * calendar never deletes a list.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
let owner: string;
let listId: string;
const before: Record<string, Record<string, unknown>[]> = {};
const TABLES = ["shopping_lists", "list_recipe_selections"] as const;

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
  const own = journal.entries.find((e) => e.tag.endsWith("_week-shopping"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [a] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  owner = a!.id as string;
  const [list] = await db`insert into shopping_lists (owner_principal_id, name) values (${owner}, 'Spesa di prima') returning id`;
  listId = list!.id as string;
  await db`insert into list_recipe_selections (list_id, position, title, input) values (${listId}, 0, 'Carbonara', '{}')`;
  for (const t of TABLES) before[t] = await db.unsafe(`select * from ${t} order by id`);
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration week-shopping", () => {
  it("keeps the lists of before, as lists made of recipes", async () => {
    const [list] = await db`select * from shopping_lists`;
    expect(list).toMatchObject(before.shopping_lists![0]!);
    expect(list).toMatchObject({ calendar_id: null, plan_days: [], excluded_meal_ids: [], free_entries: [] });
    const [sel] = await db`select * from list_recipe_selections`;
    expect(sel).toMatchObject(before.list_recipe_selections![0]!);
    expect(sel).toMatchObject({ meal_id: null, meal_version: null, meal_servings: null, by_hand: null });
  });

  it("lets the version already deployed write, without the new columns", async () => {
    const [list] = await db`insert into shopping_lists (owner_principal_id, name) values (${owner}, 'Dopo un ritorno indietro') returning id`;
    await db`insert into list_recipe_selections (list_id, position, title, input) values (${list!.id}, 0, 'Gricia', '{}')`;
    await db`delete from shopping_lists where id = ${list!.id}`;
    expect(await db`select 1 from list_recipe_selections where list_id = ${list!.id}`).toHaveLength(0);
  });

  it("keeps the recipe of a meal deleted for good, and the list of a calendar that goes", async () => {
    const [cal] = await db`select id from calendars where owner_principal_id = ${owner}`;
    const [meal] = await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${cal!.id}, '2026-12-23', 'dinner', 0, 'recipe', 'Carbonara', 2) returning id`;
    await db`update shopping_lists set calendar_id = ${cal!.id}, plan_days = '{2026-12-23}' where id = ${listId}`;
    await db`update list_recipe_selections set meal_id = ${meal!.id}, meal_version = 0, meal_servings = 2 where list_id = ${listId}`;
    await db`delete from meals where id = ${meal!.id}`;
    // The version stays: that is how the list knows a meal was taken away.
    expect((await db`select meal_id, meal_version, meal_servings from list_recipe_selections where list_id = ${listId}`)[0]).toEqual({ meal_id: null, meal_version: 0, meal_servings: 2 });
    await db`delete from calendars where id = ${cal!.id}`;
    expect((await db`select calendar_id from shopping_lists where id = ${listId}`)[0]).toEqual({ calendar_id: null });
  });

  it("holds at most 28 days", async () => {
    const days = Array.from({ length: 29 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);
    await expect(db`update shopping_lists set plan_days = ${days}::date[] where id = ${listId}`).rejects.toThrow(/plan_days_max/);
  });
});
