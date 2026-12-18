import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0008 (docs/decisions.md, 18/12/2026) on a database that already has private
 * imports: the first saved copy of each source page becomes public, later copies stay private
 * to their owners, own recipes are untouched. It runs on a database migrated up to 0007, like
 * production before the deploy, so the enum change is tested outside the transaction that
 * created the type.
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
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;

  // The migrations as they were before 0008.
  oldFolder = mkdtempSync(join(tmpdir(), "bohfame-migrations-"));
  cpSync(MIGRATIONS_FOLDER, oldFolder, { recursive: true });
  const journalPath = join(oldFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((e) => e.idx <= 7);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url.toString(), oldFolder);

  db = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await db`insert into recipe_sources (key, name, allowed_hosts, status, permissions, limits) values
    ('own', 'Ricette inserite a mano', '{}', 'enabled', '{}'::jsonb, '{}'::jsonb),
    ('giallozafferano', 'GialloZafferano', '{}', 'enabled', '{}'::jsonb, '{}'::jsonb),
    ('tiktok', 'TikTok', '{}', 'enabled', '{}'::jsonb, '{}'::jsonb)`;
  const [p1, p2] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01'), ('account', '2099-01-01') returning id`;
  const src = async (key: string) => (await db`select id from recipe_sources where key = ${key}`)[0]!.id as string;
  const [gz, tiktok, own] = [await src("giallozafferano"), await src("tiktok"), await src("own")];
  const recipe = (slug: string, owner: string, source: string, url: string | null, createdAt: string) =>
    db`insert into recipes (owner_principal_id, visibility, source_id, canonical_url, slug, status, created_at)
       values (${owner}, 'private', ${source}, ${url}, ${slug}, 'ready', ${createdAt})`;
  await recipe("prima-copia", p1!.id, gz, "https://ricette.giallozafferano.it/Uno.html", "2026-12-16T10:00:00Z");
  await recipe("seconda-copia", p2!.id, gz, "https://ricette.giallozafferano.it/Uno.html", "2026-12-17T10:00:00Z");
  await recipe("solo-sua", p2!.id, gz, "https://ricette.giallozafferano.it/Due.html", "2026-12-17T11:00:00Z");
  await recipe("video", p1!.id, tiktok, "https://www.tiktok.com/@finta/video/7300000000000000001", "2026-12-17T12:00:00Z");
  await recipe("mia", p1!.id, own, null, "2026-12-17T13:00:00Z");

  // Deploy: everything up to now.
  await runMigrations(url.toString());
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0008: public recipes", () => {
  it("makes the first copy of each imported page public and leaves the rest private", async () => {
    const rows = await db`select slug, visibility from recipes order by slug`;
    expect(Object.fromEntries(rows.map((r) => [r.slug, r.visibility]))).toEqual({
      "prima-copia": "public",
      "seconda-copia": "private",
      "solo-sua": "public",
      video: "public",
      mia: "private",
    });
  });

  it("allows one public recipe per source page from now on", async () => {
    const [second] = await db`select id from recipes where slug = 'seconda-copia'`;
    await expect(db`update recipes set visibility = 'public' where id = ${second!.id}`).rejects.toThrow(/recipes_public_url_uq/);
  });

  it("keeps the owner rule: only the curated catalog has no owner", async () => {
    const [mine] = await db`select id from recipes where slug = 'mia'`;
    await expect(db`update recipes set owner_principal_id = null where id = ${mine!.id}`).rejects.toThrow(/recipes_owner_visibility/);
  });
});
