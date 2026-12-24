import type { RecipeDetail } from "@boh/contracts";
import { relinkRecipeLines, RELINK_AUDIT_ACTION, schema as s, seedIngredients, seedTags } from "@boh/db";
import { MATCHER_VERSION, parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { RELINK_JOB } from "../src/jobs/relink.ts";
import { createJobRuntime } from "../src/jobs/runtime.ts";
import { scheduleDailyJobs } from "../src/jobs/scheduler.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 8 of alimenti.md §10: the job that re-reads saved lines when the catalogue improves
 * (§6.8, decision 10), and the owner settling a line «da rivedere». Synthetic ingredients with
 * made-up names, so neither the real catalogue nor the approximate search gets in the way.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let owner: Client;
let other: Client;
let ownerId: string;
const id: Record<string, string> = {};

async function account(): Promise<{ c: Client; principalId: string }> {
  const c = new Client(ctx.app);
  const me = await c.guest();
  const principalId = me.json.principalId as string;
  await ctx.db.execute(sql`update principals set kind = 'account' where id = ${principalId}`);
  return { c, principalId };
}

/** Names unlike the lines' words: the matcher also reads canonical names, and only the aliases may decide here. */
const nameOf = (key: string) => [...key].reverse().join("");

async function ingredient(key: string, allergens: string[] = []) {
  const [row] = await ctx.db.execute<{ id: string }>(sql`
    insert into ingredients (key, canonical_name, base_dimension, allergens)
    values (${key}, ${nameOf(key)}, 'mass', ${`{${allergens.join(",")}}`}::allergen[]) returning id`);
  id[key] = row!.id;
}

async function alias(name: string, key: string, ownerPrincipalId: string | null = null) {
  await ctx.db.execute(sql`
    insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id, source)
    values (${name}, ${id[key]!}, ${ownerPrincipalId ? "private" : "public"}, ${ownerPrincipalId}, ${ownerPrincipalId ? "utente" : "seed"})`);
}

const dropAlias = (name: string) => ctx.db.execute(sql`delete from ingredient_aliases where alias_normalized = ${name}`);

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

async function create(c: Client, title: string, lines: string, visibility: "private" | "public" = "private"): Promise<RecipeDetail> {
  const res = await c.req("POST", "/recipes", recipeBody(title, lines, visibility));
  expect(res.status).toBe(201);
  return res.json as RecipeDetail;
}

async function lineOf(recipeId: string, name: string) {
  const [row] = await ctx.db
    .select()
    .from(s.recipeIngredients)
    .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
    .where(sql`${s.recipes.id} = ${recipeId} and ${s.recipeIngredients.name} = ${name}`);
  return row!.recipe_ingredients;
}

const relinkAudits = () => ctx.db.select().from(s.auditEvents).where(eq(s.auditEvents.action, RELINK_AUDIT_ACTION));

beforeAll(async () => {
  ctx = await createTestContext();
  await seedTags(ctx.db);
  ({ c: owner, principalId: ownerId } = await account());
  ({ c: other } = await account());
  for (const k of ["kwarzolo", "fenduglio", "tramosco", "blivanto", "drussela", "pervinco"]) await ingredient(k);
  id.cipolla = (await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, "cipolla")))[0]!.id;
});
afterAll(async () => ctx?.dispose());

