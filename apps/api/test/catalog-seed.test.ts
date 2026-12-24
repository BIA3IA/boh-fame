import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecipeDetail } from "@boh/contracts";
import { acceptedByParent, loadBoughtAs, loadSubstitutes, schema, SEED_DATA_DIR, seedIngredients } from "@boh/db";
import { parseIngredientsText, parseStepsText, violatesDiet } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConversions, loadEngineLines } from "../src/pricing/quote-service.ts";
import { createTestContext } from "./harness.ts";

/**
 * Step 7 of docs/algoritmi/alimenti.md §10: the catalogue of about 400 ingredients with families,
 * alias kinds, varieties and conversions by size; the seed deletes the `seed` aliases the file no
 * longer has (§3.5), never the operator's or a private one. Synthetic data of the repository's file.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

const rows = <T>(r: unknown) => r as T[];

async function family(key: string) {
  const [r] = rows<{ parent: string | null; accepted: boolean }>(
    await ctx.db.execute(sql`select p.key as parent, i.accepted_by_parent as accepted from ingredients i left join ingredients p on p.id = i.parent_id where i.key = ${key}`),
  );
  return r;
}

async function aliasesOf(key: string) {
  return rows<{ alias: string; kind: string | null; source: string | null }>(
    await ctx.db.execute(sql`select a.alias_normalized as alias, a.kind::text as kind, a.source::text as source from ingredient_aliases a
      join ingredients i on i.id = a.ingredient_id where i.key = ${key} order by a.alias_normalized`),
  );
}

async function idOf(key: string): Promise<string> {
  const [r] = rows<{ id: string }>(await ctx.db.execute(sql`select id from ingredients where key = ${key}`));
  return r!.id;
}

describe("the catalogue of step 7", () => {
  it("has about 400 ingredients, each with a department", async () => {
    const [r] = rows<{ n: number; without: number }>(await ctx.db.execute(sql`select count(*)::int as n, count(*) filter (where department is null)::int as without from ingredients where owner_principal_id is null`));
    expect(r!.n).toBeGreaterThanOrEqual(400);
    expect(r!.without).toBe(0);
  });

  it("writes families: the parent accepts a child only within its own allergens and when the file does not opt out", async () => {
    expect(await family("latte-intero")).toEqual({ parent: "latte", accepted: true });
    expect(await family("farina-00")).toEqual({ parent: "farina", accepted: true });
    // Nuts the «farina» family has not: a «farina» line is not covered by it.
    expect(await family("farina-mandorle")).toEqual({ parent: "farina", accepted: false });
    // Opted out by the file: same allergens, another use.
    expect(await family("farina-integrale")).toEqual({ parent: "farina", accepted: false });
    expect(await family("riso-carnaroli")).toEqual({ parent: "riso", accepted: true });
    expect(await family("latte")).toEqual({ parent: null, accepted: false });
  });

  it("a child adds no allergen: certain only where the parent's is certain, «may contain» where the parent has it either way", () => {
    const parent = { allergens: [] as never[], mayContain: ["latte"] as never[] };
    expect(acceptedByParent({ allergens: [], mayContain: ["latte"] as never[] }, parent)).toBe(true);
    // Milk chocolate under «cioccolato» (milk only «may contain»): milk becomes certain, not accepted.
    expect(acceptedByParent({ allergens: ["latte"] as never[], mayContain: [] }, parent)).toBe(false);
    expect(acceptedByParent({ allergens: [], mayContain: ["soia"] as never[] }, parent)).toBe(false);
    expect(acceptedByParent({ allergens: [], mayContain: [], accepted: false }, parent)).toBe(false);
    expect(acceptedByParent({ allergens: undefined, mayContain: [] }, parent)).toBe(false);
  });

  it("writes plurals, regional names and abbreviations with their kind; corrected synonyms are gone", async () => {
    const uovo = await aliasesOf("uovo");
    expect(uovo).toContainEqual({ alias: "uova", kind: "plurale", source: "seed" });
    expect(await aliasesOf("rucola")).toContainEqual({ alias: "rughetta", kind: "regionale", source: "seed" });
    expect(await aliasesOf("olio-evo")).toContainEqual({ alias: "olio evo", kind: "abbreviazione", source: "seed" });
    expect((await aliasesOf("olio-semi")).map((a) => a.alias)).not.toContain("olio di arachidi");
    expect((await aliasesOf("latte-intero")).map((a) => a.alias)).not.toContain("latte");
    expect(await aliasesOf("latte")).toContainEqual({ alias: "latte", kind: "sinonimo", source: "seed" });
    const [pomodoro] = rows<{ varieties: string[] | null }>(await ctx.db.execute(sql`select varieties from ingredients where key = 'pomodoro'`));
    expect(pomodoro!.varieties).toContain("cuore di bue");
  });

  it("an egg has a weight for any size and one for each size", async () => {
    const r = rows<{ size: string | null; factor: string }>(
      await ctx.db.execute(sql`select c.size::text as size, c.factor::text as factor from unit_conversions c join ingredients i on i.id = c.ingredient_id
        where i.key = 'uovo' and c.from_unit = 'piece' and c.to_unit = 'g' order by c.size nulls first`),
    );
    expect(r.map((x) => [x.size, Number(x.factor)])).toEqual([
      [null, 50],
      ["small", 43],
      ["medium", 50],
      ["large", 58],
    ]);
  });

  it("a child has its parent's density unless it has its own, and nothing else of the parent's", async () => {
    const [milk, skimmed, evo] = [await idOf("latte"), await idOf("latte-scremato"), await idOf("olio-evo")];
    const of = async (id: string) => (await loadConversions(ctx.db, [id])).filter((c) => c.ingredientId !== null);
    // «latte» also has a spoon and a glass; skimmed milk has nothing of its own.
    expect((await of(milk)).length).toBeGreaterThan(1);
    expect(await of(skimmed)).toMatchObject([{ ingredientId: skimmed, fromUnit: "ml", toUnit: "g", factor: "1.03" }]);
    expect((await of(evo)).filter((c) => c.fromUnit === "ml")).toMatchObject([{ ingredientId: evo, factor: "0.92" }]);
  });

  it("a line on the parent carries its accepted children to the cost engine, only those", async () => {
    const c = await ctx.account();
    const me = (await c.req("GET", "/me")).json as { principalId: string };
    const created = await c.req("POST", "/recipes", {
      title: "Prova famiglie",
      description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 10, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
      difficulty: "easy",
      categories: ["primi"],
      occasions: [],
      attributes: [],
      ingredients: parseIngredientsText("200 ml di latte\n100 g di farina\n50 g di farina di mandorle\n2 cucchiai di olio d'oliva\n1 cucchiaio di olio extravergine di oliva"),
      steps: parseStepsText("Mescola."),
      visibility: "private",
    });
    expect(created.status).toBe(201);
    const detail = created.json as RecipeDetail;
    expect(detail.ingredients.map((l) => l.ingredient?.name ?? null)).toEqual(["latte", "farina", "farina di mandorle", "olio d'oliva", "olio extravergine d'oliva"]);
    const [v] = rows<{ v: string }>(await ctx.db.execute(sql`select current_version_id as v from recipes where id = ${detail.id}`));
    const lines = (await loadEngineLines(ctx.db, [v!.v], me.principalId)).get(v!.v)!;
    const latte = await Promise.all(["latte", "latte-intero", "latte-parzialmente-scremato", "latte-scremato", "latte-senza-lattosio"].map(idOf));
    expect(lines[0]!.acceptedIngredientIds?.slice().sort()).toEqual(latte.slice().sort());
    const farina = lines[1]!.acceptedIngredientIds ?? [];
    expect(farina).toContain(await idOf("farina-00"));
    expect(farina).not.toContain(await idOf("farina-mandorle"));
    expect(farina).not.toContain(await idOf("farina-integrale"));
    // A child has no family of its own below it: its line is only itself.
    expect(lines[2]!.acceptedIngredientIds).toBeUndefined();
    // Extra virgin oil at home covers olive oil, never the other way round.
    const [oil, evo] = await Promise.all(["olio-oliva", "olio-evo"].map(idOf));
    expect(lines[3]!.acceptedIngredientIds?.slice().sort()).toEqual([oil, evo].sort());
    expect(lines[4]!.acceptedIngredientIds).toBeUndefined();
  });
});

describe("the seed of step 7", () => {
  it("a second run changes nothing", async () => {
    const snapshot = async () =>
      JSON.stringify({
        ingredients: rows<Record<string, unknown>>(await ctx.db.execute(sql`select * from ingredients order by key`)).map(({ updated_at: _, ...rest }) => rest),
        aliases: await ctx.db.execute(sql`select * from ingredient_aliases order by alias_normalized, ingredient_id`),
        conversions: await ctx.db.execute(sql`select * from unit_conversions order by id`),
      });
    const before = await snapshot();
    await seedIngredients(ctx.db);
    expect(await snapshot()).toBe(before);
  });

  it("deletes a `seed` alias the file no longer has, keeps the operator's and private ones, follows a changed parent", async () => {
    const olio = await idOf("olio-evo");
    const c = await ctx.account();
    const me = (await c.req("GET", "/me")).json as { principalId: string };
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values ('olio del frantoio', ${olio}, 'operatore')`);
    await ctx.db.execute(
      sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id, source) values ('olio della nonna', ${olio}, 'private', ${me.principalId}, 'utente')`,
    );
    // A `seed` alias that a previous file had: gone with this run.
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source, kind) values ('olio vecchio', ${olio}, 'seed', 'sinonimo')`);

    const file = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as Array<{ key: string; aliases: string[]; parent?: string; accepted?: boolean }>;
    const evo = file.find((i) => i.key === "olio-evo")!;
    evo.aliases = evo.aliases.filter((a) => a !== "olio extravergine");
    const integrale = file.find((i) => i.key === "farina-integrale")!;
    delete integrale.accepted;
    delete file.find((i) => i.key === "latte-scremato")!.parent;
    const dir = mkdtempSync(join(tmpdir(), "bohfame-seed-"));
    try {
      const path = join(dir, "ingredients.json");
      writeFileSync(path, JSON.stringify(file));
      await seedIngredients(ctx.db, path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const aliases = (await aliasesOf("olio-evo")).map((a) => [a.alias, a.source]);
    expect(aliases).toContainEqual(["olio del frantoio", "operatore"]);
    expect(aliases).toContainEqual(["olio della nonna", "utente"]);
    expect(aliases).toContainEqual(["olio evo", "seed"]);
    expect(aliases.map(([a]) => a)).not.toContain("olio vecchio");
    expect(aliases.map(([a]) => a)).not.toContain("olio extravergine");
    expect(await family("farina-integrale")).toEqual({ parent: "farina", accepted: true });
    expect(await family("latte-scremato")).toEqual({ parent: null, accepted: false });

    // Back to the repository's file: everything as before, the operator's alias still there.
    await seedIngredients(ctx.db);
    expect((await aliasesOf("olio-evo")).map((a) => a.alias)).toEqual(expect.arrayContaining(["olio extravergine", "olio del frantoio", "olio della nonna"]));
    expect(await family("farina-integrale")).toEqual({ parent: "farina", accepted: false });
    expect(await family("latte-scremato")).toEqual({ parent: "latte", accepted: true });
  });

  it("writes what an ingredient is bought as, takes it away with the file, and refuses one that isn't there", async () => {
    const boughtAs = async (key: string) => (await loadBoughtAs(ctx.db, [await idOf(key)])).get(await idOf(key)) ?? null;
    const egg = await idOf("uovo");
    expect([await boughtAs("tuorlo"), await boughtAs("albume"), await boughtAs("uovo")]).toEqual([egg, egg, null]);
    const file = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as Array<{ key: string; boughtAs?: string }>;
    const dir = mkdtempSync(join(tmpdir(), "bohfame-seed-"));
    try {
      const path = join(dir, "ingredients.json");
      const yolk = file.find((i) => i.key === "tuorlo")!;
      delete yolk.boughtAs;
      writeFileSync(path, JSON.stringify(file));
      await seedIngredients(ctx.db, path);
      expect([await boughtAs("tuorlo"), await boughtAs("albume")]).toEqual([null, egg]);
      for (const wrong of ["zz-assente", "tuorlo"]) {
        yolk.boughtAs = wrong;
        writeFileSync(path, JSON.stringify(file));
        await expect(seedIngredients(ctx.db, path), wrong).rejects.toThrow(/tuorlo/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    await seedIngredients(ctx.db);
    expect(await boughtAs("tuorlo")).toBe(egg);
  });

  it("writes what stands in for an ingredient, and refuses one that isn't there or adds an allergen", async () => {
    const substitutes = async (key: string) => (await loadSubstitutes(ctx.db, [await idOf(key)])).get(await idOf(key)) ?? [];
    expect(await substitutes("macinato-manzo")).toMatchObject([{ ingredientId: await idOf("hamburger"), ratio: "1" }]);
    expect(await substitutes("peperoncino-fresco")).toMatchObject([{ ingredientId: await idOf("peperoncino-secco"), ratio: "0.13" }]);
    // Allergens added since the seed, or never looked at, stop it: they are read as they are today.
    const burger = eq(schema.ingredients.key, "hamburger");
    const [before] = await ctx.db.select({ allergens: schema.ingredients.allergens }).from(schema.ingredients).where(burger);
    for (const allergens of [["glutine" as const], null]) {
      await ctx.db.update(schema.ingredients).set({ allergens }).where(burger);
      expect(await substitutes("macinato-manzo")).toEqual([]);
    }
    await ctx.db.update(schema.ingredients).set(before!).where(burger);
    expect(await substitutes("macinato-manzo")).toHaveLength(1);
    // One way only: who asks for hamburgers does not get mince.
    expect(await substitutes("hamburger")).toEqual([]);
    const file = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as Array<{ key: string; substitutes?: unknown }>;
    // Nor does one take the place of a food that a stricter diet allows.
    for (const item of file) {
      for (const { key } of (item.substitutes ?? []) as Array<{ key: string }>) {
        for (const diet of ["vegetariano", "vegano"] as const) expect(violatesDiet(key, diet) && !violatesDiet(item.key, diet), `${item.key} → ${key}, ${diet}`).toBe(false);
      }
    }
    const dir = mkdtempSync(join(tmpdir(), "bohfame-seed-"));
    try {
      const path = join(dir, "ingredients.json");
      const mince = file.find((i) => i.key === "macinato-manzo")!;
      for (const [wrong, why] of [["zz-assente", /non è un altro alimento/], ["macinato-manzo", /non è un altro alimento/], ["burro", /allergeni/]] as const) {
        mince.substitutes = [{ key: wrong, ratio: "1" }];
        writeFileSync(path, JSON.stringify(file));
        await expect(seedIngredients(ctx.db, path), wrong).rejects.toThrow(why);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a parent outside the file and a circular family", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bohfame-seed-"));
    try {
      const path = join(dir, "ingredients.json");
      const item = (key: string, parent?: string) => ({ key, name: key, dimension: "mass", department: "altro", aliases: [], ...(parent ? { parent } : {}) });
      writeFileSync(path, JSON.stringify([item("zz-figlio", "zz-assente")]));
      await expect(seedIngredients(ctx.db, path)).rejects.toThrow(/non è nel file/);
      writeFileSync(path, JSON.stringify([item("zz-a", "zz-b"), item("zz-b", "zz-a")]));
      await expect(seedIngredients(ctx.db, path)).rejects.toThrow(/circolare/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
