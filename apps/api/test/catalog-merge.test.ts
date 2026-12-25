import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DietaryProfile, MergeCounts, OperatorDuplicates, OperatorMergeResponse, OperatorMerges, PantryDetail, RecipeDetail, ShoppingList } from "@boh/contracts";
import { RecipeInput, MergePreview, OperatorDuplicates as DuplicatesSchema, OperatorMergeResponse as MergeSchema, OperatorMerges as MergesSchema, OperatorUnmergeResponse as UnmergeSchema } from "@boh/contracts";
import { DEMO_IDS, holdEffectiveIngredients, lockVocabulary, relinkRecipeLines, saveRecipeVersion, SEED_DATA_DIR, seedConversions, seedIngredients, seedTags } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { similarFoods } from "../src/catalog/duplicates.ts";
import { followNeeds } from "../src/calendar/table.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Duplicates, merge and undo (docs/algoritmi/alimenti.md §3.6, §10 step 9b), all on synthetic foods:
 * - access (401, 403) and foreign or malformed ids (404), someone's kept-private food included;
 * - what moves and what stays, the preview equal to the merge, the refusals, no chains;
 * - the undo: every row as it was; a row changed meanwhile is never overwritten, and is reported;
 * - the proposer deletes the account after the merge: lots, staples and shared items stay;
 * - the same request twice, two at once, a write on the food while it is merged;
 * - the seed run again on merged foods.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let op: Client;
let opId: string;
beforeAll(async () => {
  ctx = await createTestContext();
  await seedTags(ctx.db);
});
afterAll(async () => ctx?.dispose());

/**
 * A new operator per group of cases (called in every describe): one for the whole file would
 * go over the 120 writes a minute of the real rate limit.
 */
const newOperator = () =>
  beforeAll(async () => {
    op = await ctx.operator();
    opId = (await op.req("GET", "/me")).json.principalId;
  });

let n = 0;
/** A name with no other one close to it, so tests don't make pairs for each other. */
const unique = (word: string) => `${word}${["zorba", "quillo", "fresna", "tubaldo", "wexio", "gamulto", "pirrico", "dolvane"][n % 8]}${String.fromCharCode(97 + (n++ % 26))}${String.fromCharCode(97 + ((n * 7) % 26))}`;