describe("the re-reading job (alimenti.md §6.8)", () => {
  let recipe: RecipeDetail;
  beforeEach(async () => {
    await ctx.db.execute(sql`delete from ingredient_aliases where ingredient_id in (select id from ingredients where key in ('kwarzolo','fenduglio','tramosco','blivanto','drussela','pervinco'))`);
    await ctx.db.execute(sql`delete from audit_events`);
    // The job reads every recipe: each test starts with none of the previous ones.
    await ctx.db.execute(sql`delete from recipes where owner_principal_id = ${ownerId}`);
  });

  it("counts without writing, then links an unrecognised line that now has one sure match", async () => {
    recipe = await create(owner, "Rilettura uno", "100 g di kwarzolo\n50 g di fenduglio");
    expect(recipe.ingredients.map((l) => l.resolutionStatus)).toEqual(["unresolved", "unresolved"]);
    await alias("kwarzolo", "kwarzolo");

    const trial = await relinkRecipeLines(ctx.db);
    expect(trial).toMatchObject({ linked: 1, marked: 0, cleared: 0 });
    expect((await lineOf(recipe.id, "kwarzolo")).ingredientId).toBeNull();
    expect(await relinkAudits()).toHaveLength(0);

    const applied = await relinkRecipeLines(ctx.db, { apply: true });
    expect(applied).toMatchObject({ linked: 1, marked: 0 });
    expect(await lineOf(recipe.id, "kwarzolo")).toMatchObject({
      ingredientId: id.kwarzolo, resolutionStatus: "inferred", matchMethod: "alias", matcherVersion: MATCHER_VERSION, reviewCandidateIds: null,
    });
    expect((await lineOf(recipe.id, "fenduglio")).ingredientId).toBeNull();
    const [audit] = await relinkAudits();
    expect(audit!.diff).toMatchObject({ linked: [{ line: (await lineOf(recipe.id, "kwarzolo")).id, ingredient: id.kwarzolo, method: "alias" }] });

    // Idempotent: nothing more the second time, and no revision was created.
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ linked: 0, marked: 0, cleared: 0 });
    const detail = (await owner.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(detail.versions).toHaveLength(1);
    expect(detail.ingredients[0]).toMatchObject({ ingredient: { id: id.kwarzolo }, resolutionStatus: "inferred", review: null });
  });

  it("links «Pistacchi non salati» saved before the matcher knew «non salati», and the allergy notice follows", async () => {
    await ctx.db.execute(sql`
      insert into ingredients (key, canonical_name, base_dimension, allergens)
      values ('pistacchi', 'pistacchi', 'mass', '{frutta_a_guscio}'::allergen[]) on conflict do nothing`);
    const c = await ctx.account();
    recipe = await create(c, "Crema verde inventata", "60 g di Pistacchi non salati", "public");
    // As version 1 of the matcher left it.
    await ctx.db.execute(sql`
      update recipe_ingredients set ingredient_id = null, resolution_status = 'unresolved', match_method = null, matcher_version = 1
      where recipe_version_id = (select current_version_id from recipes where id = ${recipe.id})`);
    const dietary = async (...allergens: string[]) => {
      await c.req("PUT", "/me/dietary", { allergens });
      return ((await c.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail).dietary;
    };
    expect(await dietary("crostacei")).toMatchObject({ status: "unverified" });
    expect(await dietary("frutta_a_guscio")).toMatchObject({ status: "incompatible", contains: ["frutta a guscio"] });

    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ linked: 1, marked: 0 });
    expect(await lineOf(recipe.id, "Pistacchi non salati")).toMatchObject({ resolutionStatus: "inferred", matchMethod: "alias", matcherVersion: MATCHER_VERSION });
    expect(await dietary("crostacei")).toEqual({ status: "compatible", contains: [], unrecognised: [], notes: [] });
    expect(await dietary("frutta_a_guscio")).toMatchObject({ status: "incompatible", contains: ["frutta a guscio"] });
    await ctx.db.execute(sql`delete from recipes where id = ${recipe.id}`);
  });

  it("never moves a recognised line: marks it «da rivedere» for the owner only, and clears the mark when the matcher agrees again", async () => {
    await alias("tramosco", "tramosco");
    recipe = await create(owner, "Rilettura due", "100 g di tramosco", "public");
    expect(recipe.ingredients[0]).toMatchObject({ resolutionStatus: "inferred", ingredient: { id: id.tramosco } });

    // The catalogue changes its mind: «tramosco» is now another ingredient.
    await dropAlias("tramosco");
    await alias("tramosco", "blivanto");
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ linked: 0, marked: 1 });
    expect(await lineOf(recipe.id, "tramosco")).toMatchObject({ ingredientId: id.tramosco, resolutionStatus: "inferred", reviewCandidateIds: [id.blivanto] });

    const mine = (await owner.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(mine.ingredients[0]!.review).toEqual({
      current: { id: id.tramosco, name: nameOf("tramosco") },
      candidates: [{ id: id.blivanto, name: nameOf("blivanto") }],
      markedAt: expect.any(String),
    });
    const theirs = (await other.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(theirs.ingredients[0]).toMatchObject({ ingredient: { id: id.tramosco }, review: null });

    // The same mark again writes nothing.
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ marked: 0, cleared: 0 });

    // The catalogue goes back: the mark goes, the ingredient never moved.
    await dropAlias("tramosco");
    await alias("tramosco", "tramosco");
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ cleared: 1 });
    expect(await lineOf(recipe.id, "tramosco")).toMatchObject({ ingredientId: id.tramosco, reviewCandidateIds: null, reviewMarkedAt: null });
  });

  it("marks a line the catalogue no longer recognises, with nothing to propose", async () => {
    await alias("drussela", "drussela");
    recipe = await create(owner, "Rilettura tre", "1 drussela");
    await dropAlias("drussela");
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ marked: 1 });
    const detail = (await owner.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail;
    expect(detail.ingredients[0]).toMatchObject({ ingredient: { id: id.drussela }, review: { candidates: [] } });
  });

  it("never touches a line a person confirmed", async () => {
    const body = recipeBody("Rilettura quattro", "100 g di pervinco");
    body.ingredients[0]!.ingredientId = id.pervinco!;
    const res = await owner.req("POST", "/recipes", body);
    recipe = res.json as RecipeDetail;
    expect(recipe.ingredients[0]).toMatchObject({ resolutionStatus: "confirmed", ingredient: { id: id.pervinco } });
    await alias("pervinco", "kwarzolo");
    const counts = await relinkRecipeLines(ctx.db, { apply: true });
    expect(counts.confirmed).toBeGreaterThanOrEqual(1);
    expect(await lineOf(recipe.id, "pervinco")).toMatchObject({ ingredientId: id.pervinco, resolutionStatus: "confirmed", reviewCandidateIds: null });
  });

  it("reads a public recipe with public aliases only, a private one as its owner", async () => {
    const pub = await create(owner, "Rilettura pubblica", "100 g di fenduglio", "public");
    const priv = await create(owner, "Rilettura privata", "100 g di fenduglio");
    await alias("fenduglio", "fenduglio", ownerId);
    await relinkRecipeLines(ctx.db, { apply: true });
    expect((await lineOf(pub.id, "fenduglio")).ingredientId).toBeNull();
    expect(await lineOf(priv.id, "fenduglio")).toMatchObject({ ingredientId: id.fenduglio, resolutionStatus: "inferred" });
  });

  /** As the reader left a line whose amount after the name it did not understand. «Cipolle» and «carote»: a bare number counts only foods that are counted, and those are in the seeded catalogue. */
  const loseAmount = (line: string, rawText: string, ingredientId: string | null = null) => ctx.db.execute(sql`
    update recipe_ingredients set name = ${rawText}, quantity_kind = 'unspecified', quantity_min = null, quantity_max = null, unit = null, unit_text = null,
      preparation_note = null, scaling = 'to_taste', ingredient_id = ${ingredientId}, resolution_status = ${ingredientId ? "inferred" : "unresolved"},
      match_method = ${ingredientId ? "alias" : null}, matcher_version = 1
    where id = ${line}`);
  const stored = async (line: string) => (await ctx.db.select().from(s.recipeIngredients).where(eq(s.recipeIngredients.id, line)))[0]!;

  it("gives back the amount and the name a line was saved without, then matches it; the text stays", async () => {
    recipe = await create(owner, "Rilettura dosi", "Cipolle 2\nfenduglio 200 ml non zuccherato\ntramosco", "public");
    const [one, two, three] = recipe.ingredients.map((l) => l.id) as [string, string, string];
    await loseAmount(one, "Cipolle 2");
    await loseAmount(two, "fenduglio 200 ml non zuccherato");
    await alias("tramosco", "tramosco");

    expect(await relinkRecipeLines(ctx.db)).toMatchObject({ reread: 2, linked: 2, unchanged: 0 });
    expect(await stored(one)).toMatchObject({ name: "Cipolle 2", quantityKind: "unspecified" });

    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ lines: 3, reread: 2, linked: 2, marked: 0, unchanged: 0 });
    expect(await stored(one)).toMatchObject({
      rawText: "Cipolle 2", name: "Cipolle", quantityKind: "exact", quantityMin: "2.000000", quantityMax: "2.000000", unit: "piece", scaling: "linear",
      ingredientId: id.cipolla, resolutionStatus: "inferred",
    });
    // The amount comes back even when the food is still unknown.
    expect(await stored(two)).toMatchObject({
      rawText: "fenduglio 200 ml non zuccherato", name: "fenduglio", quantityMin: "200.000000", unit: "ml", preparationNote: "non zuccherato", ingredientId: null, resolutionStatus: "unresolved",
    });
    // No amount in the text: none is made up.
    expect(await stored(three)).toMatchObject({ quantityKind: "unspecified", quantityMin: null, ingredientId: id.tramosco });
    const [audit] = await relinkAudits();
    expect((audit!.diff as { reread: unknown[] }).reread).toEqual(expect.arrayContaining([
      { line: one, was: "unspecified", quantityKind: "exact", quantityMin: "2", quantityMax: "2", unit: "piece", unitText: null },
    ]));

    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ reread: 0, linked: 0, unchanged: 3 });
    expect(await relinkAudits()).toHaveLength(1);
    expect(((await owner.req("GET", `/recipes/${recipe.id}`)).json as RecipeDetail).versions).toHaveLength(1);
  });

  it("gives back the amount of a line already recognised, without moving its ingredient", async () => {
    recipe = await create(owner, "Rilettura dosi abbinate", "cipolle 3");
    const line = recipe.ingredients[0]!.id;
    await loseAmount(line, "cipolle 3", id.cipolla!);
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ reread: 1, linked: 0, marked: 0, unchanged: 0 });
    expect(await stored(line)).toMatchObject({ name: "cipolle", quantityMin: "3.000000", ingredientId: id.cipolla, reviewCandidateIds: null });
  });

  it("never rewrites a line a person confirmed or changed", async () => {
    recipe = await create(owner, "Rilettura dosi toccate", "cipolle 2\ncarote 4");
    const [confirmed, changed] = recipe.ingredients.map((l) => l.id) as [string, string];
    await loseAmount(confirmed, "cipolle 2", id.cipolla!);
    await ctx.db.execute(sql`update recipe_ingredients set resolution_status = 'confirmed', match_method = 'person' where id = ${confirmed}`);
    await loseAmount(changed, "carote 4");
    await ctx.db.execute(sql`update recipe_ingredients set preparation_note = 'a occhio' where id = ${changed}`);
    const before = [await stored(confirmed), await stored(changed)];
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ reread: 0, confirmed: 1, unchanged: 1 });
    expect([await stored(confirmed), await stored(changed)]).toEqual(before);
  });

  it("does not mark a public line its author's private name still reads the same", async () => {
    await alias("blivanto", "blivanto", ownerId);
    const pub = await create(owner, "Rilettura autore", "100 g di blivanto", "public");
    expect(pub.ingredients[0]).toMatchObject({ resolutionStatus: "inferred", ingredient: { id: id.blivanto } });
    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ marked: 0 });
    expect((await lineOf(pub.id, "blivanto")).reviewCandidateIds).toBeNull();
  });
});

