import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0021 (docs/algoritmi/calendario.md §14, step 2: `house_recipe_shares`) on a database
 * stopped at 0020 with a synthetic house, its calendar with a meal, a personal calendar and a
 * private recipe: every row of before is still there and the same, nothing is shared until
 * someone shares it, and the new table keeps one share per house and recipe and goes away with
 * the house, the recipe or the membership of who shared it.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals", "recipes", "recipe_versions"] as const;
const before: Record<string, unknown[]> = {};
let owner: string;
let houseId: string;
let memberId: string;
let recipeId: string;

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
  journal.entries = journal.entries.filter((e) => e.idx <= 20);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [p] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  owner = p!.id as string;
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Milano', ${owner}) returning id`;
  houseId = house!.id as string;
  const [member] = await db`insert into house_members (house_id, principal_id, display_name, role) values (${houseId}, ${owner}, 'Bianca', 'admin') returning id`;
  memberId = member!.id as string;
  const [src] = await db`insert into recipe_sources (key, name, allowed_hosts, status, permissions, limits)
    values ('own', 'Ricette inserite a mano', '{}', 'enabled', '{}'::jsonb, '{}'::jsonb) returning id`;
  const [recipe] = await db`insert into recipes (owner_principal_id, visibility, source_id, slug, status) values (${owner}, 'private', ${src!.id}, 'panettone', 'ready') returning id`;
  recipeId = recipe!.id as string;
  await db`insert into recipe_versions (recipe_id, revision, title, yield_kind, content_hash) values (${recipeId}, 1, 'Panettone farcito', 'unknown', 'h')`;
  // The calendars come from the 0018 triggers.
  const [cal] = await db`select id from calendars where house_id = ${houseId}`;
  await db`insert into meals (calendar_id, date, slot, position, kind, recipe_id, title, servings, created_by_principal_id)
    values (${cal!.id}, '2026-12-27', 'dessert', 0, 'recipe', ${recipeId}, 'Panettone farcito', 2, ${owner})`;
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

describe("migration 0021: recipes shared with a house", () => {
  it("keeps every row of before, unchanged, and shares nothing by itself", async () => {
    // Columns that later migrations add don't count: every row and value of before does.
    for (const t of TABLES) expect([t, [...(await db.unsafe(`select * from ${t} order by id`))]]).toMatchObject([t, [...before[t]!]]);
    expect(await db`select * from house_recipe_shares`).toHaveLength(0);
  });

  it("keeps one share per house and recipe, gone with the membership, the recipe or the house", async () => {
    await db`insert into house_recipe_shares (house_id, recipe_id, shared_by_member_id) values (${houseId}, ${recipeId}, ${memberId})`;
    await expect(db`insert into house_recipe_shares (house_id, recipe_id, shared_by_member_id) values (${houseId}, ${recipeId}, ${memberId})`).rejects.toThrow(/house_recipe_shares_house_id_recipe_id_pk/);
    // Deleting the account deletes the membership, and the share with it.
    await db`delete from house_members where id = ${memberId}`;
    expect(await db`select * from house_recipe_shares`).toHaveLength(0);
    const [again] = await db`insert into house_members (house_id, principal_id, display_name, role) values (${houseId}, ${owner}, 'Bianca', 'admin') returning id`;
    await db`insert into house_recipe_shares (house_id, recipe_id, shared_by_member_id) values (${houseId}, ${recipeId}, ${again!.id})`;
    await db`delete from recipes where id = ${recipeId}`;
    expect(await db`select * from house_recipe_shares`).toHaveLength(0);
    // The meal keeps its saved title without the recipe.
    expect(await db`select title, recipe_id from meals`).toEqual([{ title: "Panettone farcito", recipe_id: null }]);
    await db`delete from houses where id = ${houseId}`;
    expect(await db`select * from calendars where house_id = ${houseId}`).toHaveLength(0);
  });
});