interface FoodOver {
  key?: string;
  owner?: string | null;
  status?: "approved" | "pending";
  dimension?: string | null;
  allergens?: string[] | null;
  mayContain?: string[];
  parent?: string | null;
  accepted?: boolean;
}
const enumArray = (values: string[]) => sql`${`{${values.join(",")}}`}::allergen[]`;
async function food(name: string, over: FoodOver = {}): Promise<string> {
  const allergens = over.allergens === undefined ? enumArray([]) : over.allergens === null ? sql`null` : enumArray(over.allergens);
  const [row] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id, allergens, may_contain, parent_id, accepted_by_parent)
    values (${over.key ?? `priv-${crypto.randomUUID()}`}, ${name}, ${over.dimension === undefined ? "mass" : over.dimension}, ${over.status ?? "approved"}, ${over.owner ?? null},
      ${allergens}, ${enumArray(over.mayContain ?? [])}, ${over.parent ?? null}, ${over.accepted ?? false})
    returning id`);
  return row!.id;
}
async function person(): Promise<{ c: Client; id: string }> {
  const c = await ctx.account();
  return { c, id: (await c.req("GET", "/me")).json.principalId as string };
}
const propose = async (c: Client, name: string) => {
  const res = await c.req("POST", "/ingredients/proposals", { name, baseDimension: "mass" });
  expect(res.status).toBe(201);
  return res.json.id as string;
};
const preview = (sourceId: string, targetId: string) => op.req("GET", `/operator/catalog/merges/preview?sourceId=${sourceId}&targetId=${targetId}`);
/** Preview, then the confirmation bound to it, as the page does. A pair with no preview sends any fingerprint. */
const seen = (res: { json: { fingerprint?: string } | null }) => res.json?.fingerprint ?? "0".repeat(64);
const merge = async (sourceId: string, targetId: string, c = op) => c.req("POST", "/operator/catalog/merges", { sourceId, targetId, fingerprint: seen(await preview(sourceId, targetId)) });
async function merged(sourceId: string, targetId: string): Promise<OperatorMergeResponse> {
  const res = await merge(sourceId, targetId);
  expect([res.status, res.json?.error?.message]).toEqual([201, undefined]);
  return MergeSchema.parse(res.json);
}
const undo = async (mergeId: string) => op.req("POST", `/operator/catalog/merges/${mergeId}/undo`, { fingerprint: seen(await op.req("GET", `/operator/catalog/merges/${mergeId}/undo`)) });
async function undone(mergeId: string) {
  const res = await undo(mergeId);
  expect([res.status, res.json?.error?.message]).toEqual([200, undefined]);
  return UnmergeSchema.parse(res.json).outcome;
}
const pantryOf = async (c: Client) => (await c.req("POST", "/pantries", { name: "Dispensa" })).json.id as string;
const addLot = async (c: Client, pantryId: string, ingredientId: string, value = "500") => {
  const res = await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId, quantityState: "known", quantity: { value, unit: "g" }, expiresOn: null, note: null });
  expect(res.status).toBe(201);
  return res.json as PantryDetail;
};
const onFood = async (table: string, id: string) =>
  [...(await ctx.db.execute<{ row: Record<string, unknown> }>(sql`select to_jsonb(t) as row from ${sql.identifier(table)} t where ingredient_id = ${id} order by to_jsonb(t)::text`))].map((r) => r.row);
const foodRow = async (id: string) => (await ctx.db.execute<Record<string, unknown>>(sql`select status, merged_into_id as into, owner_principal_id as owner, parent_id as parent, accepted_by_parent as accepted, allergens::text as allergens, may_contain::text as may from ingredients where id = ${id}`))[0];
const zero: MergeCounts = { aliases: 0, conversions: 0, products: 0, lots: 0, staples: 0, roomItems: 0, children: 0, redirects: 0 };

const TABLES = ["ingredient_aliases", "unit_conversions", "product_matches", "provider_product_mappings", "pantry_lots", "pantry_staples", "room_shared_items", "avoided_ingredients", "recipe_ingredients", "alias_dismissals"];
/** Every row that names a food, and every food but for when it was touched: what an undo must bring back. */
async function everything() {
  const out: Record<string, unknown> = {};
  for (const t of TABLES) out[t] = (await ctx.db.execute<{ row: unknown }>(sql`select to_jsonb(t) as row from ${sql.identifier(t)} t order by to_jsonb(t)::text`)).map((r) => r.row);
  out.ingredients = (await ctx.db.execute<{ row: unknown }>(sql`select to_jsonb(t) - 'updated_at' as row from ingredients t order by id`)).map((r) => r.row);
  return out;
}

const recipe = (title: string, lines: string) => ({
  title,
  description: null,
  visibility: "private",
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
  difficulty: "easy",
  categories: ["primi"],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(lines),
  steps: parseStepsText("Cuoci."),
});

describe("access", () => {
  newOperator();

  it("only the operator; anyone else before their request is even read", async () => {
    const guest = new Client(ctx.app);
    await guest.guest();
    const id = crypto.randomUUID();
    for (const [client, status] of [[new Client(ctx.app), 401], [guest, 403], [await ctx.account(), 403]] as const) {
      for (const [method, path] of [
        ["GET", "/operator/catalog/duplicates"],
        ["PUT", "/operator/catalog/duplicates"],
        ["GET", "/operator/catalog/merges"],
        ["GET", "/operator/catalog/merges/preview"],
        ["POST", "/operator/catalog/merges"],
        ["GET", `/operator/catalog/merges/${id}/undo`],
        ["POST", `/operator/catalog/merges/${id}/undo`],
      ] as const) expect((await client.req(method, path, method === "GET" ? undefined : {})).status, `${method} ${path}`).toBe(status);
    }
  });

  it("an unknown, malformed or someone's kept-private id is the same 404, and changes nothing", async () => {
    const { id: aliceId } = await person();
    const kept = await food(unique("tenuto"), { owner: aliceId });
    const target = await food(unique("pubblico"));
    for (const id of [crypto.randomUUID(), kept]) {
      expect((await merge(id, target)).status).toBe(404);
      expect((await merge(target, id)).status).toBe(404);
      expect((await preview(id, target)).status).toBe(404);
      expect((await op.req("PUT", "/operator/catalog/duplicates", { aId: id, bId: target, decision: "distinct" })).status).toBe(404);
      expect((await undo(id)).status).toBe(404);
    }
    expect((await preview("non-un-id", target)).status).toBe(404);
    expect((await undo("non-un-id")).status).toBe(404);
    // An audit row of something else is not a merge.
    const [other] = await ctx.db.execute<{ id: string }>(sql`insert into audit_events (action, resource_type, resource_id) values ('catalog.ingredient.approve', 'ingredients', ${target}) returning id`);
    expect((await undo(other!.id)).status).toBe(404);
    expect(await foodRow(kept)).toMatchObject({ status: "approved", into: null });
  });

  it("the operator's own private food can go into a public one", async () => {
    const own = await food(unique("mio"), { owner: opId });
    const res = await merged(own, await food(unique("suo")));
    expect(res.outcome.source.kind).toBe("own");
    await undone(res.mergeId);
    expect(await foodRow(own)).toMatchObject({ status: "approved", into: null, owner: opId });
  });
});

describe("suspicious pairs", () => {
  newOperator();

  const duplicates = async (): Promise<OperatorDuplicates> => {
    const res = await op.req("GET", "/operator/catalog/duplicates?pairs=1000&distinct=1000");
    expect(res.status).toBe(200);
    return DuplicatesSchema.parse(res.json);
  };

  it("lists a proposal beside the public food with its name, and never says whose it is", async () => {
    const { c, id: aliceId } = await person();
    const name = unique("ravanello");
    const target = await food(name, { key: `file-${name}` });
    const source = await propose(c, `${name}`);
    const res = await duplicates();
    const pair = res.pairs.items.find((p) => p.source.id === source)!;
    expect(pair).toMatchObject({ source: { kind: "proposal" }, target: { id: target, kind: "public" }, reason: "same_name" });
    expect(JSON.stringify(res)).not.toContain(aliceId);
  });

  it("does not leak someone's kept-private food nor their private synonyms", async () => {
    const { id: aliceId } = await person();
    const secret = unique("segreto");
    await food(secret, { owner: aliceId });
    const a = await food(unique("arancione"));
    await food(secret);
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id) values (${`${secret} mio`}, ${a}, 'private', ${aliceId})`);
    const pairs = JSON.stringify((await duplicates()).pairs);
    expect(pairs).not.toContain(secret);
  });

  it("the seed's own foods make no pairs: the file is reviewed by hand", async () => {
    const res = await duplicates();
    const seeded = new Set((await ctx.db.execute<{ id: string }>(sql`select id from ingredients where key not like 'priv-%'`)).map((r) => r.id));
    expect(res.pairs.items.filter((p) => seeded.has(p.source.id) && seeded.has(p.target.id))).toEqual([]);
  });

  it("compares the names again only when a name or a food changed", async () => {
    const name = unique("scalogno");
    const [a, b] = [await food(name), await food(name)];
    await duplicates();
    const { runs } = similarFoods;
    await duplicates();
    expect((await op.req("PUT", "/operator/catalog/duplicates", { aId: a, bId: b, decision: "distinct" })).status).toBe(200);
    expect((await duplicates()).pairs.items.some((p) => [a, b].includes(p.source.id))).toBe(false);
    expect(similarFoods.runs).toBe(runs);
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values (${`${name} nuovo`}, ${a}, 'operatore')`);
    await duplicates();
    expect(similarFoods.runs).toBe(runs + 1);
  });

  it("«Non sono doppioni» takes the pair away until undone; twice is once, and both are audited", async () => {
    const name = unique("cavolfiore");
    const a = await food(name);
    const b = await food(name);
    const has = async () => (await duplicates()).pairs.items.some((p) => [p.source.id, p.target.id].sort().join() === [a, b].sort().join());
    const decide = (decision: string, x = a, y = b) => op.req("PUT", "/operator/catalog/duplicates", { aId: x, bId: y, decision });
    expect(await has()).toBe(true);
    expect((await decide("distinct")).json).toMatchObject({ distinct: true });
    expect((await decide("distinct", b, a)).status).toBe(200);
    expect(await has()).toBe(false);
    const told = (await duplicates()).distinct.items.filter((d) => d.a.id === a || d.b.id === a);
    expect(told).toHaveLength(1);
    expect((await decide("restore", b, a)).json).toMatchObject({ distinct: false });
    expect((await decide("restore")).status).toBe(200);
    expect(await has()).toBe(true);
    const audits = await ctx.db.execute<{ action: string }>(sql`select action from audit_events where action like 'catalog.duplicate.%' and resource_id in (${a}, ${b}) order by created_at`);
    expect(audits.map((x) => x.action)).toEqual(["catalog.duplicate.dismiss", "catalog.duplicate.restore"]);
    expect((await op.req("PUT", "/operator/catalog/duplicates", { aId: a, bId: a, decision: "distinct" })).status).toBe(404);
  });
});

/** A proposal with a row in every table that names a food, some of which the target has too. */
async function fullPair() {
  const alice = await person();
  const bob = await person();
  const target = await food(unique("ricotta"), { allergens: ["latte"], mayContain: ["soia"] });
  const source = await propose(alice.c, unique("ricottina"));
  await ctx.db.execute(sql`update ingredients set allergens = ${enumArray(["latte", "uova"])}, may_contain = ${enumArray(["sedano"])}, plural_name = canonical_name || ' plurale' where id = ${source}`);
  const alias = unique("sinonimo");
  // The same private synonym on both, one only on the source.
  await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id, source) values
    (${alias}, ${source}, 'private', ${alice.id}, 'utente'), (${alias}, ${target}, 'private', ${alice.id}, 'utente'), (${`${alias} due`}, ${source}, 'private', ${alice.id}, 'utente')`);
  await ctx.db.execute(sql`insert into unit_conversions (ingredient_id, from_unit, from_unit_text, to_unit, factor, provenance) values
    (${source}, null, 'cucchiaio', 'g', 12, 'prova'), (${target}, null, 'cucchiaio', 'g', 15, 'prova'), (${source}, null, 'vasetto', 'g', 250, 'prova')`);
  const products = await ctx.db.execute<{ id: string }>(sql`select id from products where scope = 'public' order by id limit 2`);
  await ctx.db.execute(sql`insert into product_matches (product_id, ingredient_id, scope) values
    (${products[0]!.id}, ${source}, 'public'), (${products[0]!.id}, ${target}, 'public'), (${products[1]!.id}, ${source}, 'public')`);
  await ctx.db.execute(sql`insert into provider_product_mappings (provider_id, gtin, ingredient_id, name, package_label, usable_quantity, usable_unit)
    select id, ${String(10_000_000 + n++)}, ${source}, 'Prodotto', '1 kg', 1, 'kg' from price_providers limit 1`);
  const pantryId = await pantryOf(alice.c);
  await addLot(alice.c, pantryId, source);
  const both = await pantryOf(alice.c);
  await addLot(alice.c, both, source, "80");
  for (const [p, i] of [[pantryId, source], [both, source], [both, target]] as const) expect((await alice.c.req("PUT", `/pantries/${p}/staples/${i}`, {})).status).toBe(200);
  expect((await alice.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [source, target] })).status).toBe(200);
  await ctx.db.execute(sql`insert into avoided_ingredients (principal_id, ingredient_id) values (${bob.id}, ${source})`);
  const roomId = (await alice.c.req("POST", "/rooms", { displayName: "Alice" })).json.room.id as string;
  await ctx.db.execute(sql`insert into room_shared_items (room_id, member_id, ingredient_id, quantity_state, quantity, unit) select ${roomId}, id, ${source}, 'known', 1, 'g' from room_members where room_id = ${roomId}`);
  const child = await food(unique("figlio"), { parent: source, accepted: true, allergens: ["latte"] });
  const older = await food(unique("vecchio"));
  await merged(older, target).then((m) => undone(m.mergeId));
  await ctx.db.execute(sql`update ingredients set status = 'merged', merged_into_id = ${source} where id = ${older}`);
  const sourceName = (await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${source}`))[0]!.name;
  const saved = await alice.c.req("POST", "/recipes", recipe("Con la ricottina", `200 g di ${sourceName}`));
  expect(saved.status).toBe(201);
  const recipeId = saved.json.id as string;
  return { alice, bob, source, target, sourceName, pantryId, both, roomId, child, older, recipeId };
}

describe("merge", () => {
  newOperator();

  it("the preview is the merge: what moves, what stays, nothing written", async () => {
    const f = await fullPair();
    const before = await everything();
    const shown = await preview(f.source, f.target);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toContain("no-store");
    const parsed = MergePreview.parse(shown.json);
    if (!parsed.allowed) throw new Error(parsed.message);
    expect(await everything()).toEqual(before);
    expect(parsed.outcome).toMatchObject({
      moved: { aliases: 1, conversions: 1, products: 2, lots: 2, staples: 1, roomItems: 1, children: 1, redirects: 1 },
      left: { ...zero, aliases: 1, conversions: 1, products: 1, staples: 1 },
      conversionConflicts: [{ from: "cucchiaio", to: "g", size: null, kept: "15", left: "12" }],
      recipeLines: 1,
      addedAllergens: ["uova"],
      addedMayContain: ["sedano"],
      warnings: [],
    });
    expect(JSON.stringify(shown.json)).not.toContain(f.alice.id);
    expect(JSON.stringify(shown.json)).not.toContain("Con la ricottina");
    expect((await merged(f.source, f.target)).outcome).toEqual(parsed.outcome);
  });

  it("moves the rows, leaves the ones the target has, keeps recipes and revisions as written", async () => {
    const f = await fullPair();
    const lines = await onFood("recipe_ingredients", f.source);
    const lots = await onFood("pantry_lots", f.source);
    const { mergeId } = await merged(f.source, f.target);

    // Only the food of the lots changed: not their version, nor when they were written.
    expect(await onFood("pantry_lots", f.target)).toEqual(lots.map((l) => ({ ...l, ingredient_id: f.target })));
    expect(await onFood("pantry_lots", f.source)).toEqual([]);
    expect(await onFood("recipe_ingredients", f.source)).toEqual(lines);
    expect(lines).toHaveLength(1);
    expect(await foodRow(f.source)).toMatchObject({ status: "merged", into: f.target, owner: f.alice.id });
    expect(await foodRow(f.older)).toMatchObject({ status: "merged", into: f.target });
    expect(await foodRow(f.child)).toMatchObject({ parent: f.target, accepted: true });
    expect(await foodRow(f.target)).toMatchObject({ allergens: "{latte,uova}", may: "{soia,sedano}" });

    // Everyone reads the food that stayed.
    const targetName = (await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${f.target}`))[0]!.name;
    expect(((await f.alice.c.req("GET", `/recipes/${f.recipeId}`)).json as RecipeDetail).ingredients.map((l) => l.ingredient)).toEqual([{ id: f.target, name: targetName }]);
    expect(((await f.alice.c.req("GET", `/pantries/${f.pantryId}`)).json as PantryDetail).lots.map((l) => l.ingredient.id)).toEqual([f.target]);
    expect(((await f.bob.c.req("GET", "/me/dietary")).json as DietaryProfile).avoidedIngredients.map((i) => i.id)).toEqual([f.target]);
    // The proposal's name still finds the food for who wrote it, and says nothing to the others.
    const resolve = async (c: Client) => (await c.req("POST", "/ingredients/resolve", { names: [f.sourceName] })).json.items[0].ingredient?.id ?? null;
    expect([await resolve(f.alice.c), await resolve(f.bob.c)]).toEqual([f.target, null]);

    const [audit] = await ctx.db.execute<{ actor: string; action: string; resource: string; diff: { moved: { lots: Array<{ id: string }> } } }>(sql`
      select actor_principal_id as actor, action, resource_id as resource, diff from audit_events where id = ${mergeId}`);
    expect(audit).toMatchObject({ actor: opId, action: "catalog.ingredient.merge", resource: f.source });
    expect(audit!.diff.moved.lots.map((l) => l.id).sort()).toEqual(lots.map((l) => l.id).sort());
  });

  it("refuses two dimensions nothing connects, and accepts them with a conversion", async () => {
    const pieces = await food(unique("spicchio"), { dimension: "count" });
    const grams = await food(unique("aglio"));
    const no = await merge(pieces, grams);
    expect([no.status, no.json.error.code, no.json.error.details.reason]).toEqual([422, "MERGE_REFUSED", "dimensions"]);
    expect((await preview(pieces, grams)).json).toMatchObject({ allowed: false, reason: "dimensions" });
    expect(await foodRow(pieces)).toMatchObject({ status: "approved", into: null });
    await ctx.db.execute(sql`insert into unit_conversions (ingredient_id, from_unit, to_unit, factor, provenance) values (${pieces}, 'piece', 'g', 5, 'prova')`);
    await merged(pieces, grams);
  });

  it("warns, without refusing, when a dimension or the target's allergens are unknown", async () => {
    const a = await food(unique("ignoto"), { dimension: null, allergens: ["latte"] });
    const b = await food(unique("nonvisto"), { allergens: null });
    expect((await merged(a, b)).outcome).toMatchObject({ warnings: ["dimension_unknown", "allergens_unknown"], addedAllergens: [] });
    // Known ones on an unreviewed food would read as the whole list.
    expect(await foodRow(b)).toMatchObject({ allergens: null });
  });

  it("no chains and no cycles: not into itself, a proposal, a merged food, nor one of its own family", async () => {
    const a = await food(unique("primo"));
    const b = await food(unique("secondo"));
    const { c } = await person();
    const proposal = await propose(c, unique("proposta"));
    const child = await food(unique("sotto"), { parent: a });
    const grandchild = await food(unique("sottosotto"), { parent: child });
    const reason = async (x: string, y: string) => {
      const res = await merge(x, y);
      return [res.status, res.json.error.code, res.json.error.details?.reason ?? null];
    };
    expect(await reason(a, a)).toEqual([422, "MERGE_REFUSED", "same_food"]);
    expect(await reason(a, proposal)).toEqual([422, "MERGE_REFUSED", "target_not_public"]);
    expect(await reason(a, grandchild)).toEqual([422, "MERGE_REFUSED", "family"]);
    await merged(a, b);
    expect(await reason(b, a)).toEqual([409, "VERSION_CONFLICT", null]);
    expect(await reason(a, child)).toEqual([409, "VERSION_CONFLICT", null]);
    // Its family followed it, so b is now above.
    expect(await foodRow(child)).toMatchObject({ parent: b });
    expect(await reason(b, grandchild)).toEqual([422, "MERGE_REFUSED", "family"]);
    const d = await food(unique("terzo"));
    await merged(b, d);
    expect([(await foodRow(a))!.into, (await foodRow(b))!.into]).toEqual([d, d]);
    const [{ chains } = { chains: -1 }] = await ctx.db.execute<{ chains: number }>(sql`select count(*)::int as chains from ingredients i join ingredients t on t.id = i.merged_into_id where t.status = 'merged' and i.id in (${a}, ${b})`);
    expect(chains).toBe(0);
  });

  it("a parent stops accepting the food that gained an allergen, and the undo accepts it again", async () => {
    const parent = await food(unique("pasta"), { allergens: ["glutine"] });
    const target = await food(unique("pastina"), { parent, accepted: true, allergens: ["glutine"] });
    const source = await food(unique("pastauovo"), { allergens: ["glutine", "uova"] });
    const { mergeId } = await merged(source, target);
    expect(await foodRow(target)).toMatchObject({ accepted: false, allergens: "{glutine,uova}" });
    await undone(mergeId);
    expect(await foodRow(target)).toMatchObject({ accepted: true, allergens: "{glutine}" });
  });

  it("the same request twice is one merge, also at the same time; two opposite ones never make a loop", async () => {
    const a = await food(unique("doppio"));
    const b = await food(unique("singolo"));
    const both = await Promise.all([merge(a, b), merge(a, b)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]!.json).toEqual(both[1]!.json);
    expect((await merge(a.toUpperCase(), b.toUpperCase())).json).toEqual(both[0]!.json);
    const [{ events } = { events: 0 }] = await ctx.db.execute<{ events: number }>(sql`select count(*)::int as events from audit_events where action = 'catalog.ingredient.merge' and resource_id = ${a}`);
    expect(events).toBe(1);

    const x = await food(unique("ping"));
    const y = await food(unique("pong"));
    expect((await Promise.all([merge(x, y), merge(y, x)])).map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe("undo", () => {
  newOperator();

  it("every row is as it was", async () => {
    const f = await fullPair();
    const before = await everything();
    const { mergeId, outcome } = await merged(f.source, f.target);
    expect(await everything()).not.toEqual(before);
    const shown = UnmergeSchema.parse((await op.req("GET", `/operator/catalog/merges/${mergeId}/undo`)).json);
    const result = await undone(mergeId);
    expect(shown.outcome).toEqual(result);
    expect(result).toMatchObject({ restored: outcome.moved, left: zero, edited: 0, removedAllergens: ["uova"], removedMayContain: ["sedano"] });
    expect(await everything()).toEqual(before);
    // Twice: the first answer, and nothing more.
    expect((await undo(mergeId)).json.outcome).toEqual(result);
    expect(await everything()).toEqual(before);
    // And it can be merged again, with another event to undo.
    expect((await merged(f.source, f.target)).mergeId).not.toBe(mergeId);
  });

  it("two at the same time are one undo", async () => {
    const { mergeId } = await merged(await food(unique("insieme")), await food(unique("allora")));
    const both = await Promise.all([undo(mergeId), undo(mergeId)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both[0]!.json).toEqual(both[1]!.json);
  });

  it("keeps what was edited meanwhile, and says what did not come back", async () => {
    const { c, id: aliceId } = await person();
    const source = await propose(c, unique("orzo"));
    const target = await food(unique("orzoperlato"));
    const pantryId = await pantryOf(c);
    const edited = (await addLot(c, pantryId, source, "100")).lots[0]!;
    const second = await pantryOf(c);
    const goneLot = (await addLot(c, second, source, "200")).lots[0]!;
    const third = await pantryOf(c);
    const toppedLot = (await addLot(c, third, source, "300")).lots[0]!;
    expect((await c.req("PUT", `/pantries/${pantryId}/staples/${source}`, {})).status).toBe(200);
    const { mergeId } = await merged(source, target);

    // One lot corrected, one deleted, one with a new purchase of the food that stayed on top.
    const patched = await c.req("PATCH", `/pantries/${pantryId}/lots/${edited.id}`, { expectedVersion: edited.version, quantityState: "known", quantity: { value: "40", unit: "g" }, expiresOn: null, note: "corretto" });
    expect(patched.status).toBe(200);
    await ctx.db.execute(sql`delete from pantry_lots where id = ${goneLot.id}`);
    const bought = await c.req("POST", `/pantries/${third}/inventory-events`, { operationId: `spesa-${crypto.randomUUID()}`, type: "purchase", adjustments: [{ ingredientId: target, quantity: { value: "50", unit: "g" } }] });
    expect(bought.status).toBe(201);
    // A staple with a threshold written later, and a new lot of the food that stayed.
    expect((await c.req("PUT", `/pantries/${pantryId}/staples/${target}`, { threshold: { value: "250", unit: "g" } })).status).toBe(200);
    await addLot(c, second, target, "999");

    const result = await undone(mergeId);
    expect(result).toMatchObject({ edited: 2, restored: { lots: 1, staples: 1 }, left: { ...zero, lots: 2 } });
    const lot = async (id: string) => (await ctx.db.execute<{ food: string; quantity: string; note: string | null }>(sql`select ingredient_id as food, quantity::float8::text as quantity, note from pantry_lots where id = ${id}`))[0];
    expect(await lot(edited.id)).toEqual({ food: source, quantity: "40", note: "corretto" });
    expect(await lot(goneLot.id)).toBeUndefined();
    expect(await lot(toppedLot.id)).toEqual({ food: target, quantity: "350", note: null });
    expect(await onFood("pantry_staples", source)).toMatchObject([{ threshold_quantity: 250, threshold_unit: "g" }]);
    expect((await onFood("pantry_lots", target)).map((l) => Number(l.quantity)).sort()).toEqual([350, 999]);
    const [audit] = await ctx.db.execute<{ left: { lots: string[] } }>(sql`select diff->'left' as left from audit_events where action = 'catalog.ingredient.unmerge' and resource_id = ${source}`);
    expect(audit!.left.lots.sort()).toEqual([goneLot.id, toppedLot.id].sort());
    expect(JSON.stringify(result)).not.toContain(aliceId);
  });

  it("does not take a row that someone put on another food, or whose place is taken", async () => {
    const source = await food(unique("menta"));
    const target = await food(unique("mentuccia"));
    const third = await food(unique("altro"));
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values (${`spostato ${source}`}, ${source}, 'operatore'), (${`occupato ${source}`}, ${source}, 'operatore')`);
    const { mergeId } = await merged(source, target);
    await ctx.db.execute(sql`update ingredient_aliases set ingredient_id = ${third} where alias_normalized = ${`spostato ${source}`}`);
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values (${`occupato ${source}`}, ${source}, 'operatore')`);
    expect(await undone(mergeId)).toMatchObject({ restored: { aliases: 0 }, left: { aliases: 2 } });
    expect((await onFood("ingredient_aliases", third)).map((a) => a.alias_normalized)).toEqual([`spostato ${source}`]);
  });

  it("avoided foods: untouched ones go back, a list saved again keeps both, one taken off stays off", async () => {
    const [same, again, off] = [await person(), await person(), await person()];
    const source = await food(unique("capperi"));
    const target = await food(unique("cappero"));
    for (const p of [same, again, off]) expect((await p.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [source] })).status).toBe(200);
    const { mergeId } = await merged(source, target);
    expect((await again.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [target] })).status).toBe(200);
    expect((await off.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [] })).status).toBe(200);
    await undone(mergeId);
    const avoids = async (p: { c: Client }) => ((await p.c.req("GET", "/me/dietary")).json as DietaryProfile).avoidedIngredients.map((i) => i.id).sort();
    expect(await avoids(same)).toEqual([source]);
    expect(await avoids(again)).toEqual([source, target].sort());
    expect(await avoids(off)).toEqual([]);
  });

  it("one merge on top of another is undone from the last, and each step brings back its own rows", async () => {
    const { c } = await person();
    const a = await food(unique("grana"), { allergens: ["latte"] });
    const b = await food(unique("granone"));
    const d = await food(unique("granissimo"));
    const pantryId = await pantryOf(c);
    await addLot(c, pantryId, a);
    const before = await everything();
    const first = await merged(a, b);
    const middle = await everything();
    const second = await merged(b, d);
    const listed = async () => MergesSchema.parse((await op.req("GET", "/operator/catalog/merges?limit=1000")).json) as OperatorMerges;
    const find = async (id: string) => (await listed()).items.find((m) => m.id === id);
    expect(await find(first.mergeId)).toMatchObject({ source: { id: a }, target: { id: b }, blockedBy: { id: b } });
    expect((await find(second.mergeId))!.blockedBy).toBeNull();
    const no = await undo(first.mergeId);
    expect([no.status, no.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    await undone(second.mergeId);
    expect(await everything()).toEqual(middle);
    await undone(first.mergeId);
    expect(await everything()).toEqual(before);
    expect(await find(first.mergeId)).toBeUndefined();
  });

  it("an allergen two merged foods brought goes away only with the last of them", async () => {
    const target = await food(unique("crema"));
    const x = await food(unique("cremax"), { allergens: ["latte"] });
    const y = await food(unique("cremay"), { allergens: ["latte"], mayContain: ["soia"] });
    const mx = await merged(x, target);
    const my = await merged(y, target);
    expect(my.outcome.addedAllergens).toEqual([]);
    expect((await undone(mx.mergeId)).removedAllergens).toEqual([]);
    expect(await foodRow(target)).toMatchObject({ allergens: "{latte}", may: "{soia}" });
    expect(await undone(my.mergeId)).toMatchObject({ removedAllergens: ["latte"], removedMayContain: ["soia"] });
    expect(await foodRow(target)).toMatchObject({ allergens: "{}", may: "{}" });
  });
});

