import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DietaryProfile, IngredientResolution, PantryDetail, RecipeDetail } from "@boh/contracts";
import { DEMO_IDS, loadEffectiveIngredients, loadPublicIngredientsByKey, seedConversions, seedIngredients, seedTags } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compatibilityData, loadDietaryProfile } from "../src/dietary/service.ts";
import { loadEngineLines, loadExclusions, loadPantryLots } from "../src/pricing/quote-service.ts";
import { productIngredients } from "../src/pricing/visibility.ts";
import { readConstraints, readLots, sharedItems } from "../src/rooms/service.ts";
import { seasonalProduce } from "../src/routes/recommendations.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 2 of alimenti.md §10: every reader of `ingredients` follows a merge redirect, shows a
 * private ingredient only to its owner and a pending one only to who proposed it. Nothing writes
 * those states yet (step 9), so the rows here are synthetic, inserted straight into the database.
 */

const TOKEN = "token-di-prova-abbastanza-lungo-0123456789";
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let owner: Client;
let other: Client;
let ownerId: string;
let otherId: string;
const id: Record<string, string> = {};

async function account(): Promise<{ c: Client; principalId: string }> {
  const c = new Client(ctx.app);
  const me = await c.guest();
  const principalId = me.json.principalId as string;
  await ctx.db.execute(sql`update principals set kind = 'account' where id = ${principalId}`);
  return { c, principalId };
}

async function ingredient(key: string, over: { status?: string; owner?: string | null; into?: string | null; allergens?: string[] | null; season?: number[] | null } = {}) {
  const allergens = over.allergens === undefined ? sql`'{}'::allergen[]` : over.allergens === null ? sql`null` : sql`${`{${over.allergens.join(",")}}`}::allergen[]`;
  const season = over.season ? sql`${`{${over.season.join(",")}}`}::int[]` : sql`null`;
  const [row] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, status, owner_principal_id, merged_into_id, allergens, season_months)
    values (${key}, ${key.replace(/-/g, "")}, 'mass', ${over.status ?? "approved"}, ${over.owner ?? null}, ${over.into ?? null}, ${allergens}, ${season})
    returning id`);
  id[key] = row!.id;
  // A public alias for every one of them: the ingredient's own state must hide it, not the alias.
  await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, source) values (${key.replace(/-/g, "")}, ${row!.id}, 'seed')`);
  return row!.id;
}

const recipeBody = (title: string, lines: string, visibility: "private" | "public" = "private") => ({
  title,
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 10, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  difficulty: "easy",
  categories: ["primi"],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(lines),
  steps: parseStepsText("Mescola."),
  visibility,
});

async function versionOf(recipeId: string): Promise<string> {
  const [r] = await ctx.db.execute<{ v: string }>(sql`select current_version_id as v from recipes where id = ${recipeId}`);
  return r!.v;
}

/** Point one line of a revision at an ingredient, as a later release could have written it. */
async function pointLine(versionId: string, name: string, ingredientId: string) {
  await ctx.db.execute(sql`update recipe_ingredients set ingredient_id = ${ingredientId}, resolution_status = 'inferred' where recipe_version_id = ${versionId} and name = ${name}`);
}

