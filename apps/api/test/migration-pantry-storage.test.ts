import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0027 (`pantry-storage-expiry`, docs/algoritmi/frigo.md §A.1, §A.7) on a database
 * stopped at 0026 with existing pantry lots:
 * - every pre-existing lot stays intact, with nullable new columns defaulting to null;
 * - no constraint binds `expires_on` and `expiry_source`, so a rollback to the previous release
 *   writing `expires_on` without `expiry_source` keeps working;
 * - `package_quantity` must be positive when present.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
let pantryId: string;
let ingredientId: string;
let existingLotId: string;
let beforeLots: readonly unknown[];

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
  journal.entries = journal.entries.filter((e) => e.idx <= 26);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [owner] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  const [pantry] = await db`insert into pantries (owner_principal_id, created_by_principal_id, name) values (${owner!.id}, ${owner!.id}, 'Casa') returning id`;
  pantryId = pantry!.id as string;
  const [ing] = await db`insert into ingredients (key, canonical_name, base_dimension) values ('latte-test', 'latte test', 'volume') returning id`;
  ingredientId = ing!.id as string;
  const [lot1] = await db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit, expires_on, note)
    values (${pantryId}, ${ingredientId}, 'known', '1', 'l', '2026-12-25', 'Intero') returning id`;
  existingLotId = lot1!.id as string;
  await db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state)
    values (${pantryId}, ${ingredientId}, 'present_unknown')`;

  beforeLots = await db`select id, pantry_id, ingredient_id, quantity_state, quantity, unit, expires_on, note, version from pantry_lots order by id`;

  // Deploy: apply 0027.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0027: pantry storage, opened_on, expiry_source, package_quantity", () => {
  it("keeps every pre-existing lot intact with null new columns", async () => {
    const afterBase = await db`select id, pantry_id, ingredient_id, quantity_state, quantity, unit, expires_on, note, version from pantry_lots order by id`;
    expect(afterBase).toEqual(beforeLots);

    const [lot] = await db`select storage, opened_on, expiry_source, package_quantity from pantry_lots where id = ${existingLotId}`;
    expect(lot).toEqual({ storage: null, opened_on: null, expiry_source: null, package_quantity: null });
  });

  it("allows rollback writes (expires_on without expiry_source) and enforces positive package_quantity", async () => {
    // Previous release writes expires_on without knowing expiry_source (frigo.md A.1, A.7).
    const [legacy] = await db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit, expires_on)
      values (${pantryId}, ${ingredientId}, 'known', '500', 'ml', '2026-12-30') returning id, expires_on, expiry_source`;
    expect(legacy!.expiry_source).toBeNull();

    // New columns accept valid enum values and positive package_quantity.
    const [modern] = await db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit, storage, opened_on, expires_on, expiry_source, package_quantity)
      values (${pantryId}, ${ingredientId}, 'known', '2', 'l', 'fridge', '2026-12-21', '2026-12-24', 'suggested', '1')
      returning storage, expiry_source, package_quantity`;
    expect(modern).toMatchObject({ storage: "fridge", expiry_source: "suggested" });

    // Non-positive package_quantity is rejected.
    await expect(
      db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit, package_quantity)
         values (${pantryId}, ${ingredientId}, 'known', '2', 'l', '0')`,
    ).rejects.toThrow(/pantry_lots_pkg_qty_pos/);
  });
});
