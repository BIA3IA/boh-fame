import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, MIGRATIONS_FOLDER, runMigrations, seedIngredients } from "@boh/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Migration 0015 (docs/algoritmi/alimenti.md §10, step 1) on a database stopped at 0014 with
 * synthetic ingredients, aliases, conversions, a recipe line and a shopping row: every row is still
 * there, the new columns are empty or at their default, the aliases of today become `seed` (public)
 * or `utente` (private), and the previous release's seed can still upsert its conversions.
 * Migration 0018 (step 7) then drops that old key: from there on a rollback is the one described
 * in docs/decisions.md, «Catalogo, passo 7».
 */

const adminUrl = process.env.TEST_DATABASE_URL;
let admin: postgres.Sql;
let db: postgres.Sql;
let name: string;
let url: string;
let oldFolder: string;
let owner: string;
let spaghetti: string;
const before: Record<string, number> = {};

const TABLES = ["ingredients", "ingredient_aliases", "unit_conversions", "recipe_ingredients", "shopping_items", "avoided_ingredients"] as const;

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
  journal.entries = journal.entries.filter((e) => e.idx <= 14);
  writeFileSync(journalPath, JSON.stringify(journal));
  await runMigrations(url, oldFolder);

  db = postgres(url, { max: 1, onnotice: () => {} });
  const [p] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
  owner = p!.id as string;
  const [sp] = await db`insert into ingredients (key, canonical_name, base_dimension, allergens, season_months)
    values ('spaghetti', 'spaghetti', 'mass', '{glutine}', null) returning id`;
  spaghetti = sp!.id as string;
  const [olio] = await db`insert into ingredients (key, canonical_name, base_dimension, allergens) values ('olio-evo', 'olio extravergine d''oliva', 'volume', '{}') returning id`;
  await db`insert into ingredient_aliases (alias_normalized, ingredient_id) values ('spaghetti', ${spaghetti}), ('olio', ${olio!.id})`;
  await db`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id) values ('spaghettoni', ${spaghetti}, 'private', ${owner})`;
  await db`insert into unit_conversions (ingredient_id, from_unit_text, to_unit, factor, provenance) values (${olio!.id}, 'cucchiaio', 'ml', '10', 'stima editoriale')`;
  await db`insert into avoided_ingredients (principal_id, ingredient_id) values (${owner}, ${olio!.id})`;
  const [src] = await db`insert into recipe_sources (key, name, allowed_hosts, status, permissions, limits)
    values ('own', 'Ricette inserite a mano', '{}', 'enabled', '{}'::jsonb, '{}'::jsonb) returning id`;
  const [recipe] = await db`insert into recipes (owner_principal_id, visibility, source_id, slug, status) values (${owner}, 'private', ${src!.id}, 'pasta', 'ready') returning id`;
  const [version] = await db`insert into recipe_versions (recipe_id, revision, title, yield_kind, content_hash) values (${recipe!.id}, 1, 'Pasta', 'unknown', 'h') returning id`;
  await db`insert into recipe_ingredients (recipe_version_id, position, raw_text, name, ingredient_id, resolution_status, quantity_kind, quantity_min, quantity_max, unit)
    values (${version!.id}, 0, '320 g di spaghetti', 'spaghetti', ${spaghetti}, 'inferred', 'exact', 320, 320, 'g')`;
  const [list] = await db`insert into shopping_lists (owner_principal_id, name) values (${owner}, 'Spesa') returning id`;
  await db`insert into shopping_items (list_id, origin, name, department) values (${list!.id}, 'manual', 'Pane', 'altro')`;
  for (const t of TABLES) before[t] = Number((await db.unsafe(`select count(*)::int as n from ${t}`))[0]!.n);

  // Deploy of the previous release: everything up to step 7, whose migration (0018) has its own tests below.
  const prevFolder = join(oldFolder, "prev");
  cpSync(MIGRATIONS_FOLDER, prevFolder, { recursive: true });
  const prevJournalPath = join(prevFolder, "meta", "_journal.json");
  const prevJournal = JSON.parse(readFileSync(prevJournalPath, "utf8")) as { entries: Array<{ idx: number; tag: string }> };
  // Stop before catalog-400 and drop every later migration too: the migrator skips any migration
  // older than the last one applied, so a later one applied here would hide catalog-400.
  const catalog400 = prevJournal.entries.find((e) => e.tag.endsWith("_catalog-400"))!.idx;
  prevJournal.entries = prevJournal.entries.filter((e) => e.idx < catalog400);
  writeFileSync(prevJournalPath, JSON.stringify(prevJournal));
  await runMigrations(url, prevFolder);
});

