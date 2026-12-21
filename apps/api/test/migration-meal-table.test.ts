import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration «meal-table» (docs/algoritmi/calendario.md §14, step 3: `meal_absences` and
 * `meal_guests`) on a database stopped just before it, with a synthetic house, its calendar and
 * a meal: every row of before is still there and the same, nobody is absent and nobody is a
 * guest until someone says so, and the new rows go away with the meal, the member or the
 * account as A.1 says. The number is found by name, so renumbering at merge doesn't break it.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals"] as const;
const before: Record<string, unknown[]> = {};
let owner: string;
let houseId: string;
let memberId: string;
let mealId: string;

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
  const step = journal.entries.find((e) => e.tag.endsWith("_meal-table"))!;
  journal.entries = journal.entries.filter((e) => e.idx < step.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [p] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  owner = p!.id as string;
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Milano', ${owner}) returning id`;
  houseId = house!.id as string;
  const [member] = await db`insert into house_members (house_id, principal_id, display_name, role) values (${houseId}, ${owner}, 'Bianca', 'admin') returning id`;
  memberId = member!.id as string;
  const [cal] = await db`select id from calendars where house_id = ${houseId}`;
  const [meal] = await db`insert into meals (calendar_id, date, slot, position, kind, title, created_by_principal_id)
    values (${cal!.id}, '2026-12-23', 'dinner', 0, 'free', 'pizza fuori', ${owner}) returning id`;
  mealId = meal!.id as string;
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

describe("migration meal-table: «Non ci sono» and guests", () => {
  it("keeps every row of before, unchanged, with everyone at the table and no guests", async () => {
    // Columns that later migrations add don't count: every row and value of before does.
    for (const t of TABLES) expect([t, [...(await db.unsafe(`select * from ${t} order by id`))]]).toMatchObject([t, [...before[t]!]]);
    expect(await db`select * from meal_absences`).toHaveLength(0);
    expect(await db`select * from meal_guests`).toHaveLength(0);
  });

  it("keeps one absence per meal and member, gone with the member; guests go with the meal, and lose their writer with the account", async () => {
    await db`insert into meal_absences (meal_id, house_member_id, set_by_principal_id) values (${mealId}, ${memberId}, ${owner})`;
    await expect(db`insert into meal_absences (meal_id, house_member_id) values (${mealId}, ${memberId})`).rejects.toThrow(/meal_absences_meal_id_house_member_id_pk/);
    await db`insert into meal_guests (meal_id, name, needs, written_by_principal_id) values (${mealId}, 'Luca', ${db.json({ allergens: ["glutine"], avoidedIngredients: [] })}, ${owner})`;
    await expect(db`insert into meal_guests (meal_id, name) values (${mealId}, ${"x".repeat(41)})`).rejects.toThrow(/meal_guests_name_len/);
    await expect(db`insert into meal_guests (meal_id, name) values (${mealId}, '')`).rejects.toThrow(/meal_guests_name_len/);
    // Deleting the account: the member row goes, the absence with it; the guest stays without a writer.
    await db`delete from principals where id = ${owner}`;
    expect(await db`select * from meal_absences`).toHaveLength(0);
    expect(await db`select name, written_by_principal_id from meal_guests`).toEqual([{ name: "Luca", written_by_principal_id: null }]);
    await db`delete from meals where id = ${mealId}`;
    expect(await db`select * from meal_guests`).toHaveLength(0);
    await db`delete from houses where id = ${houseId}`;
  });
});