describe("the proposer deletes the account after the merge", () => {
  newOperator();

  it("lots, staples, shared items and avoided foods of the others stay", async () => {
    const alice = await person();
    const bob = await person();
    const source = await propose(alice.c, unique("farro"));
    const target = await food(unique("farrone"));
    // Bob's pantry, staple, avoided food and shared item on Alice's food, as a house and a room can leave them.
    const pantryId = await pantryOf(bob.c);
    await ctx.db.execute(sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit) values (${pantryId}, ${source}, 'known', 100, 'g')`);
    await ctx.db.execute(sql`insert into pantry_staples (pantry_id, ingredient_id) values (${pantryId}, ${source})`);
    await ctx.db.execute(sql`insert into avoided_ingredients (principal_id, ingredient_id) values (${bob.id}, ${source})`);
    const roomId = (await bob.c.req("POST", "/rooms", { displayName: "Bob" })).json.room.id as string;
    await ctx.db.execute(sql`insert into room_shared_items (room_id, member_id, ingredient_id, quantity_state) select ${roomId}, id, ${source}, 'present_unknown' from room_members where room_id = ${roomId}`);
    // Alice's own recipe still names her food.
    const name = (await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${source}`))[0]!.name;
    expect((await alice.c.req("POST", "/recipes", recipe("Farro", `100 g di ${name}`))).status).toBe(201);
    const { mergeId } = await merged(source, target);

    expect((await alice.c.req("DELETE", "/me/data", { confirm: true })).status).toBeLessThan(300);
    expect(await foodRow(source)).toBeUndefined();
    expect(await onFood("pantry_lots", target)).toHaveLength(1);
    expect(await onFood("pantry_staples", target)).toHaveLength(1);
    expect(await onFood("room_shared_items", target)).toHaveLength(1);
    expect(await onFood("avoided_ingredients", target)).toHaveLength(1);
    // Nothing to put back any more: said, not broken; and out of the list.
    const late = await undo(mergeId);
    expect([late.status, late.json.error.code]).toEqual([410, "GONE"]);
    expect((await op.req("GET", "/operator/catalog/merges?limit=1000")).json.items.some((m: { id: string }) => m.id === mergeId)).toBe(false);
    expect(await onFood("pantry_lots", target)).toHaveLength(1);
  });
});

