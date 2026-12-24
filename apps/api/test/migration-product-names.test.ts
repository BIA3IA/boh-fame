import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER, runMigrations } from "@boh/db";
import { cleanProductText } from "@boh/domain";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0050 (docs/decisions.md, «Nomi dei prodotti leggibili»): on a database stopped at 0049
 * with synthetic products whose names came from a price list with HTML entities and the producer
 * written twice, every name and brand comes out as cleanProductText writes it, in `products` and in
 * the product copied into saved list rows. A clean name stays as it is, and a second run changes nothing.
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let oldFolder: string;

const DIRTY: Array<{ name: string; brand: string | null }> = [
  { name: "Pelosi S. &amp; C. s.r.l. Alloro in foglie 10 g Pelosi S. &amp; C. s.r.l.", brand: "Pelosi S. &amp; C. s.r.l." },
  { name: "Cannamela Rosmarino essiccato  20&nbsp;g cannamela", brand: "Cannamela" },
  { name: "Caff&#232; macinato &#x2013; moka &lt;classico&gt; &amp;amp;", brand: null },
  { name: "Coop Cooperativa latte Coop", brand: "Coop" },
  { name: "Pasta (Barilla) spaghetti n.5 500 g", brand: "Barilla" },
  { name: "Riso &unknown; Carnaroli", brand: "  Scotti  " },
  { name: "Esselunga", brand: "Esselunga" },
  { name: "Farina 00 1 kg", brand: null },
  { name: "&nbsp;", brand: "&#160;" },
];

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
  journal.entries = journal.entries.filter((e) => e.idx <= 49);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [a] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  const [list] = await db`insert into shopping_lists (owner_principal_id, name) values (${a!.id}, 'Spesa') returning id`;
  for (const [i, p] of DIRTY.entries()) {
    await db`insert into products (name, brand, package_label, usable_quantity, usable_unit, scope)
      values (${p.name}, ${p.brand}, '1 pz', '1', 'piece', 'public')`;
    const content = { product: { name: p.name, brand: p.brand, packages: 1 }, other: "kept &amp;" };
    await db`insert into shopping_items (list_id, origin, item_key, content, name)
      values (${list!.id}, 'recipe', ${`k${i}`}, ${db.json(content)}, ${`riga ${i}`})`;
  }
  await db`insert into shopping_items (list_id, origin, item_key, content, name)
    values (${list!.id}, 'recipe', 'none', ${db.json({ product: null })}, 'senza prodotto')`;

  await runMigrations(url);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

const expected = DIRTY.map((p) => cleanProductText(p));

describe("migration 0050: readable product names", () => {
  it("cleans the saved products as the ingest does", async () => {
    const rows = await db`select name, brand from products order by created_at, id`;
    expect(new Set(rows.map((r) => JSON.stringify({ name: r.name, brand: r.brand })))).toEqual(
      new Set(expected.map((p) => JSON.stringify({ name: p.name, brand: p.brand }))),
    );
    expect(expected[0]).toEqual({ name: "Pelosi S. & C. s.r.l. Alloro in foglie 10 g", brand: "Pelosi S. & C. s.r.l." });
    expect(expected[1]!.name).toBe("Cannamela Rosmarino essiccato 20 g");
    expect(expected[2]!.name).toBe("Caffè macinato – moka <classico> &");
    expect(expected[3]!.name).toBe("Coop Cooperativa latte");
    expect(expected[5]).toEqual({ name: "Riso &unknown; Carnaroli", brand: "Scotti" });
    expect(expected[6]!.name).toBe("Esselunga");
    expect(expected[8]).toEqual({ name: "&nbsp;", brand: null });
  });

  it("cleans the product copied into saved list rows, and nothing else", async () => {
    const rows = await db`select item_key, content from shopping_items order by item_key`;
    for (const [i, p] of expected.entries()) {
      const row = rows.find((r) => r.item_key === `k${i}`)!;
      expect(row.content).toEqual({ product: { name: p.name, brand: p.brand, packages: 1 }, other: "kept &amp;" });
    }
    expect(rows.find((r) => r.item_key === "none")!.content).toEqual({ product: null });
  });

  it("changes nothing the second time", async () => {
    const sql = readFileSync(join(MIGRATIONS_FOLDER, "0050_product-names-entities.sql"), "utf8");
    const products = await db`select id, name, brand from products order by id`;
    const items = await db`select id, content, version from shopping_items order by id`;
    await db.begin(async (tx) => {
      for (const statement of sql.split("--> statement-breakpoint")) await tx.unsafe(statement);
    });
    expect([...(await db`select id, name, brand from products order by id`)]).toEqual([...products]);
    expect([...(await db`select id, content, version from shopping_items order by id`)]).toEqual([...items]);
  });
});