afterAll(async () => {
  await db?.end({ timeout: 5 });
  await admin?.unsafe(`drop database if exists ${name} with (force)`);
  await admin?.end({ timeout: 5 });
  if (oldFolder) rmSync(oldFolder, { recursive: true, force: true });
});

describe("migration 0015: catalogue columns", () => {
  it("keeps every row, and the new ingredient columns are empty or at their default", async () => {
    for (const t of TABLES) expect([t, Number((await db.unsafe(`select count(*)::int as n from ${t}`))[0]!.n)]).toEqual([t, before[t]]);
    const [sp] = await db`select canonical_name, allergens, plural_name, parent_id, accepted_by_parent, department, is_base, shelf_life,
      vegetarian, vegan, status, owner_principal_id, merged_into_id, external_refs from ingredients where id = ${spaghetti}`;
    expect(sp).toEqual({
      canonical_name: "spaghetti",
      allergens: ["glutine"],
      plural_name: null,
      parent_id: null,
      accepted_by_parent: false,
      department: null,
      is_base: false,
      shelf_life: null,
      vegetarian: null,
      vegan: null,
      status: "approved",
      owner_principal_id: null,
      merged_into_id: null,
      external_refs: {},
    });
    expect(await db`select match_method, matcher_version, resolution_status from recipe_ingredients`).toEqual([
      { match_method: null, matcher_version: null, resolution_status: "inferred" },
    ]);
    expect(await db`select size from unit_conversions`).toEqual([{ size: null }]);
    expect(await db`select count(*)::int as n from recipe_ingredient_corrections`).toEqual([{ n: 0 }]);
  });

  it("marks today's public aliases as the seed's and private ones as their owner's", async () => {
    const rows = await db`select alias_normalized, source, kind from ingredient_aliases order by alias_normalized`;
    expect(rows).toEqual([
      { alias_normalized: "olio", source: "seed", kind: null },
      { alias_normalized: "spaghetti", source: "seed", kind: null },
      { alias_normalized: "spaghettoni", source: "utente", kind: null },
    ]);
  });

  it("the backfill can run again without changing anything", async () => {
    const sqlText = readFileSync(join(MIGRATIONS_FOLDER, "0015_catalog-columns.sql"), "utf8");
    const updates = sqlText
      .split("--> statement-breakpoint")
      .map((stmt) => stmt.replace(/^--.*$/gm, "").trim())
      .filter((stmt) => stmt.startsWith("UPDATE"));
    expect(updates).toHaveLength(1);
    for (const u of updates) expect((await db.unsafe(u)).count).toBe(0);
  });

  it("the previous release's seed still upserts conversions on the old key (rollback)", async () => {
    const [olio] = await db`select id from ingredients where key = 'olio-evo'`;
    const res = await db`insert into unit_conversions (ingredient_id, from_unit_text, to_unit, factor, provenance)
      values (${olio!.id}, 'cucchiaio', 'ml', '11', 'stima editoriale')
      on conflict (ingredient_id, from_unit, from_unit_text, to_unit) do update set factor = excluded.factor`;
    expect(res.count).toBe(1);
    // The previous release writes aliases without a source.
    await db`insert into ingredient_aliases (alias_normalized, ingredient_id) values ('olio evo', ${olio!.id}) on conflict do nothing`;
    expect(await db`select source from ingredient_aliases where alias_normalized = 'olio evo'`).toEqual([{ source: null }]);
    expect(await db`select factor from unit_conversions`).toEqual([{ factor: "11.000000" }]);
  });

  it("migration 0018 (step 7) drops the old key: conversions may differ by size only, the key with the size stays", async () => {
    await runMigrations(url);
    const [olio] = await db`select id from ingredients where key = 'olio-evo'`;
    expect(await db`select conname from pg_constraint where conrelid = 'unit_conversions'::regclass and contype = 'u' order by conname`).toEqual([
      { conname: "unit_conversions_size_uq" },
    ]);
    await db`insert into unit_conversions (ingredient_id, from_unit_text, to_unit, factor, provenance, size)
      values (${olio!.id}, 'cucchiaio', 'ml', '12', 'stima editoriale', 'large')`;
    await expect(
      db`insert into unit_conversions (ingredient_id, from_unit_text, to_unit, factor, provenance) values (${olio!.id}, 'cucchiaio', 'ml', '9', 'stima editoriale')`,
    ).rejects.toThrow(/unit_conversions_size_uq/);
    await db`delete from unit_conversions where size = 'large'`;
    expect(await db`select varieties from ingredients where id = ${spaghetti}`).toEqual([{ varieties: null }]);
    for (const t of TABLES) expect([t, Number((await db.unsafe(`select count(*)::int as n from ${t}`))[0]!.n)]).toEqual([t, before[t]! + (t === "ingredient_aliases" ? 1 : 0)]);
  });

  it("this release's seed upserts on the key with the size and claims only aliases without a source", async () => {
    const [olio] = await db`select id from ingredients where key = 'olio-evo'`;
    await db`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values ('olio buono', ${olio!.id}, 'operatore')`;
    const { db: appDb, close } = createDb(url, { max: 2 });
    try {
      await seedIngredients(appDb);
      await seedIngredients(appDb);
    } finally {
      await close();
    }
    const sources = await db`select alias_normalized, source from ingredient_aliases where alias_normalized in ('olio', 'olio evo', 'olio buono', 'spaghettoni') order by alias_normalized, source`;
    expect(sources).toEqual([
      { alias_normalized: "olio", source: "seed" },
      { alias_normalized: "olio buono", source: "operatore" },
      { alias_normalized: "olio evo", source: "seed" },
      // Step 7's file has «spaghettoni» too, public: the owner's private alias stays theirs.
      { alias_normalized: "spaghettoni", source: "seed" },
      { alias_normalized: "spaghettoni", source: "utente" },
    ]);
    // The file's conversion replaced the one of the previous release, still one row and without a size.
    expect(await db`select factor, size from unit_conversions where ingredient_id = ${olio!.id} and from_unit_text = 'cucchiaio'`).toEqual([
      { factor: "10.000000", size: null },
    ]);
    expect(await db`select count(*)::int as n from ingredient_aliases where source is null and owner_principal_id is null`).toEqual([{ n: 0 }]);
  });

  it("refuses a redirect to itself, a merge without a redirect and an accepted child without a parent", async () => {
    await expect(db`update ingredients set status = 'merged', merged_into_id = id where id = ${spaghetti}`).rejects.toThrow(/ingredients_no_self_redirect/);
    await expect(db`update ingredients set status = 'merged' where id = ${spaghetti}`).rejects.toThrow(/ingredients_merged_redirect/);
    await expect(db`update ingredients set parent_id = id where id = ${spaghetti}`).rejects.toThrow(/ingredients_no_self_parent/);
    // Spaghetti have a parent since step 7 (pasta): olive oil has none.
    await expect(db`update ingredients set accepted_by_parent = true where key = 'olio-evo'`).rejects.toThrow(/ingredients_accepted_needs_parent/);
    const [olio] = await db`select id from ingredients where key = 'olio-evo'`;
    await db`update ingredients set status = 'merged', merged_into_id = ${olio!.id} where id = ${spaghetti}`;
    await db`update ingredients set status = 'approved', merged_into_id = null where id = ${spaghetti}`;
  });

  it("accepts the three new departments on an ingredient", async () => {
    for (const d of ["pane_forno", "bevande", "spezie_condimenti"]) {
      await db`update ingredients set department = ${d} where id = ${spaghetti}`;
    }
    await db`update ingredients set department = null where id = ${spaghetti}`;
  });

  it("deletes a private ingredient and its owner's corrections with the account", async () => {
    const [p] = await db`insert into principals (kind, expires_at) values ('account', '2099-01-01') returning id`;
    const [mine] = await db`insert into ingredients (key, canonical_name, status, owner_principal_id) values ('zucchina-tonda', 'zucchina tonda', 'pending', ${p!.id}) returning id`;
    const [line] = await db`select id from recipe_ingredients`;
    await db`insert into recipe_ingredient_corrections (principal_id, recipe_ingredient_id, ingredient_id) values (${p!.id}, ${line!.id}, ${spaghetti})`;
    await expect(db`insert into recipe_ingredient_corrections (principal_id, recipe_ingredient_id, ingredient_id) values (${p!.id}, ${line!.id}, ${spaghetti})`).rejects.toThrow(
      /recipe_ingredient_corrections_uq/,
    );
    expect(await db`select review_status from recipe_ingredient_corrections`).toEqual([{ review_status: "pending" }]);
    await db`delete from principals where id = ${p!.id}`;
    expect(await db`select count(*)::int as n from ingredients where id = ${mine!.id}`).toEqual([{ n: 0 }]);
    expect(await db`select count(*)::int as n from recipe_ingredient_corrections`).toEqual([{ n: 0 }]);
  });
});