beforeAll(async () => {
  ctx = await createTestContext({ env: { INGEST_TOKEN: TOKEN } });
  await seedTags(ctx.db);
  ({ c: owner, principalId: ownerId } = await account());
  ({ c: other, principalId: otherId } = await account());
  // zzbersaglio: public, approved, with gluten and a season. zzunito was merged into it.
  await ingredient("zz-bersaglio", { allergens: ["glutine"], season: [6, 7, 8] });
  await ingredient("zz-unito", { status: "merged", into: id["zz-bersaglio"], allergens: [] });
  // The owner's private ingredient (with gluten), and the owner's pending proposal.
  await ingredient("zz-privato", { owner: ownerId, allergens: ["glutine"], season: [1, 2] });
  await ingredient("zz-attesa", { status: "pending", owner: ownerId });
  // Someone else's private ingredient; a pending one with nobody behind it.
  await ingredient("zz-altrui", { owner: otherId });
  await ingredient("zz-orfano", { status: "pending" });
  // A chain (forbidden by §3.6, read as nothing) and a cycle.
  await ingredient("zz-catena", { status: "merged", into: id["zz-unito"] });
  await ingredient("zz-giro-a");
  await ingredient("zz-giro-b", { status: "merged", into: id["zz-giro-a"] });
  await ctx.db.execute(sql`update ingredients set status = 'merged', merged_into_id = ${id["zz-giro-b"]} where id = ${id["zz-giro-a"]}`);
  // The same alias on the merged ingredient and on its target: one candidate, not two.
  await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id) values ('zzdoppio', ${id["zz-unito"]}), ('zzdoppio', ${id["zz-bersaglio"]})`);
});
afterAll(async () => ctx?.dispose());

describe("the shared reader (packages/db/src/ingredients.ts)", () => {
  it("follows one redirect, hides private and pending ones from others, never follows a chain or a cycle", async () => {
    const all = Object.values(id);
    const asOwner = await loadEffectiveIngredients(ctx.db, all, ownerId);
    const asOther = await loadEffectiveIngredients(ctx.db, all, otherId);
    const asGuest = await loadEffectiveIngredients(ctx.db, all, null);
    const read = (m: Map<string, { id: string }>) => Object.fromEntries(Object.entries(id).map(([k, v]) => [k, m.get(v)?.id ?? null]));
    const b = id["zz-bersaglio"]!;
    expect(read(asOwner)).toEqual({
      "zz-bersaglio": b, "zz-unito": b, "zz-privato": id["zz-privato"], "zz-attesa": id["zz-attesa"],
      "zz-altrui": null, "zz-orfano": null, "zz-catena": null, "zz-giro-a": null, "zz-giro-b": null,
    });
    expect(read(asOther)).toMatchObject({ "zz-bersaglio": b, "zz-unito": b, "zz-privato": null, "zz-attesa": null, "zz-altrui": id["zz-altrui"], "zz-orfano": null });
    expect(read(asGuest)).toMatchObject({ "zz-bersaglio": b, "zz-unito": b, "zz-privato": null, "zz-attesa": null, "zz-altrui": null, "zz-orfano": null });
    expect(asOwner.get(id["zz-unito"]!)).toMatchObject({ canonicalName: "zzbersaglio", allergens: ["glutine"] });
  });

  it("reads catalogue keys as the public ingredient they went into", async () => {
    const byKey = await loadPublicIngredientsByKey(ctx.db, ["zz-unito", "zz-privato", "zz-attesa", "zz-orfano", "zz-catena", "aglio"]);
    expect([...byKey.keys()].sort()).toEqual(["aglio", "zz-unito"]);
    expect(byKey.get("zz-unito")!.id).toBe(id["zz-bersaglio"]);
  });
});

describe("names to ingredients: /ingredients/resolve and /ingredients/suggest", () => {
  const names = ["zzunito", "zzdoppio", "zzprivato", "zzattesa", "zzaltrui", "zzorfano", "zzcatena", "zzgiroa"];
  const resolve = async (c: Client) => {
    const res = await c.req("POST", "/ingredients/resolve", { names });
    expect(res.status).toBe(200);
    return Object.fromEntries((res.json.items as IngredientResolution[]).map((r) => [r.name, r.ingredient?.name ?? r.status]));
  };

  it("an alias finds what its ingredient reads as for the caller", async () => {
    expect(await resolve(owner)).toEqual({
      zzunito: "zzbersaglio", zzdoppio: "zzbersaglio", zzprivato: "zzprivato", zzattesa: "zzattesa",
      zzaltrui: "unresolved", zzorfano: "unresolved", zzcatena: "unresolved", zzgiroa: "unresolved",
    });
    expect(await resolve(other)).toMatchObject({ zzunito: "zzbersaglio", zzprivato: "unresolved", zzattesa: "unresolved", zzaltrui: "zzaltrui" });
    expect(await resolve(new Client(ctx.app))).toMatchObject({ zzunito: "zzbersaglio", zzprivato: "unresolved", zzaltrui: "unresolved" });
  });

  it("the picker offers a merged name as its target, and private or pending ones only to their owner", async () => {
    const suggest = async (c: Client, q: string) => ((await c.req("GET", `/ingredients/suggest?q=${q}`)).json.items as Array<{ name: string }>).map((i) => i.name).sort();
    expect(await suggest(owner, "zz")).toEqual(["zzattesa", "zzbersaglio", "zzprivato"]);
    expect(await suggest(other, "zz")).toEqual(["zzaltrui", "zzbersaglio"]);
    expect(await suggest(new Client(ctx.app), "zzun")).toEqual(["zzbersaglio"]);
  });
});

describe("recipes: saving, the page, allergies, season", () => {
  let privateRecipe: string;
  let publicRecipe: string;

  it("a private recipe uses the owner's own ingredients; a public one only public approved ones; a chosen merged one is stored as its target", async () => {
    const body = recipeBody("Prova zz privata", "100 g di zzunito\n50 g di zzprivato\n20 g di zzattesa\n10 g di zzaltrui\n5 g di zzcatena");
    body.ingredients[0]!.ingredientId = id["zz-unito"]!; // chosen by hand: stored as the target
    body.ingredients[3]!.ingredientId = id["zz-altrui"]!; // someone else's: not a choice
    const created = await owner.req("POST", "/recipes", body);
    expect(created.status).toBe(201);
    privateRecipe = created.json.id;
    const lines = (created.json as RecipeDetail).ingredients.map((l) => [l.name, l.ingredient?.name ?? null, l.resolutionStatus]);
    expect(lines).toEqual([
      ["zzunito", "zzbersaglio", "confirmed"],
      ["zzprivato", "zzprivato", "inferred"],
      ["zzattesa", "zzattesa", "inferred"],
      ["zzaltrui", null, "unresolved"],
      ["zzcatena", null, "unresolved"],
    ]);
    const [stored] = await ctx.db.execute<{ id: string }>(sql`select ingredient_id as id from recipe_ingredients where recipe_version_id = ${await versionOf(privateRecipe)} and position = 0`);
    expect(stored!.id).toBe(id["zz-bersaglio"]);

    const pub = await owner.req("POST", "/recipes", recipeBody("Prova zz pubblica", "100 g di zzunito\n50 g di zzprivato\n20 g di zzattesa", "public"));
    expect(pub.status).toBe(201);
    publicRecipe = pub.json.id;
    expect((pub.json as RecipeDetail).ingredients.map((l) => l.ingredient?.name ?? null)).toEqual(["zzbersaglio", null, null]);
  });

  it("the page shows a line's ingredient only to who may see it", async () => {
    // As a later release (or a bad write) could leave them: a public recipe's lines on a merged
    // ingredient and on the owner's private one.
    const v = await versionOf(publicRecipe);
    await pointLine(v, "zzunito", id["zz-unito"]!);
    await pointLine(v, "zzprivato", id["zz-privato"]!);
    const page = async (c: Client) => ((await c.req("GET", `/recipes/${publicRecipe}`)).json as RecipeDetail).ingredients.map((l) => [l.ingredient?.id ?? null, l.resolutionStatus]);
    expect(await page(owner)).toEqual([[id["zz-bersaglio"], "inferred"], [id["zz-privato"], "inferred"], [null, "unresolved"]]);
    expect(await page(other)).toEqual([[id["zz-bersaglio"], "inferred"], [null, "unresolved"], [null, "unresolved"]]);
    expect(await page(new Client(ctx.app))).toEqual([[id["zz-bersaglio"], "inferred"], [null, "unresolved"], [null, "unresolved"]]);
  });

  it("allergies read the target's allergens, and someone else's private ingredient as «da controllare», never «compatible»", async () => {
    const v = await versionOf(publicRecipe);
    const asOther = (await compatibilityData(ctx.db, [v], otherId)).get(v)!.lines;
    expect(asOther.map((l) => [l.ingredientId, l.allergens])).toEqual([[id["zz-bersaglio"], ["glutine"]], [null, null], [null, null]]);
    expect(asOther[1]!.name).toBe("zzprivato"); // the line's own words, not the hidden ingredient's name

    // Through the API: another account with no gluten sees «incompatible» from the merged line.
    await other.req("PUT", "/me/dietary", { allergens: ["glutine"] });
    const dietary = ((await other.req("GET", `/recipes/${publicRecipe}`)).json as RecipeDetail).dietary!;
    expect(dietary.status).toBe("incompatible");
    expect(dietary.contains).toContain("glutine");
    // Only the private line left: unknown for the other account, never compatible.
    await ctx.db.execute(sql`update recipe_ingredients set ingredient_id = null where recipe_version_id = ${v} and name = 'zzunito'`);
    await ctx.db.execute(sql`update recipe_ingredients set optional = true where recipe_version_id = ${v} and name = 'zzunito'`);
    const unknown = ((await other.req("GET", `/recipes/${publicRecipe}`)).json as RecipeDetail).dietary!;
    expect(unknown.status).toBe("unverified");
    await pointLine(v, "zzunito", id["zz-unito"]!);
    await ctx.db.execute(sql`update recipe_ingredients set optional = false where recipe_version_id = ${v}`);
    await other.req("PUT", "/me/dietary", { allergens: [] });
  });

  it("an avoided ingredient is saved and read as the one it went into; someone else's private one doesn't exist", async () => {
    const saved = await other.req("PUT", "/me/dietary", { avoidedIngredientIds: [id["zz-unito"], id["zz-bersaglio"]] });
    expect(saved.status).toBe(200);
    expect((saved.json as DietaryProfile).avoidedIngredients).toEqual([{ id: id["zz-bersaglio"], name: "zzbersaglio" }]);
    // Stored before a merge, read after it: as the target, once.
    await ctx.db.execute(sql`insert into avoided_ingredients (principal_id, ingredient_id) values (${otherId}, ${id["zz-unito"]})`);
    expect((await loadDietaryProfile(ctx.db, otherId)).avoidedIngredients).toEqual([{ id: id["zz-bersaglio"], name: "zzbersaglio" }]);
    expect((await other.req("PUT", "/me/dietary", { avoidedIngredientIds: [id["zz-privato"]] })).status).toBe(422);
    expect((await other.req("PUT", "/me/dietary", { avoidedIngredientIds: [id["zz-catena"]] })).status).toBe(422);
    expect((await owner.req("PUT", "/me/dietary", { avoidedIngredientIds: [id["zz-privato"]] })).status).toBe(200);
    // Avoiding the target catches the line still on the merged ingredient.
    const page = ((await other.req("GET", `/recipes/${publicRecipe}`)).json as RecipeDetail).dietary!;
    expect(page.status).toBe("incompatible");
    await other.req("PUT", "/me/dietary", { avoidedIngredientIds: [] });
    await owner.req("PUT", "/me/dietary", { avoidedIngredientIds: [] });
  });

  it("the season of the day comes from the target, and never from someone else's private ingredient", async () => {
    const v = await versionOf(publicRecipe);
    const months = async (p: string | null) => ((await seasonalProduce(ctx.db, [v], p)).get(v) ?? []).map((x) => x.months);
    expect(await months(ownerId)).toEqual(expect.arrayContaining([[6, 7, 8], [1, 2]]));
    expect(await months(otherId)).toEqual([[6, 7, 8]]);
    expect(await months(null)).toEqual([[6, 7, 8]]);
  });

  it("costs: a line reads as its target for the engine, and as nothing for someone who can't see it", async () => {
    const v = await versionOf(publicRecipe);
    const ids = async (p: string | null) => (await loadEngineLines(ctx.db, [v], p)).get(v)!.map((l) => [l.ingredientId, l.ingredientName]);
    expect(await ids(ownerId)).toEqual([[id["zz-bersaglio"], "zzbersaglio"], [id["zz-privato"], "zzprivato"], [null, null]]);
    expect(await ids(otherId)).toEqual([[id["zz-bersaglio"], "zzbersaglio"], [null, null], [null, null]]);
    expect(await loadExclusions(ctx.db)).toHaveLength(1);
  });
});

describe("pantry", () => {
  let pantryId: string;

  it("a lot is added and shown as the ingredient it reads as; someone else's private one is unknown", async () => {
    pantryId = (await owner.req("POST", "/pantries", { name: "Dispensa zz" })).json.id;
    const add = (ingredientId: string) => owner.req("POST", `/pantries/${pantryId}/lots`, { ingredientId, quantityState: "known", quantity: { value: "500", unit: "g" }, expiresOn: null, note: null });
    const added = await add(id["zz-unito"]!);
    expect(added.status).toBe(201);
    expect((added.json as PantryDetail).lots.map((l) => l.ingredient)).toEqual([{ id: id["zz-bersaglio"], name: "zzbersaglio" }]);
    expect((await add(id["zz-altrui"]!)).status).toBe(422);
    expect((await add(id["zz-orfano"]!)).status).toBe(422);
    expect((await add(id["zz-attesa"]!)).status).toBe(201);
  });

  it("lots on a merged ingredient read as the target; lots on someone else's private one are not shown or counted", async () => {
    await ctx.db.execute(sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit) values
      (${pantryId}, ${id["zz-unito"]}, 'known', 200, 'g'), (${pantryId}, ${id["zz-altrui"]}, 'known', 1, 'kg')`);
    const detail = (await owner.req("GET", `/pantries/${pantryId}`)).json as PantryDetail;
    expect(detail.lots.map((l) => l.ingredient.name).sort()).toEqual(["zzattesa", "zzbersaglio", "zzbersaglio"]);
    expect(detail.lots.every((l) => l.ingredient.id !== id["zz-unito"])).toBe(true);
    const { lots } = await loadPantryLots(ctx.db, ownerId, pantryId);
    expect(lots.map((l) => l.ingredientId).sort()).toEqual([id["zz-attesa"], id["zz-bersaglio"], id["zz-bersaglio"]].sort());
  });

  it("consuming the target takes from lots left on the merged ingredient too", async () => {
    const res = await owner.req("POST", `/pantries/${pantryId}/inventory-events`, {
      operationId: "zz-consumo-0001",
      type: "consumption",
      adjustments: [{ ingredientId: id["zz-bersaglio"], quantity: { value: "650", unit: "g" } }],
    });
    expect(res.status).toBe(201);
    expect(res.json.notSubtracted).toEqual([]);
    const [{ left } = { left: "" }] = await ctx.db.execute<{ left: string }>(sql`
      select coalesce(sum(quantity), 0)::text as left from pantry_lots p join ingredients i on i.id = p.ingredient_id
      where p.pantry_id = ${pantryId} and coalesce(i.merged_into_id, i.id) = ${id["zz-bersaglio"]} and p.quantity_state = 'known'`);
    expect(Number(left)).toBe(50);
    const foreign = await owner.req("POST", `/pantries/${pantryId}/inventory-events`, {
      operationId: "zz-consumo-0002",
      type: "consumption",
      adjustments: [{ ingredientId: id["zz-altrui"], quantity: { value: "1", unit: "g" } }],
    });
    expect(foreign.status).toBe(422);
  });

  it("a copy takes only the lots the copier sees, as the ingredients they read as", async () => {
    const copy = await owner.req("POST", `/pantries/${pantryId}/copy`);
    expect(copy.status).toBe(201);
    const [{ n } = { n: -1 }] = await ctx.db.execute<{ n: number }>(sql`
      select count(*)::int as n from pantry_lots where pantry_id = ${copy.json.id} and ingredient_id in (${id["zz-unito"]}, ${id["zz-altrui"]})`);
    expect(n).toBe(0);
    expect((copy.json as PantryDetail).lots.map((l) => l.ingredient.name).sort()).toEqual(["zzattesa", "zzbersaglio", "zzbersaglio"]);
  });

  it("«Finito» takes the ingredient the pantry shows, also for a lot left on the merged one", async () => {
    const [lot] = await ctx.db.execute<{ id: string }>(sql`insert into pantry_lots (pantry_id, ingredient_id, quantity_state, quantity, unit)
      values (${pantryId}, ${id["zz-unito"]}, 'known', 300, 'g') returning id`);
    const shown = ((await owner.req("GET", `/pantries/${pantryId}`)).json as PantryDetail).lots.find((l) => l.id === lot!.id)!;
    expect(shown.ingredient.id).toBe(id["zz-bersaglio"]);
    const one = await owner.req("POST", `/pantries/${pantryId}/inventory-events`, {
      operationId: "zz-finito-0001",
      type: "finished",
      adjustments: [{ ingredientId: shown.ingredient.id, lotId: lot!.id }],
    });
    expect(one.status).toBe(201);
    const after = ((await owner.req("GET", `/pantries/${pantryId}`)).json as PantryDetail).lots.find((l) => l.id === lot!.id)!;
    expect(after.quantityState).toBe("absent");
    const all = await owner.req("POST", `/pantries/${pantryId}/inventory-events`, {
      operationId: "zz-finito-0002",
      type: "finished",
      adjustments: [{ ingredientId: id["zz-bersaglio"] }],
    });
    expect(all.status).toBe(201);
    const [{ n } = { n: -1 }] = await ctx.db.execute<{ n: number }>(sql`
      select count(*)::int as n from pantry_lots p join ingredients i on i.id = p.ingredient_id
      where p.pantry_id = ${pantryId} and coalesce(i.merged_into_id, i.id) = ${id["zz-bersaglio"]} and p.quantity_state <> 'absent'`);
    expect(n).toBe(0);
    const foreign = await owner.req("POST", `/pantries/${pantryId}/inventory-events`, {
      operationId: "zz-finito-0003",
      type: "finished",
      adjustments: [{ ingredientId: id["zz-altrui"] }],
    });
    expect(foreign.status).toBe(404);
  });
});