describe("a write on the food while it is merged", () => {
  newOperator();

  it("waits for the merge and lands on the food that stayed", async () => {
    const { c, id: aliceId } = await person();
    const source = await propose(c, unique("miglio"));
    const target = await food(unique("miglione"));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // The merge as another connection does it, held open after its lock on the food.
    const merging = ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from ingredients where id = ${source} for update`);
      locked();
      await held;
      await tx.execute(sql`update ingredients set status = 'merged', merged_into_id = ${target} where id = ${source}`);
    });
    await isLocked;
    const reading = ctx.db.transaction((tx) => holdEffectiveIngredients(tx, [source], aliceId));
    const early = await Promise.race([reading.then(() => "read"), new Promise((r) => setTimeout(() => r("waiting"), 200))]);
    expect(early).toBe("waiting");
    release();
    await merging;
    expect((await reading).get(source)!.id).toBe(target);
  });

  it("many writes and a merge at once: no lot, staple or avoided food is left behind, none is lost", async () => {
    const { c } = await person();
    const source = await propose(c, unique("sorgo"));
    const target = await food(unique("sorgone"));
    const pantries = await Promise.all([1, 2, 3].map(() => pantryOf(c)));
    await addLot(c, pantries[0]!, source);
    const writes = pantries.flatMap((p) => [
      c.req("POST", `/pantries/${p}/lots`, { ingredientId: source, quantityState: "known", quantity: { value: "7", unit: "g" }, expiresOn: null, note: null }),
      c.req("PUT", `/pantries/${p}/staples/${source}`, {}),
    ]);
    // A write between the preview and the confirmation makes it stale: 409, and the operator looks again.
    const lookingAgain = async () => {
      for (let i = 0; ; i++) {
        const res = await merge(source, target);
        if (res.status !== 409 || i === 9) return res;
        expect(res.json.error).toMatchObject({ code: "VERSION_CONFLICT", message: expect.stringContaining("è cambiato che cosa si sposta") });
      }
    };
    const [done, ...rest] = await Promise.all([lookingAgain(), ...writes, c.req("PUT", "/me/dietary", { avoidedIngredientIds: [source] })]);
    expect(done!.status).toBe(201);
    expect(rest.map((r) => r.status).filter((x) => x >= 300)).toEqual([]);
    for (const t of ["pantry_lots", "pantry_staples", "avoided_ingredients"]) expect(await onFood(t, source), t).toEqual([]);
    expect(await onFood("pantry_lots", target)).toHaveLength(4);
    expect(await onFood("pantry_staples", target)).toHaveLength(3);
    expect(await onFood("avoided_ingredients", target)).toHaveLength(1);
  });
});

describe("who keeps the ids of foods outside their columns", () => {
  newOperator();

  it("a guest's needs, kept as JSON, follow the merge", async () => {
    const source = await food(unique("arachide"));
    const target = await food(unique("arachidina"));
    const needs = { allergens: [], avoidedIngredients: [{ id: source, name: "arachide" }, { id: target, name: "arachidina" }] };
    expect(await followNeeds(ctx.db, [needs, null])).toEqual([needs, null]);
    await merged(source, target);
    expect(await followNeeds(ctx.db, [needs, null])).toEqual([{ allergens: [], avoidedIngredients: [{ id: target, name: "arachide" }] }, null]);
  });

  it("a shopping list recalculated after the merge keeps the tick", async () => {
    const { c } = await person();
    const source = await propose(c, unique("cicerchia"));
    const target = await food(unique("cicerchiona"));
    const name = (await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${source}`))[0]!.name;
    const created = await c.req("POST", "/recipes", recipe("Zuppa", `300 g di ${name}`));
    const [{ v } = { v: "" }] = await ctx.db.execute<{ v: string }>(sql`select current_version_id as v from recipes where id = ${created.json.id}`);
    const inputs = { recipes: [{ recipeVersionId: v, targetYield: { kind: "servings", value: "2" } }], pantryId: null, salesContextId: DEMO_IDS.contextAlfa };
    const made = await c.req("POST", "/shopping-lists", { name: "Spesa", ...inputs });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = made.json as ShoppingList;
    const row = list.items.find((i) => i.content?.ingredientId === source)!;
    const ticked = await c.req("PUT", `/shopping-lists/${list.id}/items/${row.id}/check`, { checked: true });
    expect(ticked.status, JSON.stringify(ticked.json)).toBe(200);
    await merged(source, target);
    const plan = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, inputs);
    expect(plan.status, JSON.stringify(plan.json)).toBe(201);
    expect(plan.json.changes).toMatchObject([{ kind: "unchanged_checked", itemId: row.id }]);
    const applied = await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: plan.json.recalculationId, expectedVersion: plan.json.baseListVersion });
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    expect((applied.json as ShoppingList).items.map((i) => [i.id, i.checked, i.state])).toEqual([[row.id, true, "needed"]]);
  });
});

