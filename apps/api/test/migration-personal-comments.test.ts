import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Upgrade from 0026 with existing house comments/reads; previous release SQL stays usable. */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals"] as const;
const before: Record<string, unknown[]> = {};
let bianca: string;
let giulia: string;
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
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((e) => e.idx <= 27);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [a] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  const [b] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Milano', ${a!.id}) returning id`;
  const [m1] = await db`insert into house_members (house_id, principal_id, display_name, role) values (${house!.id}, ${a!.id}, 'Bianca', 'admin') returning id`;
  const [m2] = await db`insert into house_members (house_id, principal_id, display_name) values (${house!.id}, ${b!.id}, 'Giulia') returning id`;
  bianca = m1!.id as string;
  giulia = m2!.id as string;
  const [cal] = await db`select id from calendars where house_id = ${house!.id}`;
  const [meal] = await db`insert into meals (calendar_id, date, slot, position, kind, title, created_by_principal_id)
    values (${cal!.id}, '2026-12-23', 'dinner', 0, 'free', 'pizza fuori', ${a!.id}) returning id`;
  mealId = meal!.id as string;
  for (const t of TABLES) before[t] = await db.unsafe(`select * from ${t} order by id`);

  await db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${bianca}, 'prima')`;
  await db`insert into meal_comment_reads (meal_id, house_member_id, seen_at) values (${mealId}, ${bianca}, '2026-12-21')`;
  // Deploy: everything up to now.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("0028 personal comments: old SQL on the expanded schema", () => {
  it("keeps existing rows and accepts the previous house insert, list and read upsert", async () => {
    // Columns that later migrations add don't count: every row and value of before does.
    for (const t of TABLES) expect([t, [...(await db.unsafe(`select * from ${t} order by id`))]]).toMatchObject([t, [...before[t]!]]);
    const [inserted] = await db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${giulia}, 'dopo') returning id`;
    await db`insert into meal_comment_reads (meal_id, house_member_id, seen_at) values (${mealId}, ${bianca}, '2026-12-22')
      on conflict (meal_id, house_member_id) do update set seen_at = greatest(meal_comment_reads.seen_at, excluded.seen_at)`;
    const rows = await db`select mc.id, mc.body, author.display_name from meal_comments mc
      left join house_members author on author.id = mc.author_member_id
      where mc.meal_id = ${mealId} and mc.deleted_at is null order by mc.created_at, mc.id`;
    expect(rows.map(r => r.body)).toEqual(['prima', 'dopo']);
    expect(rows[1]!.id).toBe(inserted!.id);
    expect((await db`select seen_at from meal_comment_reads where meal_id = ${mealId} and house_member_id = ${bianca}`)[0]!.seen_at.toISOString()).toBe('2026-12-22T00:00:00.000Z');
  });

  it("old export ignores personal rows, old cleanup purges deleted text, and account cascade removes the rest", async () => {
    const [principal] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
    const [cal] = await db`select id from calendars where owner_principal_id = ${principal!.id}`;
    const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title) values (${cal!.id}, '2026-12-23', 'dinner', 0, 'free', 'appunto') returning id`;
    await db`insert into meal_comments (meal_id, kind, author_principal_id, body) values (${m!.id}, 'text', ${principal!.id}, 'privato')`;
    await db`insert into meal_comments (meal_id, kind, author_principal_id, body, deleted_at) values (${m!.id}, 'text', ${principal!.id}, 'eliminato', now() - interval '25 hours')`;
    await db`insert into meal_comment_reads (meal_id, principal_id, seen_at) values (${m!.id}, ${principal!.id}, now())`;
    await expect(db`insert into meal_comment_reads (meal_id, principal_id, seen_at) values (${m!.id}, ${principal!.id}, now())`).rejects.toThrow(/meal_comment_reads_principal_uq/);
    await expect(db`insert into meal_comment_reads (meal_id, house_member_id, principal_id, seen_at) values (${m!.id}, ${bianca}, ${principal!.id}, now())`).rejects.toThrow(/meal_comment_reads_reader/);
    await expect(db`insert into meal_comments (meal_id, kind, author_member_id, author_principal_id, body) values (${m!.id}, 'text', ${bianca}, ${principal!.id}, 'due autori')`).rejects.toThrow(/meal_comments_text_shape/);
    // Bianca has a private note too: the previous export must not mistake it for a house comment.
    const [own] = await db`select c.id from calendars c join house_members hm on hm.principal_id = c.owner_principal_id where hm.id = ${bianca}`;
    const [ownMeal] = await db`insert into meals (calendar_id, date, slot, position, kind, title) values (${own!.id}, '2026-12-23', 'dinner', 0, 'free', 'mio') returning id`;
    await db`insert into meal_comments (meal_id, kind, author_principal_id, body) select ${ownMeal!.id}, 'text', principal_id, 'privato di Bianca' from house_members where id = ${bianca}`;
    // Previous exportComments filters both the house and member author.
    expect(await db`select mc.body from meal_comments mc join meals m on m.id = mc.meal_id join calendars c on c.id = m.calendar_id
      where c.house_id = (select house_id from house_members where id = ${bianca}) and mc.author_member_id = ${bianca} and mc.deleted_at is null`).toHaveLength(1);
    // Previous nightly cleanup doesn't depend on author columns.
    await db`delete from meal_comments where deleted_at is not null and deleted_at < now() - interval '1 day'`;
    expect((await db`select body from meal_comments where meal_id = ${m!.id}`).map(r => r.body)).toEqual(['privato']);
    // The author's key alone cascades, on a meal that isn't theirs and so stays.
    await db`insert into meal_comments (meal_id, kind, author_principal_id, body) values (${ownMeal!.id}, 'text', ${principal!.id}, 'solo la chiave')`;
    await db`delete from principals where id = ${principal!.id}`;
    expect((await db`select body from meal_comments where meal_id = ${ownMeal!.id}`).map((r) => r.body)).toEqual(["privato di Bianca"]);
    expect(await db`select id from meal_comments where meal_id = ${m!.id}`).toHaveLength(0);
    expect(await db`select meal_id from meal_comment_reads where meal_id = ${m!.id}`).toHaveLength(0);
  });
});