describe("products and prices", () => {
  it("a product matched to a merged ingredient is found and shown under its target", async () => {
    const [p] = await ctx.db.execute<{ id: string }>(sql`select id from products where scope = 'public' order by id limit 1`);
    await ctx.db.execute(sql`insert into product_matches (product_id, ingredient_id, scope, status) values (${p!.id}, ${id["zz-unito"]}, 'public', 'approved')`);
    const shown = await productIngredients(ctx.db, [p!.id], null);
    expect(shown.get(p!.id)).toContain(id["zz-bersaglio"]);
    expect(shown.get(p!.id)).not.toContain(id["zz-unito"]);

    const found = await owner.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}&ingredientId=${id["zz-bersaglio"]}`);
    expect(found.status).toBe(200);
    expect((found.json.items as Array<{ id: string }>).map((x) => x.id)).toContain(p!.id);
    const viaMerged = await owner.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}&ingredientId=${id["zz-unito"]}`);
    expect((viaMerged.json.items as Array<{ id: string }>).map((x) => x.id)).toContain(p!.id);
    // A match on someone else's private ingredient finds nothing for this account.
    await ctx.db.execute(sql`insert into product_matches (product_id, ingredient_id, scope, status) values (${p!.id}, ${id["zz-altrui"]}, 'public', 'approved')`);
    expect((await owner.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}&ingredientId=${id["zz-altrui"]}`)).json.items).toEqual([]);
    expect((await productIngredients(ctx.db, [p!.id], ownerId)).get(p!.id)).not.toContain(id["zz-altrui"]);
  });

  it("ingestion lists only public approved ingredients, and a merged key matches its target", async () => {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await ctx.app.request(`/api/v1/ingest${path}`, {
        method,
        headers: { authorization: `Bearer ${TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };
    const keys = ((await call("GET", "/ingredients")).json.items as Array<{ key: string }>).map((i) => i.key).filter((k) => k.startsWith("zz-"));
    expect(keys).toEqual(["zz-bersaglio"]);
    await call("POST", "/stores", { stores: [{ externalId: "zz-store", name: "Negozio zz", brand: null, city: "Milano", postalCode: "20121" }] });
    const sent = await call("POST", "/products", {
      products: [
        { storeExternalId: "zz-store", externalId: "zz-p1", name: "Prodotto zz", packageQuantity: { value: "1", unit: "kg" }, ingredientKey: "zz-unito", priceCents: 100, observedAt: "2026-12-01" },
        { storeExternalId: "zz-store", externalId: "zz-p2", name: "Prodotto zz privato", packageQuantity: { value: "1", unit: "kg" }, ingredientKey: "zz-privato", priceCents: 100, observedAt: "2026-12-01" },
      ],
    });
    expect(sent.status).toBe(200);
    expect((sent.json.unmatched as Array<{ ingredientKey: string }>).map((u) => u.ingredientKey)).toEqual(["zz-privato"]);
    const [m] = await ctx.db.execute<{ ingredient: string }>(sql`
      select pm.ingredient_id as ingredient from product_matches pm join products p on p.id = pm.product_id where p.external_id = 'zz-p1'`);
    expect(m!.ingredient).toBe(id["zz-bersaglio"]);
  });
});

