import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration «meal-options» (docs/algoritmi/calendario-proposte.md §14 4a, A.1) on a database
 * stopped right before it, with a synthetic house, a meal of each kind and a comment: every row
 * of before is still there and the same, what the version before writes still goes in, and the new
 * tables keep their shapes.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals", "meal_comments"] as const;
const before: Record<string, Record<string, unknown>[]> = {};
let anna: string;
let calendarId: string;
let mealId: string;

beforeAll(async () => {
  if (!adminUrl) throw new Error("TEST_DATABASE_URL non impostata");
  name = `bohfame_test_${randomBytes(6).toString("hex")}`;
  admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const url = u.toString();

  // By name, not by number: the number may change when branches with migrations meet.
  oldFolder = mkdtempSync(join(tmpdir(), "bohfame-migrations-"));
  cpSync(MIGRATIONS_FOLDER, oldFolder, { recursive: true });
  const journalPath = join(oldFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number; tag: string }> };
  const own = journal.entries.find((e) => e.tag.endsWith("_meal-options"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [a] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  anna = a!.id as string;
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Prova', ${anna}) returning id`;
  const [member] = await db`insert into house_members (house_id, principal_id, display_name, role) values (${house!.id}, ${anna}, 'Anna', 'admin') returning id`;
  const [cal] = await db`select id from calendars where house_id = ${house!.id}`;
  calendarId = cal!.id as string;
  const [meal] = await db`insert into meals (calendar_id, date, slot, position, kind, title, created_by_principal_id) values (${calendarId}, '2026-12-23', 'dinner', 0, 'free', 'pizza fuori', ${anna}) returning id`;
  mealId = meal!.id as string;
  await db`insert into meals (calendar_id, date, slot, position, kind, title, servings) values (${calendarId}, '2026-12-23', 'dinner', 1, 'recipe', 'Ricetta tolta', 3)`;
  await db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${member!.id}, 'Porto il vino')`;
  for (const t of TABLES) before[t] = await db.unsafe(`select * from ${t} order by id`);

  // Deploy: all the pending migrations in one transaction, new enum values included.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration «meal-options»", () => {
  it("checks at the end of the transaction that a round and an option have their meal (written by hand: a new `db:generate` loses it)", async () => {
    const rows = await db`select conname, condeferrable, condeferred from pg_constraint
      where contype = 'f' and conrelid in ('meal_options'::regclass, 'meal_option_rounds'::regclass) and (condeferred or conname in ('meal_options_meal_id_meals_id_fk', 'meal_options_round_fk', 'meal_option_rounds_meal_id_meals_id_fk'))
      order by conname`;
    expect(rows.map((r) => ({ ...r }))).toEqual(
      ["meal_option_rounds_meal_id_meals_id_fk", "meal_options_meal_id_meals_id_fk", "meal_options_round_fk"].map((conname) => ({ conname, condeferrable: true, condeferred: true })),
    );
  });

  it("keeps every row of before: the meals only gain a round of zero and no decision", async () => {
    for (const t of TABLES) {
      const after = await db.unsafe(`select * from ${t} order by id`);
      // Every pending migration ran: the empty columns of «meal-cooked» and «meal-leftovers» are there too.
      const added =
        t === "meals"
          ? { vote_round: 0, decided_at: null, decided_by_principal_id: null, decided_how: null, decided_version: null, cooked_at: null, cooked_by_principal_id: null, cooked_recipe_version_id: null, cook_count: 0, skipped_at: null, cooked_servings: null, leftovers_of_meal_id: null }
          : t === "calendars"
            ? { pantry_id: null, notice: null }
            : {};
      expect([t, after.map((r) => ({ ...r }))]).toEqual([t, before[t]!.map((r) => ({ ...r, ...added }))]);
    }
    expect(await db`select * from meal_options`).toHaveLength(0);
    expect(await db`select * from meal_option_rounds`).toHaveLength(0);
  });

  it("takes what the version before writes, without the new columns", async () => {
    const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title) values (${calendarId}, '2026-12-24', 'lunch', 0, 'free', 'da mamma') returning id, vote_round`;
    expect(m!.vote_round).toBe(0);
    await db`update meals set title = 'da zia', version = version + 1 where id = ${m!.id}`;
    await db`delete from meals where id = ${m!.id}`;
  });

  it("refuses the wrong shapes, and options go with the meal and lose the name with the account", async () => {
    await expect(db`insert into meals (calendar_id, date, slot, position, kind, title) values (${calendarId}, '2026-12-24', 'lunch', 0, 'undecided', 'Sushi')`).rejects.toThrow(/meals_undecided_shape/);
    await expect(db`update meals set decided_at = now() where id = ${mealId}`).rejects.toThrow(/meals_decided_together/);
    const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title, vote_round) values (${calendarId}, '2026-12-24', 'lunch', 0, 'undecided', 'Da decidere', 1) returning id`;
    const id = m!.id as string;
    const option = (title: string, position = 0, wasMeal = false) => db`insert into meal_options (meal_id, round, position, kind, title, dedupe_key, was_meal, proposed_by_principal_id) values (${id}, 1, ${position}, 'free', ${title}, ${`t:${title}`}, ${wasMeal}, ${anna}) returning id`;
    // An option belongs to a round that exists.
    await expect(option("sushi")).rejects.toThrow(/meal_options_round_fk/);
    await db`insert into meal_option_rounds (meal_id, round) values (${id}, 1)`;
    const [first] = await option("sushi", 0, true);
    await expect(option("sushi", 1)).rejects.toThrow(/meal_options_open_uq/);
    await expect(option("pizza", 1, true)).rejects.toThrow(/meal_options_was_meal_uq/);
    await expect(db`update meal_options set status = 'withdrawn' where id = ${first!.id}`).rejects.toThrow(/meal_options_closed/);
    await db`update meal_options set status = 'withdrawn', closed_at = now(), withdrawn_by_principal_id = ${anna} where id = ${first!.id}`;
    // Withdrawn, the same text can be proposed again.
    await option("sushi", 1);
    await expect(db`update meal_option_rounds set closed_at = now() where meal_id = ${id}`).rejects.toThrow(/meal_option_rounds_closed/);
    await db`update meals set created_by_principal_id = null, updated_by_principal_id = null`;
    await db`delete from principals where id = ${anna}`;
    expect(await db`select proposed_by_principal_id as p, withdrawn_by_principal_id as w from meal_options`).toEqual([
      { p: null, w: null },
      { p: null, w: null },
    ]);
    await db`delete from meals where id = ${id}`;
    expect(await db`select * from meal_options`).toHaveLength(0);
    expect(await db`select * from meal_option_rounds`).toHaveLength(0);
  });
});
