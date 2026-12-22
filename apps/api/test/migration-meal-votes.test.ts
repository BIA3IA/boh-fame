import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration «meal-votes» (docs/algoritmi/calendario-proposte.md §14 4b, A.1) on a database stopped
 * right before it, with what step 4a writes: a synthetic house meal to be decided and one decided.
 * Every row is still there and the same, what the version before writes still goes in, and the new
 * table and the deadline keep their shapes.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals", "meal_option_rounds", "meal_options"] as const;
const rowsOf = (t: (typeof TABLES)[number]) => db.unsafe(`select * from ${t} order by ${t === "meal_option_rounds" ? "meal_id, round" : "id"}`);
const before: Record<string, Record<string, unknown>[]> = {};
let anna: string;
let bruno: string;
let annaMember: string;
let brunoMember: string;
let open: string;
let decided: string;
let option: string;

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
  const own = journal.entries.find((e) => e.tag.endsWith("_meal-votes"))!;
  journal.entries = journal.entries.filter((e) => e.idx < own.idx);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const people = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01'), ('account', '2099-01-01') returning id`;
  [anna, bruno] = people.map((p) => p.id as string) as [string, string];
  const [house] = await db`insert into houses (name, created_by_principal_id) values ('Casa Prova', ${anna}) returning id`;
  const members = await db`insert into house_members (house_id, principal_id, display_name, role) values (${house!.id}, ${anna}, 'Anna', 'admin'), (${house!.id}, ${bruno}, 'Bruno', 'member') returning id`;
  [annaMember, brunoMember] = members.map((m) => m.id as string) as [string, string];
  const [cal] = await db`select id from calendars where house_id = ${house!.id}`;
  const [m] = await db`insert into meals (calendar_id, date, slot, position, kind, title, vote_round) values (${cal!.id}, '2026-12-23', 'dinner', 0, 'undecided', 'Da decidere', 1) returning id`;
  open = m!.id as string;
  await db`insert into meal_option_rounds (meal_id, round, opened_by_principal_id) values (${open}, 1, ${anna})`;
  const [o] = await db`insert into meal_options (meal_id, round, position, kind, title, dedupe_key, proposed_by_principal_id) values (${open}, 1, 0, 'free', 'Sushi', 't:sushi', ${anna}) returning id`;
  option = o!.id as string;
  const [d] = await db`insert into meals (calendar_id, date, slot, position, kind, title, vote_round, decided_at, decided_how, decided_version) values (${cal!.id}, '2026-12-23', 'lunch', 0, 'free', 'Pizza', 1, now(), 'chosen', 1) returning id`;
  decided = d!.id as string;
  await db`insert into meal_option_rounds (meal_id, round, closed_at, decided_how, decision_snapshot) values (${decided}, 1, now(), 'chosen', '{"servings": null, "servingsFollowTable": false}')`;
  for (const t of TABLES) before[t] = await rowsOf(t);

  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration «meal-votes»", () => {
  it("keeps every row of before: a round only gains an empty deadline, and nobody has voted", async () => {
    for (const t of TABLES) {
      const added = t === "meal_option_rounds" ? { close_rule: null, closes_at: null } : {};
      // Only what this migration touches: a later one may add columns of its own.
      expect([t, await rowsOf(t)]).toEqual([t, before[t]!.map((r) => expect.objectContaining({ ...r, ...added }))]);
    }
    expect(await db`select * from meal_option_votes`).toHaveLength(0);
  });

  it("takes what the version before writes: a round, a decision and its «Annulla», with a deadline there", async () => {
    await db`update meal_option_rounds set close_rule = 'evening_before', closes_at = '2026-12-22T19:00:00Z' where meal_id = ${open}`;
    await db`update meal_option_rounds set closed_at = now(), decided_how = 'chosen', chosen_option_id = ${option}, decision_snapshot = '{}' where meal_id = ${open}`;
    await db`update meal_option_rounds set closed_at = null, decided_how = null, chosen_option_id = null, decision_snapshot = null, undone_at = now() where meal_id = ${open}`;
    await db`insert into meal_option_rounds (meal_id, round) values (${decided}, 2)`;
    expect(await db`select close_rule, closes_at from meal_option_rounds where meal_id = ${open}`).toEqual([{ close_rule: "evening_before", closes_at: new Date("2026-12-22T19:00:00Z") }]);
  });

  it("refuses a time without its rule, a rule without its time and a second «Mi va»", async () => {
    for (const [rule, at] of [["evening_before", null], ["manual", "2026-12-22T19:00:00Z"], [null, "2026-12-22T19:00:00Z"]] as const) {
      await expect(db`update meal_option_rounds set close_rule = ${rule}, closes_at = ${at} where meal_id = ${open}`).rejects.toThrow(/meal_option_rounds_deadline/);
    }
    await db`insert into meal_option_votes (option_id, house_member_id) values (${option}, ${annaMember}), (${option}, ${brunoMember})`;
    await expect(db`insert into meal_option_votes (option_id, house_member_id) values (${option}, ${annaMember})`).rejects.toThrow(/meal_option_votes_option_id_house_member_id_pk/);
  });

  it("a vote goes with the account and with the option", async () => {
    await db`delete from principals where id = ${bruno}`;
    expect(await db`select house_member_id as m from meal_option_votes`).toEqual([{ m: annaMember }]);
    await db`delete from meals where id = ${open}`;
    expect(await db`select * from meal_option_votes`).toHaveLength(0);
  });
});