describe("rooms", () => {
  it("shared items and excluded ingredients read as the viewer (or the evaluating host) sees them", async () => {
    const created = await owner.req("POST", "/rooms", { displayName: "Anna" });
    expect(created.status).toBe(201);
    const roomId = created.json.room.id as string;
    const [m] = await ctx.db.execute<{ id: string }>(sql`select id from room_members where room_id = ${roomId}`);
    await ctx.db.execute(sql`insert into room_shared_items (room_id, member_id, ingredient_id, quantity_state, quantity, unit) values
      (${roomId}, ${m!.id}, ${id["zz-unito"]}, 'known', 100, 'g'), (${roomId}, ${m!.id}, ${id["zz-altrui"]}, 'known', 1, 'g')`);
    const items = await sharedItems(ctx.db, roomId, ownerId);
    expect(items.map((i) => [i.ingredientId, i.name])).toEqual([[id["zz-bersaglio"], "zzbersaglio"]]);
    expect((await sharedItems(ctx.db, roomId, otherId)).map((i) => i.name).sort()).toEqual(["zzaltrui", "zzbersaglio"]);

    const read = await readConstraints(ctx.db, { diet: null, allergens: [], excludedIngredientIds: [id["zz-unito"]!, id["zz-altrui"]!] }, ownerId);
    expect(read.constraints.excludedIngredientIds).toEqual([id["zz-bersaglio"], id["zz-altrui"]].sort());
    expect(read.names).toEqual([{ id: id["zz-bersaglio"], name: "zzbersaglio" }]);

    // Setting a constraint on someone else's private ingredient: as unknown as a missing one.
    expect((await owner.req("PUT", `/rooms/${roomId}/me/constraints`, { constraints: { diet: null, allergens: [], excludedIngredientIds: [id["zz-altrui"]] } })).status).toBe(422);
    const set = await owner.req("PUT", `/rooms/${roomId}/me/constraints`, { constraints: { diet: null, allergens: [], excludedIngredientIds: [id["zz-unito"]] } });
    expect(set.status).toBe(200);
    expect(set.json.ingredientNames).toEqual({ [id["zz-unito"]!]: "zzbersaglio" });
  });

  it("a round's frozen lots are read again as the host reads the lines", async () => {
    const lot = (ingredientId: string) => ({ lotId: ingredientId, ingredientId, state: "known" as const, quantity: { value: "1", unit: "g" as const }, expiresOn: null, createdAt: "2026-12-19T00:00:00.000Z" });
    const read = await readLots(ctx.db, [lot(id["zz-unito"]!), lot(id["zz-altrui"]!), lot(id["zz-privato"]!)], ownerId);
    expect(read.map((l) => l.ingredientId)).toEqual([id["zz-bersaglio"], id["zz-privato"]]);
  });
});