describe("the seed on merged foods", () => {
  newOperator();

  it("keeps the union of the allergens whatever the order of the file, and the target's own conversions", async () => {
    const dir = mkdtempSync(join(tmpdir(), "boh-merge-"));
    try {
      const items = [
        // The one that goes comes first in the file, the target after it.
        { key: "aa-mm-va", name: "mmvaprimo", dimension: "mass", department: "altro", aliases: [], allergens: ["latte"], mayContain: ["soia"] },
        { key: "bb-mm-resta", name: "mmrestasecondo", dimension: "mass", department: "altro", aliases: [], allergens: ["uova"], parent: "cc-mm-padre" },
        { key: "cc-mm-padre", name: "mmpadreterzo", dimension: "mass", department: "altro", aliases: [], allergens: ["uova"] },
      ];
      const file = join(dir, "ingredients.json");
      // The real seed's file stays whole: these are added to it.
      const real = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as unknown[];
      writeFileSync(file, JSON.stringify([...real, ...items]));
      await seedIngredients(ctx.db, file);
      const byKey = Object.fromEntries((await ctx.db.execute<{ key: string; id: string }>(sql`select key, id from ingredients where key like '%-mm-%'`)).map((r) => [r.key, r.id]));
      const [goes, stays, parent] = [byKey["aa-mm-va"]!, byKey["bb-mm-resta"]!, byKey["cc-mm-padre"]!];
      expect(await foodRow(stays)).toMatchObject({ parent, accepted: true });
      const { c } = await person();
      const proposal = await propose(c, unique("mmproposta"));
      await ctx.db.execute(sql`update ingredients set allergens = ${enumArray(["sedano"])} where id = ${proposal}`);
      const first = await merged(goes, stays);
      await merged(proposal, stays);

      await seedIngredients(ctx.db, file);
      expect(await foodRow(stays)).toMatchObject({ allergens: "{latte,uova,sedano}", may: "{soia}", accepted: false });
      expect(await foodRow(goes)).toMatchObject({ status: "merged", into: stays });

      const conversions = join(dir, "conversions.json");
      const conversion = (ingredient: string, from: string, factor: string) => ({ ingredient, from, to: "g", factor, provenance: "prova" });
      writeFileSync(conversions, JSON.stringify([conversion("bb-mm-resta", "tazza", "120"), conversion("aa-mm-va", "tazza", "90"), conversion("aa-mm-va", "ciotola", "300")]));
      await seedConversions(ctx.db, conversions);
      expect((await onFood("unit_conversions", stays)).map((x) => [x.from_unit_text, x.factor]).sort()).toEqual([["ciotola", 300], ["tazza", 120]]);

      // After the undo the file's two foods are apart again at the next start.
      await undone(first.mergeId);
      await seedIngredients(ctx.db, file);
      expect(await foodRow(goes)).toMatchObject({ status: "approved", allergens: "{latte}" });
      expect(await foodRow(stays)).toMatchObject({ allergens: "{uova,sedano}", may: "{}" });
      expect((await onFood("ingredient_aliases", goes)).map((a) => a.alias_normalized)).toEqual(["mmvaprimo"]);
      expect((await onFood("ingredient_aliases", stays)).filter((a) => a.source === "seed").map((a) => a.alias_normalized)).toEqual(["mmrestasecondo"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The file of the seed with some foods of our own added; `seed` runs it as a restart does. */
async function withSeed(items: Array<Record<string, unknown>>, work: (seed: (changed?: Array<Record<string, unknown>>) => Promise<unknown>, id: (key: string) => Promise<string>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "boh-merge-"));
  const real = JSON.parse(readFileSync(join(SEED_DATA_DIR, "ingredients.json"), "utf8")) as unknown[];
  const file = join(dir, "ingredients.json");
  const seed = (all = items) => {
    writeFileSync(file, JSON.stringify([...real, ...all.map((i) => ({ dimension: "mass", department: "altro", aliases: [], ...i }))]));
    return seedIngredients(ctx.db, file);
  };
  const id = async (key: string) => (await ctx.db.execute<{ id: string }>(sql`select id from ingredients where key = ${key}`))[0]!.id;
  try {
    await seed();
    await work(seed, id);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const nameOf = async (id: string) => (await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${id}`))[0]!.name;
const avoids = async (c: Client) => ((await c.req("GET", "/me/dietary")).json as DietaryProfile).avoidedIngredients.map((i) => i.id).sort();

describe("never a false «compatible»", () => {
  newOperator();

  /** What someone allergic reads on a recipe with that food. */
  async function reader(allergen: string, ingredientId: string) {
    const { c } = await person();
    expect((await c.req("PUT", "/me/dietary", { allergens: [allergen], avoidedIngredientIds: [] })).status).toBe(200);
    const made = await c.req("POST", "/recipes", recipe("Prova", `100 g di ${await nameOf(ingredientId)}`));
    expect(made.status).toBe(201);
    return async () => ((await c.req("GET", `/recipes/${made.json.id}`)).json as RecipeDetail).dietary?.status;
  }

  it("1. undoing S into T after a seed: S has again the allergens of what is merged into it", async () => {
    const key = unique("semenze");
    await withSeed([{ key, name: key, allergens: [] }], async (seed, id) => {
      const s1 = await id(key);
      const r = await food(unique("semenzenoci"), { allergens: ["frutta_a_guscio"] });
      const t1 = await food(unique("semenzealtre"));
      const child = await food(unique("semenzefiglie"), { parent: s1, accepted: true });
      const status = await reader("frutta_a_guscio", r);
      expect(await status()).toBe("incompatible");
      const first = await merged(r, s1);
      const second = await merged(s1, t1);
      await seed();
      await undone(second.mergeId);
      expect(await foodRow(s1)).toMatchObject({ status: "approved", allergens: "{frutta_a_guscio}" });
      expect(await foodRow(child)).toMatchObject({ parent: s1, accepted: true });
      expect(await status()).toBe("incompatible");
      expect((await undone(first.mergeId)).removedAllergens).toEqual(["frutta_a_guscio"]);
      expect(await foodRow(s1)).toMatchObject({ allergens: "{}" });
      expect(await status()).toBe("incompatible");
    });
  });

  it("2. into a food nobody reviewed: the known allergens become «può contenere», also for the seed, and go with the undo", async () => {
    const key = unique("salsone");
    await withSeed([{ key, name: key, mayContain: ["soia"] }], async (seed, id) => {
      const t1 = await id(key);
      const s1 = await food(unique("salsina"), { allergens: ["latte"], mayContain: ["uova"] });
      const status = await reader("latte", s1);
      const { mergeId, outcome } = await merged(s1, t1);
      expect(outcome).toMatchObject({ addedAllergens: [], addedMayContain: ["latte", "uova"], warnings: ["allergens_unknown"] });
      expect(await status()).toBe("incompatible");
      await seed();
      expect((await foodRow(t1))!.allergens).toBeNull();
      expect(await status()).toBe("incompatible");
      expect([...(await undone(mergeId)).removedMayContain].sort()).toEqual(["latte", "uova"]);
      expect(await foodRow(t1)).toMatchObject({ allergens: null, may: "{soia}" });
      expect(await status()).toBe("incompatible");
    });
  });

  it("2. the undo gives back to an unreviewed food what is merged into it", async () => {
    const r = await food(unique("ripienor"), { allergens: ["latte"] });
    const s1 = await food(unique("ripieno"), { allergens: null });
    const t1 = await food(unique("ripienot"), { allergens: null });
    await merged(r, s1);
    const { mergeId } = await merged(s1, t1);
    await ctx.db.execute(sql`update ingredients set may_contain = '{}' where id = ${s1}`);
    await undone(mergeId);
    expect(await foodRow(s1)).toMatchObject({ allergens: null, may: "{latte}" });
  });

  it("an allergen the file declares meanwhile stays after the undo", async () => {
    const key = unique("budinone");
    await withSeed([{ key, name: key, allergens: [] }], async (seed, id) => {
      const t1 = await id(key);
      const { mergeId } = await merged(await food(unique("budinino"), { allergens: ["latte"] }), t1);
      await seed([{ key, name: key, allergens: ["latte"] }]);
      expect((await undone(mergeId)).removedAllergens).toEqual([]);
      expect(await foodRow(t1)).toMatchObject({ allergens: "{latte}" });
    });
  });

  it("3. a child accepted while its parent had the allergen is not accepted once the undo takes it away", async () => {
    const t1 = await food(unique("biscotto"));
    const s1 = await food(unique("biscottolatte"), { allergens: ["latte"] });
    const { mergeId } = await merged(s1, t1);
    const milky = await food(unique("biscottopanna"), { parent: t1, accepted: true, allergens: ["latte"] });
    const plain = await food(unique("biscottosecco"), { parent: t1, accepted: true });
    await undone(mergeId);
    expect(await foodRow(milky)).toMatchObject({ parent: t1, accepted: false });
    expect(await foodRow(plain)).toMatchObject({ parent: t1, accepted: true });
  });

  it("4. who avoided both and saved their list again avoids both after the undo; who took them off, neither", async () => {
    const [again, off, chosen] = [await person(), await person(), await person()];
    const [s1, t1] = [await food(unique("aneto")), await food(unique("anetone"))];
    for (const p of [again, off]) expect((await p.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [s1, t1] })).status).toBe(200);
    const { mergeId } = await merged(s1, t1);
    expect((await again.c.req("PUT", "/me/dietary", { avoidedIngredientIds: await avoids(again.c) })).status).toBe(200);
    expect((await off.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [] })).status).toBe(200);
    // Written while the two were one: it meant both.
    expect((await chosen.c.req("PUT", "/me/dietary", { avoidedIngredientIds: [s1] })).status).toBe(200);
    await undone(mergeId);
    expect(await avoids(again.c)).toEqual([s1, t1].sort());
    expect(await avoids(chosen.c)).toEqual([s1, t1].sort());
    expect(await avoids(off.c)).toEqual([]);
    // The register says who avoided both and does no more, and nobody else.
    const [audit] = await ctx.db.execute<{ avoided: string[] }>(sql`select diff->'left'->'avoided' as avoided from audit_events where action = 'catalog.ingredient.unmerge' and resource_id = ${s1}`);
    expect(audit!.avoided).toEqual([off.id]);
  });

  it("9. warns when nobody reviewed the food that goes, with what is known of the one that stays", async () => {
    const s1 = await food(unique("misterioso"), { allergens: null });
    const t1 = await food(unique("noto"), { allergens: ["latte"], mayContain: ["soia"] });
    expect((await preview(s1, t1)).json.outcome).toMatchObject({ warnings: ["source_allergens_unknown"], targetAllergens: ["latte"], targetMayContain: ["soia"] });
    expect((await preview(t1, s1)).json.outcome).toMatchObject({ warnings: ["allergens_unknown"], targetAllergens: null });
  });

  it("a seed that stops half way leaves the allergens of the merges in force", async () => {
    const key = unique("focaccione");
    await withSeed([{ key, name: key, allergens: [] }], async (seed, id) => {
      const t1 = await id(key);
      await merged(await food(unique("focaccina"), { allergens: ["glutine"] }), t1);
      const { id: aliceId } = await person();
      const taken = `file-${unique("occupata")}`;
      await food(taken, { key: taken, owner: aliceId });
      await expect(seed([{ key, name: key, allergens: [] }, { key: taken, name: taken, allergens: [] }])).rejects.toThrow(/privato/);
      expect(await foodRow(t1)).toMatchObject({ allergens: "{glutine}" });
    });
  });
});

describe("recipe lines written or linked during the merge", () => {
  newOperator();

  /** Two public foods, the one that goes with milk and a synonym; the matcher knows both by name. */
  async function pair(word: string, over: FoodOver = {}) {
    const [sName, tName] = [unique(`${word}esse`), unique(`${word}ti`)];
    const [s1, t1] = [await food(sName, { allergens: ["latte"], ...over }), await food(tName)];
    if (!over.owner) await synonym(s1, sName);
    await synonym(t1, tName);
    return { sName, tName, s1, t1 };
  }
  const synonym = (id: string, text: string, owner: string | null = null) =>
    ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id) values (${text}, ${id}, ${owner ? "private" : "public"}, ${owner})`);
  async function allergic() {
    const p = await person();
    expect((await p.c.req("PUT", "/me/dietary", { allergens: ["latte"], avoidedIngredientIds: [] })).status).toBe(200);
    return p;
  }
  /** One line of 100 g for each name, on `ids[i]` when the person chose it. */
  const body = (names: string[], ids: Array<string | null> = [], visibility = "private") => {
    const input = recipe(unique("Ricetta"), names.map((x) => `100 g di ${x}`).join("\n"));
    return { ...input, visibility, ingredients: input.ingredients.map((l, i) => ({ ...l, ingredientId: ids[i] ?? null })) };
  };
  async function save(c: Client, names: string[], ids: Array<string | null> = [], visibility = "private") {
    const res = await c.req("POST", "/recipes", body(names, ids, visibility));
    expect([res.status, res.json?.error?.message]).toEqual([201, undefined]);
    return res.json as RecipeDetail;
  }
  const read = async (c: Client, id: string) => {
    const r = (await c.req("GET", `/recipes/${id}`)).json as RecipeDetail;
    return { status: r.dietary?.status, foods: r.ingredients.map((l) => l.ingredient?.id ?? null), texts: r.ingredients.map((l) => l.rawText), versions: r.versions.length };
  };

  it("a line with the name or a synonym of the food that comes back goes with it; the text never changes", async () => {
    const { sName, tName, s1, t1 } = await pair("brinco");
    const other = unique("brincosinonimo");
    await synonym(s1, other);
    const { c } = await allergic();
    const before = await save(c, [tName]);
    const { mergeId } = await merged(s1, t1);
    const made = await save(c, [sName, other]);
    const chosen = await save(c, [sName], [t1]);
    const own = await save(c, [tName]);
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [t1, t1] });
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 3, unclear: 0 });
    expect(await read(c, made.id)).toEqual({ status: "incompatible", foods: [s1, s1], texts: [`100 g di ${sName}`, `100 g di ${other}`], versions: 1 });
    expect(await read(c, chosen.id)).toMatchObject({ status: "incompatible", foods: [s1] });
    for (const r of [before, own]) expect(await read(c, r.id)).toMatchObject({ status: "compatible", foods: [t1] });
    // What the choice taught is the name of the other food too: the next recipe reads it right.
    expect(await read(c, (await save(c, [sName])).id)).toMatchObject({ status: "incompatible", foods: [s1] });
    // Twice is once.
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 3, unclear: 0 });
  });

  it("a line the re-reading job linked during the merge goes back too", async () => {
    const { c } = await allergic();
    const name = unique("lorvoesse");
    const made = await save(c, [name]);
    expect((await read(c, made.id)).foods).toEqual([null]);
    const s1 = await food(name, { allergens: ["latte"] });
    await synonym(s1, name);
    const t1 = await food(unique("lorvoti"));
    const { mergeId } = await merged(s1, t1);
    await relinkRecipeLines(ctx.db, { apply: true });
    expect((await read(c, made.id)).foods).toEqual([t1]);
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 1, unclear: 0 });
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [s1] });
  });

  it("a line reviewed during the merge that was on the food that comes back goes back to it", async () => {
    const { sName, s1, t1 } = await pair("tamigno");
    const { c } = await allergic();
    const made = await save(c, [`${sName}`]);
    const strange = unique("telanostra");
    await ctx.db.execute(sql`update recipe_ingredients set name = ${strange}, raw_text = ${strange}, review_candidate_ids = '{}', review_marked_at = now() where id = ${made.ingredients[0]!.id}`);
    const { mergeId } = await merged(s1, t1);
    expect((await c.req("PUT", `/recipes/${made.id}/lines/${made.ingredients[0]!.id}/review`, { ingredientId: null })).status).toBe(200);
    expect(await onFood("recipe_ingredients", t1)).toHaveLength(1);
    await undone(mergeId);
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [s1], texts: [strange] });
  });

  it("a name of both, or of neither, is to check: never «compatible», nor in the next recipe", async () => {
    const { s1, t1 } = await pair("pelvio");
    const both = unique("pelvioentrambi");
    await synonym(s1, both);
    await synonym(t1, both);
    const neither = unique("segretodellanonna");
    const { c } = await allergic();
    const { mergeId } = await merged(s1, t1);
    const two = await save(c, [both], [t1]);
    const none = await save(c, [neither], [t1]);
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 0, unclear: 2 });
    for (const [r, name] of [[two, both], [none, neither]] as const) {
      expect(await read(c, r.id)).toEqual({ status: "unverified", foods: [null], texts: [`100 g di ${name}`], versions: 1 });
    }
    // The job finds nothing sure in them, and neither does the next recipe with that name.
    await relinkRecipeLines(ctx.db, { apply: true });
    expect((await read(c, none.id)).status).toBe("unverified");
    expect((await read(c, two.id)).status).toBe("unverified");
    expect((await read(c, (await save(c, [neither])).id)).status).toBe("unverified");
  });

  it("a recipe saved again during the merge keeps the food each line had before it", async () => {
    const { tName, s1, t1 } = await pair("grusco");
    const [mine, hers] = [unique("quellabuona"), unique("quellacattiva")];
    const { c } = await allergic();
    const made = await save(c, [mine, hers, tName], [t1, s1, s1]);
    const { mergeId } = await merged(s1, t1);
    const again = await c.req("POST", `/recipes/${made.id}/versions`, { expectedVersion: made.version, visibility: "private", recipe: { ...body([mine, hers, tName], [t1, t1, t1]), title: made.title } });
    expect([again.status, again.json?.error?.message]).toEqual([201, undefined]);
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 2, unclear: 0 });
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [t1, s1, s1], versions: 2 });
  });

  it("a proposal takes back only its author's private recipes: a public one can't name it, the others' are not its own", async () => {
    const author = await allergic();
    const other = await person();
    const name = unique("mervo");
    const s1 = await propose(author.c, name);
    const tName = unique("mervoti");
    const t1 = await food(tName);
    await synonym(t1, tName);
    const { mergeId } = await merged(s1, t1);
    const own = await save(author.c, [name], [t1]);
    const open = await save(author.c, [name], [t1], "public");
    const theirs = await save(other.c, [name], [t1]);
    expect((await undone(mergeId)).recipeLines).toEqual({ restored: 1, unclear: 1 });
    expect((await read(author.c, own.id)).foods).toEqual([s1]);
    expect(await read(author.c, open.id)).toMatchObject({ foods: [null], status: "unverified" });
    expect((await read(other.c, theirs.id)).foods).toEqual([t1]);
    expect((await read(other.c, (await save(other.c, [name])).id)).foods).toEqual([t1]);
  });

  it("merges one on top of another: each undo takes its own lines", async () => {
    const first = await pair("soldo");
    const { sName: rName, s1: r1, tName: sName, t1: s1 } = first;
    const tName = unique("soldoterzo");
    const t1 = await food(tName);
    await synonym(t1, tName);
    const { c } = await allergic();
    const one = await merged(r1, s1);
    const two = await merged(s1, t1);
    const made = await save(c, [rName, sName, tName]);
    expect((await read(c, made.id)).foods).toEqual([t1, t1, t1]);
    await undone(two.mergeId);
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [s1, s1, t1] });
    await undone(one.mergeId);
    expect(await read(c, made.id)).toMatchObject({ status: "incompatible", foods: [r1, s1, t1] });
  });

  it("the names of another food merged there meanwhile stay, for its own undo", async () => {
    const { s1, t1 } = await pair("fiulo");
    const { c, id: alice } = await allergic();
    const x1 = await food(unique("fiuletto"), { allergens: ["latte"] });
    const learned = unique("fiulettomio");
    await synonym(x1, learned, alice);
    const one = await merged(s1, t1);
    const two = await merged(x1, t1);
    const made = await save(c, [learned]);
    expect((await undone(one.mergeId)).recipeLines).toEqual({ restored: 0, unclear: 0 });
    expect(await read(c, made.id)).toMatchObject({ foods: [t1], status: "incompatible" });
    await undone(two.mergeId);
    expect(await read(c, made.id)).toMatchObject({ foods: [x1], status: "incompatible" });
    expect(await onFood("ingredient_aliases", x1)).toHaveLength(1);
  });

  it("a recipe being saved when the undo starts is waited for, and goes back too", async () => {
    const { sName, s1, t1 } = await pair("dranto");
    const { c, id: alice } = await allergic();
    const made = await save(c, ["acqua"]);
    const { mergeId } = await merged(s1, t1);
    let undoing: ReturnType<typeof undone> | undefined;
    await ctx.db.transaction(async (tx) => {
      await saveRecipeVersion(tx, { recipeId: made.id, revision: 2, input: RecipeInput.parse(body([sName])), principalId: alice });
      undoing = undone(mergeId);
      undoing.catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
    });
    expect((await undoing!).recipeLines).toEqual({ restored: 1, unclear: 0 });
    expect(await read(c, made.id)).toMatchObject({ foods: [s1], status: "incompatible" });
  });

  it("the re-reading job does not write what it decided before an undo", async () => {
    const { c } = await allergic();
    const name = unique("quarpo");
    const made = await save(c, [name]);
    const s1 = await food(name, { allergens: ["latte"] });
    await synonym(s1, name);
    const { mergeId } = await merged(s1, await food(unique("quarpoti")));
    let job: Promise<unknown> | undefined;
    // The undo happens after the job has read, before it writes: whoever holds the names makes it wait.
    await ctx.db.transaction(async (tx) => {
      await lockVocabulary(tx);
      job = relinkRecipeLines(ctx.db, { apply: true });
      await new Promise((r) => setTimeout(r, 1500));
      const { undoMerge } = await import("../src/catalog/merge.ts");
      await undoMerge(tx, { id: opId, scope: "catalogue" }, mergeId, null);
    });
    await job;
    expect((await read(c, made.id)).foods).toEqual([null]);
    await relinkRecipeLines(ctx.db, { apply: true });
    expect(await read(c, made.id)).toMatchObject({ foods: [s1], status: "incompatible" });
  });
});

