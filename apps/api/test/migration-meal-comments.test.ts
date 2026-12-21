import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0026 (docs/algoritmi/calendario.md §14, step 4: `meal_comments` and
 * `meal_comment_reads`) on a database stopped at 0025 with a synthetic house, two members and a
 * house meal: every row of before is still there and the same, and the new tables keep their
 * shapes (A.1): a member's comments go with the membership (the account), a line of the system
 * stays without a name, and everything goes with the meal.
 */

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
  journal.entries = journal.entries.filter((e) => e.idx <= 25);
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

  // Deploy: everything up to now.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0026: comments on the meals", () => {
  it("keeps every row of before, unchanged, and starts with no comments", async () => {
    // Columns that later migrations add don't count: every row and value of before does.
    for (const t of TABLES) expect([t, [...(await db.unsafe(`select * from ${t} order by id`))]]).toMatchObject([t, [...before[t]!]]);
    expect(await db`select * from meal_comments`).toHaveLength(0);
    expect(await db`select * from meal_comment_reads`).toHaveLength(0);
  });

  it("refuses comments of the wrong shape", async () => {
    // A text needs an author and a body of 1–500 characters; a line of the system has neither.
    await expect(db`insert into meal_comments (meal_id, kind, body) values (${mealId}, 'text', 'ciao')`).rejects.toThrow(/meal_comments_text_shape/);
    await expect(db`insert into meal_comments (meal_id, kind, author_member_id) values (${mealId}, 'text', ${bianca})`).rejects.toThrow(/meal_comments_text_shape/);
    await expect(db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${bianca}, ${"x".repeat(501)})`).rejects.toThrow(/meal_comments_body_len/);
    await expect(db`insert into meal_comments (meal_id, kind, actor_member_id, body) values (${mealId}, 'moved', ${bianca}, 'no')`).rejects.toThrow(/meal_comments_system_shape/);
    // Taken away and past its 24 hours, a text has no body left: that's allowed.
    await db`insert into meal_comments (meal_id, kind, author_member_id, body, removed_at) values (${mealId}, 'text', ${giulia}, null, now())`;
    await db`delete from meal_comments`;
  });

  it("deletes a member's comments with the membership, keeps the lines of the system nameless, and goes with the meal", async () => {
    await db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${giulia}, 'Compro io il guanciale')`;
    await db`insert into meal_comments (meal_id, kind, author_member_id, body) values (${mealId}, 'text', ${bianca}, 'Perfetto')`;
    await db`insert into meal_comments (meal_id, kind, actor_member_id, payload) values (${mealId}, 'moved', ${giulia}, '{"from":{"date":"2026-12-23","slot":"dinner"},"to":{"date":"2026-12-24","slot":"dinner"},"tableReset":false}'::jsonb)`;
    await db`insert into meal_comment_reads (meal_id, house_member_id, seen_at) values (${mealId}, ${giulia}, now())`;
    // Deleting Giulia's account deletes her membership (house_members → principals CASCADE).
    await db`delete from house_members where id = ${giulia}`;
    expect(await db`select kind, body, actor_member_id from meal_comments order by created_at`).toEqual([
      { kind: "text", body: "Perfetto", actor_member_id: null },
      { kind: "moved", body: null, actor_member_id: null },
    ]);
    expect(await db`select * from meal_comment_reads`).toHaveLength(0);
    await db`delete from meals where id = ${mealId}`;
    expect(await db`select * from meal_comments`).toHaveLength(0);
  });
});