describe("settling a line «da rivedere»", () => {
  async function marked(title: string, visibility: "private" | "public" = "private") {
    await ctx.db.execute(sql`delete from ingredient_aliases where alias_normalized = 'tramosco'`);
    await alias("tramosco", "tramosco");
    const r = await create(owner, title, "100 g di tramosco", visibility);
    await dropAlias("tramosco");
    await alias("tramosco", "blivanto");
    await relinkRecipeLines(ctx.db, { apply: true });
    return { recipe: r, line: r.ingredients[0]!.id };
  }

  it("takes a proposal as the owner's choice, without a new revision", async () => {
    const { recipe, line } = await marked("Rivedi uno");
    const res = await owner.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: id.blivanto });
    expect(res.status).toBe(200);
    const d = res.json as RecipeDetail;
    expect(d.ingredients[0]).toMatchObject({ ingredient: { id: id.blivanto }, resolutionStatus: "confirmed", review: null });
    expect(d.versions).toHaveLength(1);
    expect(await lineOf(recipe.id, "tramosco")).toMatchObject({ matchMethod: "person", reviewCandidateIds: null });
    // A retry of the same answer is fine; the job never touches it again.
    expect((await owner.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: id.blivanto })).status).toBe(200);
    expect((await owner.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: id.tramosco })).status).toBe(409);
    await relinkRecipeLines(ctx.db, { apply: true });
    expect(await lineOf(recipe.id, "tramosco")).toMatchObject({ ingredientId: id.blivanto, resolutionStatus: "confirmed" });
  });

  it("keeps the ingredient with null", async () => {
    const { recipe, line } = await marked("Rivedi due");
    const res = await owner.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: null });
    expect((res.json as RecipeDetail).ingredients[0]).toMatchObject({ ingredient: { id: id.tramosco }, resolutionStatus: "confirmed", review: null });
  });

  it("refuses anything but a proposal, and answers 404 to anyone but the owner of a private recipe", async () => {
    const { recipe, line } = await marked("Rivedi tre");
    const wrong = await owner.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: id.drussela });
    expect(wrong.status).toBe(422);
    expect((await other.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: null })).status).toBe(404);
    // A line of another recipe, or a malformed id, is not found either.
    const another = await create(owner, "Rivedi altra", "1 drussela");
    expect((await owner.req("PUT", `/recipes/${another.id}/lines/${line}/review`, { ingredientId: null })).status).toBe(404);
    expect((await owner.req("PUT", `/recipes/${recipe.id}/lines/nope/review`, { ingredientId: null })).status).toBe(404);
    expect(await lineOf(recipe.id, "tramosco")).toMatchObject({ ingredientId: id.tramosco, reviewCandidateIds: [id.blivanto] });
  });

  it("answers 403 to someone else on a public recipe, as other writes do", async () => {
    const { recipe, line } = await marked("Rivedi quattro", "public");
    expect((await other.req("PUT", `/recipes/${recipe.id}/lines/${line}/review`, { ingredientId: null })).status).toBe(403);
  });
});

