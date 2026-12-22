import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration «meal-wheel» (docs/algoritmi/calendario-proposte.md §14 4c, A.1) on a database stopped
 * right before it, with what step 4b writes: a synthetic house meal to be decided, with votes, and
 * one decided. Every row is still there and the same, what the version before writes and deletes
 * still goes with a draw there (A.9), and a draw keeps its shape.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;
const TABLES = ["principals", "houses", "house_members", "calendars", "meals", "meal_option_rounds", "meal_options", "meal_option_votes"] as const;
const rowsOf = (t: (typeof TABLES)[number]) => db.unsafe(`select * from ${t} order by ${t === "meal_option_rounds" ? "meal_id, round" : t === "meal_option_votes" ? "option_id, house_member_id" : "id"}`);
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
  const own = journal.entries.find((e) => e.tag.endsWith("_meal-wheel"))!;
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
  await db`insert into meal_option_rounds (meal_id, round, opened_by_principal_id, close_rule) values (${open}, 1, ${anna}, 'manual')`;
  const [o] = await db`insert into meal_options (meal_id, round, position, kind, title, dedupe_key, proposed_by_principal_id) values (${open}, 1, 0, 'free', 'Sushi', 't:sushi', ${anna}) returning id`;
  option = o!.id as string;
  await db`insert into meal_option_votes (option_id, house_member_id) values (${option}, ${annaMember}), (${option}, ${brunoMember})`;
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

const SLICES = [{ optionId: "a", kind: "free", title: "Sushi", recipeId: null }, { optionId: "b", kind: "free", title: "Pizza", recipeId: null }];
const draw = (over: Partial<{ seq: number; scope: string; entries: unknown; winner: number; automatic: boolean; by: string | null }> = {}) => {
  const d = { seq: 1, scope: "all", entries: SLICES, winner: 0, automatic: false, by: null, ...over };
  return db`insert into meal_wheel_draws (meal_id, round, seq, scope, entries, winner_index, automatic, drawn_by_principal_id) values (${open}, 1, ${d.seq}, ${d.scope}, ${db.json(d.entries as never)}, ${d.winner}, ${d.automatic}, ${d.by})`;
};

describe("migration «meal-wheel»", () => {
  it("keeps every row of before, and no meal has been spun", async () => {
    // Only what this migration touches: a later one may add columns of its own.
    for (const t of TABLES) expect([t, await rowsOf(t)]).toEqual([t, before[t]!.map((r) => expect.objectContaining(r))]);
    expect(await db`select * from meal_wheel_draws`).toHaveLength(0);
  });

  it("refuses a draw that can't be: one slice, a winner that isn't there, a scope nobody knows, a name on an automatic one, the same number twice", async () => {
    await expect(draw({ entries: SLICES.slice(1) })).rejects.toThrow(/meal_wheel_draws_entries/);
    await expect(draw({ winner: 2 })).rejects.toThrow(/meal_wheel_draws_winner/);
    await expect(draw({ scope: "some" })).rejects.toThrow(/meal_wheel_draws_scope/);
    await expect(draw({ automatic: true, by: anna })).rejects.toThrow(/meal_wheel_draws_automatic/);
    await draw({ by: bruno });
    await expect(draw()).rejects.toThrow(/meal_wheel_draws_seq_uq/);
  });

  it("with a draw there, takes what the version before writes: «Annulla» of a decision of the wheel, another by hand", async () => {
    await db`update meal_option_rounds set closed_at = now(), decided_how = 'wheel', chosen_option_id = ${option}, decision_snapshot = '{}' where meal_id = ${open}`;
    await db`update meal_option_rounds set closed_at = null, decided_how = null, chosen_option_id = null, decision_snapshot = null, undone_at = now() where meal_id = ${open}`;
    await db`update meal_option_rounds set closed_at = now(), decided_how = 'vote', chosen_option_id = ${option}, decision_snapshot = '{}' where meal_id = ${open}`;
    expect(await db`select undone_at from meal_wheel_draws`).toEqual([{ undone_at: null }]);
  });

  it("who spun goes with the account and the draw stays; the draw goes with its meal", async () => {
    await db`delete from principals where id = ${bruno}`;
    expect(await db`select drawn_by_principal_id as by, winner_index as w from meal_wheel_draws`).toEqual([{ by: null, w: 0 }]);
    await db`delete from meals where id = ${open}`;
    expect(await db`select * from meal_wheel_draws`).toHaveLength(0);
  });
});
