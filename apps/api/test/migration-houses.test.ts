import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { Client, ORIGIN } from "./harness.ts";

/**
 * Migration 0013 (docs/algoritmi/condivisione.md §9) on a database stopped at
 * 0012 with synthetic pantries, lists and an open room with its link: nothing
 * changes owner, every row is still there, the old room link still lets two
 * different people in, and running the backfill again changes nothing.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let url: string;
let oldFolder: string;
const roomToken = randomBytes(24).toString("base64url");
const before: Record<string, number> = {};

const TABLES = ["pantries", "pantry_lots", "shopping_lists", "shopping_items", "rooms", "room_members", "room_invites"] as const;

beforeAll(async () => {
  if (!adminUrl) throw new Error("TEST_DATABASE_URL non impostata");
  name = `bohfame_test_${randomBytes(6).toString("hex")}`;
  admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  url = u.toString();

  oldFolder = mkdtempSync(join(tmpdir(), "bohfame-migrations-"));
  cpSync(MIGRATIONS_FOLDER, oldFolder, { recursive: true });
  const journalPath = join(oldFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ idx: number }> };
  journal.entries = journal.entries.filter((e) => e.idx <= 12);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [p1, p2] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01'), ('account', '2099-01-01') returning id`;
  const [ing] = await db`insert into ingredients (key, canonical_name, base_dimension) values ('spaghetti', 'spaghetti', 'mass') returning id`;
  const [pantry] = await db`insert into pantries (owner_principal_id, name) values (${p1!.id}, 'Casa') returning id`;
  await db`insert into pantries (owner_principal_id, name) values (${p2!.id}, 'Altra')`;
  await db`insert into pantry_lots (pantry_id, ingredient_id, quantity_state) values (${pantry!.id}, ${ing!.id}, 'present_unknown')`;
  const [list] = await db`insert into shopping_lists (owner_principal_id, name, pantry_id) values (${p1!.id}, 'Spesa', ${pantry!.id}) returning id`;
  await db`insert into shopping_items (list_id, origin, name, checked, checked_at, version) values (${list!.id}, 'manual', 'Pane', true, now(), 3)`;
  const settings = { people: null, maxTotalMinutes: null, salesContextId: null, budget: null, representedGuestConstraints: { diet: null, excludedIngredientIds: [] } };
  const [room] = await db`insert into rooms (host_principal_id, name, settings, expires_at) values (${p2!.id}, 'Cena', ${db.json(settings)}, now() + interval '2 days') returning id`;
  await db`insert into room_members (room_id, principal_id, display_name, role) values (${room!.id}, ${p2!.id}, 'Host', 'host')`;
  await db`insert into shopping_lists (owner_principal_id, name, room_id) values (${p2!.id}, 'Spesa della stanza', ${room!.id})`;
  await db`insert into room_invites (room_id, token_hash, expires_at) values (${room!.id}, ${createHash("sha256").update(roomToken, "utf8").digest("hex")}, now() + interval '2 days')`;
  for (const t of TABLES) before[t] = Number((await db.unsafe(`select count(*)::int as n from ${t}`))[0]!.n);

  // Deploy: everything up to now.
  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0013: houses", () => {
  it("keeps every row, with the same owner and no house", async () => {
    for (const t of TABLES) expect([t, Number((await db.unsafe(`select count(*)::int as n from ${t}`))[0]!.n)]).toEqual([t, before[t]]);
    const pantries = await db`select owner_principal_id, house_id, created_by_principal_id from pantries`;
    for (const p of pantries) expect(p).toMatchObject({ house_id: null, created_by_principal_id: p.owner_principal_id });
    const lists = await db`select owner_principal_id, house_id, created_by_principal_id, room_id, pantry_id from shopping_lists`;
    for (const l of lists) expect(l).toMatchObject({ house_id: null, created_by_principal_id: l.owner_principal_id });
    expect(lists.filter((l) => l.pantry_id !== null)).toHaveLength(1);
    const [item] = await db`select i.checked, i.version, i.check_version, i.checked_by_principal_id, i.created_by_principal_id = l.owner_principal_id as added_by_owner from shopping_items i join shopping_lists l on l.id = i.list_id`;
    // Old ticks stay ticks, without a name; the row version is untouched; the owner added the manual row.
    expect(item).toEqual({ checked: true, version: 3, check_version: 0, checked_by_principal_id: null, added_by_owner: true });
  });

  it("gives room links the shared invite model without changing what they do", async () => {
    const [inv] = await db`select i.max_uses, i.uses, i.created_by_member_id, m.role from room_invites i left join room_members m on m.id = i.created_by_member_id`;
    expect(inv).toEqual({ max_uses: null, uses: 0, created_by_member_id: expect.any(String), role: "host" });
  });

  it("an old room link still lets two different people in", async () => {
    const { db: appDb, close } = createDb(url, { max: 2 });
    const config = loadConfig({ NODE_ENV: "test", APP_ORIGIN: ORIGIN, DATABASE_URL: url, LOG_LEVEL: "error", TRUST_PROXY: "true" });
    const app = createApp({ config, db: appDb });
    try {
      for (const displayName of ["Bea", "Carlo"]) {
        const c = new Client(app);
        await c.guest();
        expect((await c.req("POST", "/rooms/join", { token: roomToken, displayName })).status).toBe(200);
      }
      expect((await db`select uses from room_invites`)[0]!.uses).toBe(2);
    } finally {
      await close();
    }
  });

  it("the backfill can run again without changing anything", async () => {
    const sqlText = readFileSync(join(MIGRATIONS_FOLDER, "0013_houses.sql"), "utf8");
    const updates = sqlText
      .split("--> statement-breakpoint")
      .map((stmt) => stmt.replace(/^--.*$/gm, "").trim())
      .filter((stmt) => stmt.startsWith("UPDATE"));
    expect(updates).toHaveLength(4);
    for (const u of updates) expect((await db.unsafe(u)).count).toBe(0);
  });

  it("enforces exactly one owner and never a house list that is also a room's", async () => {
    const [p] = await db`select id, owner_principal_id from pantries limit 1`;
    await expect(db`update pantries set owner_principal_id = null where id = ${p!.id}`).rejects.toThrow(/pantries_one_owner/);
    const [house] = await db`insert into houses (name) values ('Casa') returning id`;
    await expect(db`update pantries set house_id = ${house!.id} where id = ${p!.id}`).rejects.toThrow(/pantries_one_owner/);
    const [roomList] = await db`select id from shopping_lists where room_id is not null`;
    await expect(db`update shopping_lists set owner_principal_id = null, house_id = ${house!.id} where id = ${roomList!.id}`).rejects.toThrow(/shopping_lists_house_or_room/);
  });
});