describe("revisions and recipes that turn public", () => {
  it("leaves an old revision alone: a new revision starts unmarked, and the old one shows no mark", async () => {
    await ctx.db.execute(sql`delete from ingredient_aliases where alias_normalized = 'tramosco'`);
    await alias("tramosco", "tramosco");
    const r = await create(owner, "Rivedi revisioni", "100 g di tramosco");
    await dropAlias("tramosco");
    await alias("tramosco", "blivanto");
    await relinkRecipeLines(ctx.db, { apply: true });
    const oldVersion = r.currentVersion.id;
    const oldLine = r.ingredients[0]!.id;

    const next = await owner.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: recipeBody("Rivedi revisioni", "100 g di tramosco") });
    expect(next.status).toBe(201);
    const d = next.json as RecipeDetail;
    // Read again with today's catalogue, as every new revision is: no mark on it.
    expect(d.ingredients[0]).toMatchObject({ ingredient: { id: id.blivanto }, review: null });
    const old = (await owner.req("GET", `/recipes/${r.id}/versions/${oldVersion}`)).json as RecipeDetail;
    expect(old.ingredients[0]!.review).toBeNull();
    // The old line cannot be settled any more, and the job does not write on it.
    expect((await owner.req("PUT", `/recipes/${r.id}/lines/${oldLine}/review`, { ingredientId: null })).status).toBe(404);
    await dropAlias("tramosco");
    await alias("tramosco", "tramosco");
    await relinkRecipeLines(ctx.db, { apply: true });
    const [row] = await ctx.db.select().from(s.recipeIngredients).where(eq(s.recipeIngredients.id, oldLine));
    expect(row).toMatchObject({ ingredientId: id.tramosco, reviewCandidateIds: [id.blivanto] });
  });

  it("does not keep the owner's private ingredient on a recipe that became public: the line is left unrecognised", async () => {
    const [priv] = await ctx.db.execute<{ id: string }>(sql`
      insert into ingredients (key, canonical_name, base_dimension, allergens, owner_principal_id)
      values ('zz-privato-relink', 'otavirp', 'mass', '{}'::allergen[], ${ownerId}) returning id`);
    await ctx.db.execute(sql`insert into ingredient_aliases (alias_normalized, ingredient_id, scope, owner_principal_id, source) values ('privatello', ${priv!.id}, 'private', ${ownerId}, 'utente')`);
    const r = await create(owner, "Rivedi privata poi pubblica", "100 g di privatello");
    expect(r.ingredients[0]).toMatchObject({ resolutionStatus: "inferred", ingredient: { id: priv!.id } });
    const made = await owner.req("PUT", `/recipes/${r.id}/visibility`, { expectedVersion: r.version, visibility: "public" });
    expect(made.status).toBe(200);

    expect(await relinkRecipeLines(ctx.db, { apply: true })).toMatchObject({ marked: 1 });
    const [audit] = (await relinkAudits()).slice(-1);
    expect(audit!.diff).toMatchObject({ marked: [{ line: r.ingredients[0]!.id, ingredient: priv!.id, candidates: [] }] });
    const d = (await owner.req("GET", `/recipes/${r.id}`)).json as RecipeDetail;
    expect(d.ingredients[0]!.review).toEqual({ current: null, candidates: [], markedAt: expect.any(String) });

    const kept = await owner.req("PUT", `/recipes/${r.id}/lines/${r.ingredients[0]!.id}/review`, { ingredientId: null });
    expect(kept.status).toBe(200);
    expect((kept.json as RecipeDetail).ingredients[0]).toMatchObject({ ingredient: null, resolutionStatus: "unresolved", review: null });
    expect(await lineOf(r.id, "privatello")).toMatchObject({ ingredientId: null, resolutionStatus: "unresolved", matchMethod: null });
    // A retry of the same answer is fine.
    expect((await owner.req("PUT", `/recipes/${r.id}/lines/${r.ingredients[0]!.id}/review`, { ingredientId: null })).status).toBe(200);
  });
});

