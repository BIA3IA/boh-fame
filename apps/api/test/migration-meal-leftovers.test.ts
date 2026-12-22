import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The migration `meal-leftovers` (docs/algoritmi/calendario.md §14, step 9) on a database stopped just
 * before it, with synthetic rows: they stay the same; the version already deployed can still write,
 * change and delete without naming the new columns, also on leftovers; their meal can go.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
let owner: string;
let calendarId: string;
let mealId: string;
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
  const own = journal.entries.find((e) => e.tag.endsWith("_meal-leftovers"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  [owner, calendarId] = await account();
  mealId = (await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${calendarId}, '2026-12-20', 'dinner', 0, 'recipe', 'Carbonara', 2) returning id`)[0]!.id as string;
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

describe("migration meal-leftovers", () => {
  const leftovers = async (origin: string) =>
    (await db`insert into meals (calendar_id, date, slot, position, kind, title, servings, leftovers_of_meal_id) values (${calendarId}, '2026-12-21', 'lunch', 0, 'leftovers', 'Avanzi di Carbonara', 2, ${origin}) returning id`)[0]!.id as string;

  it("keeps the rows of before, without leftovers", async () => {
    for (const t of TABLES) expect((await db.unsafe(`select * from ${t}`))[0], t).toMatchObject(before[t]!);
    expect(await meal()).toMatchObject({ leftovers_of_meal_id: null, cooked_servings: null });
  });

  it("lets the version already deployed write on leftovers, and on a meal cooked by the new one", async () => {
    const left = await leftovers(mealId);
    await db`update meals set cooked_at = now(), cooked_by_principal_id = ${owner}, cook_count = 1, cooked_servings = 4 where id = ${mealId}`;
    // «Segna come non cucinato», moved, and back to be decided, as before: the new columns stay behind.
    await db`update meals set cooked_at = null, cooked_by_principal_id = null, version = version + 1 where id = ${mealId}`;
    await db`update meals set kind = 'undecided', servings = null, title = 'Da decidere' where id = ${mealId}`.catch(() => null);
    await db`update meals set date = '2026-12-24', note = 'spostati' where id = ${left}`;
    await db`update meals set deleted_at = now() where id = ${left}`;
    expect(await meal(left)).toMatchObject({ leftovers_of_meal_id: mealId, note: "spostati" });
    await db`insert into meals (calendar_id, date, slot, position, kind, title) values (${calendarId}, '2026-12-25', 'lunch', 0, 'free', 'Da mamma')`;
  });

  it("the meal goes for good and its leftovers stay; the calendar goes with both", async () => {
    const left = await leftovers(mealId);
    await db`delete from meals where id = ${mealId}`;
    expect(await meal(left)).toMatchObject({ leftovers_of_meal_id: null, title: "Avanzi di Carbonara", servings: 2 });
    const [guest, theirs] = await account();
    const [o] = await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${theirs}, '2026-12-20', 'dinner', 0, 'recipe', 'Gricia', 2) returning id`;
    await db`insert into meals (calendar_id, date, slot, position, kind, title, servings, leftovers_of_meal_id) values (${theirs}, '2026-12-21', 'dinner', 0, 'leftovers', 'Avanzi di Gricia', 2, ${o!.id})`;
    await db`delete from principals where id = ${guest}`;
    expect(await db`select id from meals where calendar_id = ${theirs}`).toHaveLength(0);
  });

  it("refuses a meal cooked for nobody", async () => {
    await expect(db`insert into meals (calendar_id, date, slot, position, kind, title, servings, cooked_servings) values (${calendarId}, '2026-12-20', 'lunch', 0, 'recipe', 'Gricia', 2, 0)`).rejects.toThrow(/meals_cooked_servings_range/);
  });
});
