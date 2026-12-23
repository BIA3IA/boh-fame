import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The migration `two-stores` (docs/algoritmi/spesa.md §11, step 5) on a database stopped just before
 * it, with synthetic rows: a shop already chosen gets its position from the freshest cached area that
 * has it, and one that is in none, or was written by hand, stays without.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;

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
  const own = journal.entries.find((e) => e.tag.endsWith("_two-stores"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  await db`insert into stores (name, osm_id) values ('Vicino', 'node/1'), ('Sparito', 'node/2'), ('A mano', null)`;
  const area = (key: string, kind: string, payload: unknown, fetched: string) =>
    db`insert into place_cache (key, kind, payload, fetched_at, expires_at) values (${key}, ${kind}, ${db.json(payload as postgres.JSONValue)}, ${fetched}, '2099-01-01')`;
  await area("a", "overpass", [{ osmId: "node/1", lat: 44, lon: 8 }], "2026-12-01");
  await area("b", "overpass", [{ osmId: "node/1", lat: 45.5, lon: 9.25 }, { osmId: "node/3", lat: 1, lon: 1 }], "2026-12-20");
  await area("c", "overpass", [], "2026-12-21");
  await area("d", "nominatim", { places: [], precise: false }, "2026-12-21");
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration two-stores", () => {
  it("gives the shops already chosen their position, where it is known", async () => {
    const rows = await db`select name, latitude, longitude from stores where name in ('Vicino', 'Sparito', 'A mano') order by name`;
    expect(rows.map((r) => [r.name, r.latitude, r.longitude])).toEqual([["A mano", null, null], ["Sparito", null, null], ["Vicino", 45.5, 9.25]]);
  });

  it("the version of before still writes a shop; half a position is refused", async () => {
    await db`insert into stores (name) values ('Nuovo')`;
    await expect(db`insert into stores (name, latitude) values ('Mezzo', 45)`).rejects.toThrow(/stores_position/);
  });
});