describe("the daily job", () => {
  it("is scheduled once a day and, in «count» mode, logs counts and writes nothing", async () => {
    await ctx.db.execute(sql`delete from ingredient_aliases where alias_normalized = 'fenduglio'`);
    const r = await create(owner, "Rilettura giornaliera", "100 g di fenduglio");
    await alias("fenduglio", "fenduglio");
    const lines: { msg: string; fields?: Record<string, unknown> }[] = [];
    const push = (msg: string, fields?: Record<string, unknown>) => void lines.push({ msg, fields });
    const log = { debug: () => {}, info: push, warn: push, error: push };
    const day = new Date(Date.now() + 2 * 24 * 3600 * 1000);
    day.setUTCHours(20, 0, 0, 0);
    const config = { ...ctx.config, CATALOG_RELINK: "count" as const };
    const scheduled = await scheduleDailyJobs(ctx.db, config, day, log);
    expect(scheduled.filter((k) => k.startsWith("relink:"))).toHaveLength(1);
    expect((await scheduleDailyJobs(ctx.db, config, day, log)).filter((k) => k.startsWith("relink:"))).toHaveLength(0);
    await createJobRuntime({ db: ctx.db, config, now: () => day, log }).drain();
    const [job] = await ctx.db.select().from(s.jobs).where(eq(s.jobs.type, RELINK_JOB));
    expect(job!.status).toBe("succeeded");
    const summary = lines.find((l) => l.msg === "relink")!;
    expect(summary.fields).toMatchObject({ mode: "count", linked: expect.any(Number), marked: expect.any(Number) });
    expect((summary.fields!.linked as number) >= 1).toBe(true);
    expect((await lineOf(r.id, "fenduglio")).ingredientId).toBeNull();
    expect(JSON.stringify(summary.fields)).not.toContain("fenduglio");
  });

  it("in «apply» mode, after the seed of a release, saved lines get the new foods and the new readings", async () => {
    // The catalogue of the release before: no garlic powder yet.
    await ctx.db.execute(sql`delete from ingredient_aliases where ingredient_id in (select id from ingredients where key = 'aglio-polvere')`);
    await ctx.db.execute(sql`delete from unit_conversions where ingredient_id in (select id from ingredients where key = 'aglio-polvere')`);
    await ctx.db.execute(sql`delete from ingredients where key = 'aglio-polvere'`);
    const r = await create(owner, "Rilettura dopo il rilascio", "Pane mollica grattugiata 60 g\nAglio in polvere 2 g");
    expect(r.ingredients[1]).toMatchObject({ ingredient: null, resolutionStatus: "unresolved" });
    // As version 2 of the matcher left it.
    await ctx.db.execute(sql`
      update recipe_ingredients set ingredient_id = null, resolution_status = 'unresolved', match_method = null, matcher_version = 2
      where recipe_version_id = ${r.currentVersion.id}`);

    await seedIngredients(ctx.db);
    const day = new Date(Date.now() + 4 * 24 * 3600 * 1000);
    day.setUTCHours(20, 0, 0, 0);
    const config = { ...ctx.config, CATALOG_RELINK: "apply" as const };
    expect((await scheduleDailyJobs(ctx.db, config, day)).filter((k) => k.startsWith("relink:"))).toHaveLength(1);
    await createJobRuntime({ db: ctx.db, config, now: () => day }).drain();

    const lines = ((await owner.req("GET", `/recipes/${r.id}`)).json as RecipeDetail).ingredients;
    expect(lines.map((l) => [l.ingredient?.name, l.resolutionStatus, l.quantityMin])).toEqual([
      ["pane casereccio", "inferred", "60"],
      ["aglio in polvere", "inferred", "2"],
    ]);
    await owner.req("PUT", "/me/dietary", { allergens: ["glutine"] });
    expect(((await owner.req("GET", `/recipes/${r.id}`)).json as RecipeDetail).dietary).toMatchObject({ status: "incompatible", contains: ["glutine"] });
  });

  it("is not scheduled when off", async () => {
    const day = new Date(Date.now() + 5 * 24 * 3600 * 1000);
    const scheduled = await scheduleDailyJobs(ctx.db, { ...ctx.config, CATALOG_RELINK: "off" }, day);
    expect(scheduled.some((k) => k.startsWith("relink:"))).toBe(false);
  });
});