describe("a private name merged into a public ingredient", () => {
  it("is searched only by its owner", async () => {
    await ingredient("zz-proposta", { owner: otherId, status: "merged", into: id["zz-bersaglio"] });
    const suggest = async (c: Client) => ((await c.req("GET", "/ingredients/suggest?q=zzprop")).json.items as Array<{ name: string }>).map((i) => i.name);
    expect(await suggest(other)).toEqual(["zzbersaglio"]);
    expect(await suggest(owner)).toEqual([]);
    expect(await suggest(new Client(ctx.app))).toEqual([]);
  });
});

describe("seed", () => {
  it("writes conversions of a merged key onto its target, and refuses a key held by a private ingredient", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bohfame-seed-"));
    try {
      const conv = join(dir, "conv.json");
      writeFileSync(conv, JSON.stringify([{ ingredient: "zz-unito", from: "pizzico", to: "g", factor: "0.5", provenance: "prova sintetica" }]));
      await seedConversions(ctx.db, conv);
      const [c] = await ctx.db.execute<{ ingredient: string }>(sql`select ingredient_id as ingredient from unit_conversions where from_unit_text = 'pizzico' and provenance = 'prova sintetica'`);
      expect(c!.ingredient).toBe(id["zz-bersaglio"]);

      const ing = join(dir, "ing.json");
      writeFileSync(ing, JSON.stringify([{ key: "zz-privato", name: "nome dal seed", dimension: "mass", department: "altro", aliases: [] }]));
      await expect(seedIngredients(ctx.db, ing)).rejects.toThrow(/privato/);
      const [p] = await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${id["zz-privato"]}`);
      expect(p!.name).toBe("zzprivato");

      // A merged key: its allergens join the target's (never one less), its aliases go to the target.
      writeFileSync(ing, JSON.stringify([{ key: "zz-unito", name: "nome dal seed", dimension: "mass", department: "latticini_uova", aliases: ["zznuovo"], allergens: ["latte"], mayContain: ["soia"] }]));
      await seedIngredients(ctx.db, ing);
      const [target] = await ctx.db.execute<{ allergens: string; may: string; name: string }>(sql`
        select allergens::text as allergens, may_contain::text as may, canonical_name as name from ingredients where id = ${id["zz-bersaglio"]}`);
      expect(target).toEqual({ allergens: "{glutine,latte}", may: "{soia}", name: "zzbersaglio" });
      const [merged] = await ctx.db.execute<{ name: string }>(sql`select canonical_name as name from ingredients where id = ${id["zz-unito"]}`);
      expect(merged!.name).toBe("zzunito");
      const [alias] = await ctx.db.execute<{ ingredient: string }>(sql`select ingredient_id as ingredient from ingredient_aliases where alias_normalized = 'zznuovo'`);
      expect(alias!.ingredient).toBe(id["zz-bersaglio"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