describe("nobody's things go to somebody else, nor disappear", () => {
  newOperator();

  it("4. a staple on both foods: marked again during the merge, the undo gives back the one that was put aside", async () => {
    const { c } = await person();
    const [s1, t1] = [await food(unique("farrina")), await food(unique("farrinona"))];
    const [kept, dropped] = [await pantryOf(c), await pantryOf(c)];
    for (const p of [kept, dropped]) {
      expect((await c.req("PUT", `/pantries/${p}/staples/${s1}`, { threshold: { value: "200", unit: "g" } })).status).toBe(200);
      expect((await c.req("PUT", `/pantries/${p}/staples/${t1}`, { threshold: { value: "500", unit: "g" } })).status).toBe(200);
    }
    const { mergeId } = await merged(s1, t1);
    expect((await c.req("PUT", `/pantries/${kept}/staples/${t1}`, { threshold: { value: "700", unit: "g" } })).status).toBe(200);
    expect((await c.req("DELETE", `/pantries/${dropped}/staples/${t1}`)).status).toBe(204);
    expect(await undone(mergeId)).toMatchObject({ restored: { staples: 1 }, left: { staples: 1 } });
    expect(await onFood("pantry_staples", s1)).toMatchObject([{ pantry_id: kept, threshold_quantity: 200, threshold_unit: "g" }]);
    expect(await onFood("pantry_staples", t1)).toMatchObject([{ pantry_id: kept, threshold_quantity: 700 }]);
  });

  it("5. a purchase begun before the merge and ended after it stays on the food that was bought", async () => {
    const { c } = await person();
    const s1 = await propose(c, unique("lenticchia"));
    const t1 = await food(unique("lenticchiona"));
    const pantryId = await pantryOf(c);
    const lot = (await addLot(c, pantryId, s1, "300")).lots[0]!;
    const { fingerprint } = (await preview(s1, t1)).json;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const holder = ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from pantries where id = ${pantryId} for update`);
      await held;
    });
    const waiting = async (n: number) => {
      for (let i = 0; i < 200; i++) {
        const [w] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (w!.n >= n) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("nobody waits for the pantry");
    };
    // The merge is first in the queue for the pantry; the purchase has begun, and waits behind it.
    const merging = op.req("POST", "/operator/catalog/merges", { sourceId: s1, targetId: t1, fingerprint });
    await waiting(1);
    const buying = c.req("POST", `/pantries/${pantryId}/inventory-events`, { operationId: `spesa-${crypto.randomUUID()}`, type: "purchase", adjustments: [{ ingredientId: t1, quantity: { value: "50", unit: "g" } }] });
    await waiting(2);
    release();
    await holder;
    const [done, bought] = await Promise.all([merging, buying]);
    expect([done.status, bought.status]).toEqual([201, 201]);
    expect((await onFood("pantry_lots", t1)).map((l) => [l.id, Number(l.quantity)])).toEqual([[lot.id, 350]]);
    expect(await undone(done.json.mergeId)).toMatchObject({ restored: { lots: 0 }, left: { lots: 1 } });
    expect(await onFood("pantry_lots", s1)).toEqual([]);
  });

  it("8. a package opened during the merge goes back with the rest of its lot, unless something was bought on top", async () => {
    const { c } = await person();
    const s1 = await propose(c, unique("passata"));
    const t1 = await food(unique("passatona"));
    const open = async (pantryId: string, pkg: { value: string; unit: string }) => {
      const res = await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId: s1, quantityState: "known", quantity: { value: "1000", unit: "g" }, packageQuantity: pkg, expiresOn: null, note: null });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      return (res.json as PantryDetail).lots[0]!;
    };
    const [clean, topped] = [await pantryOf(c), await pantryOf(c)];
    const lots = [await open(clean, { value: "250", unit: "g" }), await open(topped, { value: "250", unit: "g" })];
    const { mergeId } = await merged(s1, t1);
    for (const [i, p] of [clean, topped].entries()) {
      const res = await c.req("POST", `/pantries/${p}/lots/${lots[i]!.id}/open`, { expectedVersion: lots[i]!.version });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    }
    expect((await c.req("POST", `/pantries/${topped}/inventory-events`, { operationId: `spesa-${crypto.randomUUID()}`, type: "purchase", adjustments: [{ ingredientId: t1, quantity: { value: "50", unit: "g" } }] })).status).toBe(201);
    expect(await onFood("pantry_lots", t1)).toHaveLength(4);
    expect(await undone(mergeId)).toMatchObject({ restored: { lots: 2 }, left: { lots: 2 } });
    expect((await onFood("pantry_lots", s1)).map((l) => [l.pantry_id, Number(l.quantity)]).sort()).toEqual([[clean, 250], [clean, 750]]);
    expect((await onFood("pantry_lots", t1)).map((l) => l.pantry_id)).toEqual([topped, topped]);
  });
});

describe("the confirmation is of what was on screen", () => {
  newOperator();

  it("409 when the merge, or its undo, would do something else by now; the same request again is still one", async () => {
    const { c } = await person();
    const s1 = await propose(c, unique("ceciata"));
    const t1 = await food(unique("ceciona"));
    const pantryId = await pantryOf(c);
    const old = (await preview(s1, t1)).json.fingerprint as string;
    await addLot(c, pantryId, s1);
    const post = (fingerprint: string) => op.req("POST", "/operator/catalog/merges", { sourceId: s1, targetId: t1, fingerprint });
    const stale = await post(old);
    expect([stale.status, stale.json.error.code, stale.json.error.retryable]).toEqual([409, "VERSION_CONFLICT", true]);
    expect(await foodRow(s1)).toMatchObject({ status: "pending", into: null });
    const fresh = (await preview(s1, t1)).json.fingerprint as string;
    const done = await post(fresh);
    expect(done.status).toBe(201);
    expect([(await post(fresh)).status, (await op.req("POST", "/operator/catalog/merges", { sourceId: s1, targetId: t1 })).status]).toEqual([200, 422]);

    const back = `/operator/catalog/merges/${done.json.mergeId}/undo`;
    const seenUndo = (await op.req("GET", back)).json.fingerprint as string;
    await ctx.db.execute(sql`delete from pantry_lots where pantry_id = ${pantryId}`);
    const late = await op.req("POST", back, { fingerprint: seenUndo });
    expect([late.status, late.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await foodRow(s1)).toMatchObject({ status: "merged" });
    const now = (await op.req("GET", back)).json.fingerprint as string;
    expect([(await op.req("POST", back, { fingerprint: now })).status, (await op.req("POST", back, { fingerprint: now })).status]).toEqual([200, 200]);
  });

  it("never says that somebody avoids the food: with one person it would say who proposed it", async () => {
    const { c } = await person();
    const s1 = await propose(c, unique("cumino"));
    const t1 = await food(unique("cuminone"));
    const before = (await preview(s1, t1)).json;
    expect((await c.req("PUT", "/me/dietary", { avoidedIngredientIds: [s1] })).status).toBe(200);
    const after = (await preview(s1, t1)).json;
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toContain("avoided");
    const { mergeId } = await merged(s1, t1);
    expect(JSON.stringify((await op.req("GET", `/operator/catalog/merges/${mergeId}/undo`)).json)).not.toContain("avoided");
  });
});
