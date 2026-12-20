import { MATCHER_VERSION, parseIngredientsText, parseStepsText } from "@boh/domain";
import type { RecipeDetail, RecipeInput, RecipeList, RecipeSummary } from "@boh/contracts";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

function myRecipe(over: Partial<RecipeInput> = {}): RecipeInput {
  return {
    title: "Pasta della nonna Tina",
    description: "Ricetta di prova",
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
    difficulty: "easy",
    categories: ["primi"],
    occasions: [],
    attributes: ["vegetariano"],
    ingredients: parseIngredientsText("200 g di spaghetti\nPer il sugo:\n200 ml di latte\noppure 200 ml di bevanda di soia\nsale q.b.\n1 cucchiaio di farina"),
    steps: parseStepsText("Cuocete la pasta.\nCondite."),
    ...over,
  };
}

const titles = (list: RecipeList) => list.items.map((r: RecipeSummary) => r.title);

describe("catalog (AC-03)", () => {
  it("lists the curated catalog to anonymous visitors, alphabetically", async () => {
    const res = await new Client(ctx.app).req("GET", "/recipes?limit=48");
    expect(res.status).toBe(200);
    const list = res.json as RecipeList;
    expect(list.items).toHaveLength(18);
    expect(list.items.every((r) => r.visibility === "public_curated" && !r.isOwn && !r.isFavorite)).toBe(true);
    expect(titles(list)[0]).toBe("Biscotti di frolla al limone");
    expect(list.nextCursor).toBeNull();
  });

  it("pages with a cursor without gaps or duplicates", async () => {
    const c = new Client(ctx.app);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res = await c.req("GET", `/recipes?limit=5${cursor ? `&cursor=${cursor}` : ""}`);
      const list = res.json as RecipeList;
      seen.push(...list.items.map((r) => r.id));
      cursor = list.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(18);
    expect(new Set(seen).size).toBe(18);
  });

  it("ORs categories, ANDs filter groups, and combines with difficulty, occasion and time", async () => {
    const c = new Client(ctx.app);
    const both = titles((await c.req("GET", "/recipes?category=secondi,contorni&limit=48")).json);
    expect(both).toEqual(expect.arrayContaining(["Frittata di zucchine", "Patate al forno con rosmarino"]));
    const quickEasyPrimi = titles((await c.req("GET", "/recipes?category=primi&difficulty=very_easy,easy&maxTotalMinutes=30")).json);
    expect(quickEasyPrimi).toEqual(["Spaghetti aglio, olio e peperoncino"]);
    const friends = titles((await c.req("GET", "/recipes?category=dolci&occasion=amici")).json);
    expect(friends).toEqual(["Tiramisù"]);
    const veganNoCook = titles((await c.req("GET", "/recipes?attribute=vegano&attribute=senza_cottura")).json);
    expect(veganNoCook).toEqual(["Hummus di ceci", "Insalata di ceci, pomodorini e cipolla rossa"]);
    const search = titles((await c.req("GET", "/recipes?q=CECI")).json);
    expect(search).toHaveLength(2);
  });

  it("rejects unknown filter values", async () => {
    expect((await new Client(ctx.app).req("GET", "/recipes?category=pizza")).status).toBe(422);
  });
});

describe("recipe detail", () => {
  it("keeps sections, order, alternatives and pieces yield (AC-06)", async () => {
    const c = new Client(ctx.app);
    const list = (await c.req("GET", "/recipes?q=biscotti")).json as RecipeList;
    const d = (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
    expect(d.yield).toEqual({ raw: "30 biscotti", kind: "pieces", value: "30" });
    expect(d.capabilities).toMatchObject({ canScale: true, canShowInstructions: true, canEdit: false, canEstimateCost: true });
    expect(d.attribution).toMatchObject({ sourceKey: "boh-fame", author: "Boh, fame." });
    expect(d.ingredients[0]).toMatchObject({ name: "farina 00", quantityMin: "250", unit: "g", resolutionStatus: "inferred" });

    const frittata = (await c.req("GET", "/recipes?q=frittata")).json as RecipeList;
    const f = (await c.req("GET", `/recipes/${frittata.items[0]!.id}`)).json as RecipeDetail;
    const alt = f.ingredients.filter((l) => l.alternativeGroup);
    expect(alt.map((l) => l.name)).toEqual(["latte", "acqua"]);
    expect(f.ingredients.find((l) => l.name === "sale")).toMatchObject({ quantityKind: "to_taste", quantityMin: null });
  });

  it("answers 404 for unknown and malformed ids", async () => {
    const c = new Client(ctx.app);
    expect((await c.req("GET", "/recipes/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await c.req("GET", "/recipes/nope")).status).toBe(404);
  });
});

describe("own recipes (AC-04, AC-49)", () => {
  const a = () => new Client(ctx.app);
  let alice: Client;
  let bob: Client;
  let created: RecipeDetail;

  beforeAll(async () => {
    alice = a();
    bob = a();
    await ctx.account(alice);
    await ctx.account(bob);
  });

  it("requires a session to create", async () => {
    expect((await a().req("POST", "/recipes", myRecipe())).status).toBe(401);
  });

  it("creates a private recipe with resolved lines, a family among them", async () => {
    const res = await alice.req("POST", "/recipes", myRecipe());
    expect(res.status).toBe(201);
    created = res.json;
    expect(created).toMatchObject({ visibility: "private", isOwn: true, version: 0, slug: "pasta-della-nonna-tina" });
    expect(created.currentVersion.revision).toBe(1);
    expect(created.capabilities.canEdit).toBe(true);
    const byName = Object.fromEntries(created.ingredients.map((l) => [l.name, l]));
    expect(byName["spaghetti"]).toMatchObject({ resolutionStatus: "inferred", section: null });
    expect(byName["latte"]).toMatchObject({ section: "Per il sugo", alternativeGroup: "a1" });
    // "farina" is the family since step 7 (alimenti.md §4.3): no longer a guess between 00 and 0.
    expect(byName["farina"]).toMatchObject({ resolutionStatus: "inferred", ingredient: { name: "farina" } });
  });

  it("records how each line was matched, and by which matcher (alimenti.md §6.6)", async () => {
    const input = myRecipe({
      title: "Metodo e versione",
      ingredients: parseIngredientsText("200 g di spaghetti\n3 uova grandi\n2 zuchine\n1 cucchiaio di farina\n1 cucchiaio di burro di arachidi"),
    });
    // A person's choice is confirmed, whatever the matcher would say.
    input.ingredients[3]!.ingredientId = (await new Client(ctx.app).req("POST", "/ingredients/resolve", { names: ["farina 00"] })).json.items[0].ingredient.id;
    const res = await alice.req("POST", "/recipes", input);
    expect(res.status).toBe(201);
    const rows = await ctx.db.execute<{ name: string; resolution_status: string; match_method: string | null; matcher_version: number | null }>(sql`
      select ri.name, ri.resolution_status, ri.match_method, ri.matcher_version
      from recipe_ingredients ri join recipes r on r.current_version_id = ri.recipe_version_id
      where r.id = ${(res.json as RecipeDetail).id} order by ri.position`);
    expect(rows.map((r) => [r.name, r.resolution_status, r.match_method, r.matcher_version])).toEqual([
      ["spaghetti", "inferred", "alias", MATCHER_VERSION],
      // A neutral word goes to the note, the alias still finds the ingredient (§4.1).
      ["uova grandi", "inferred", "alias", MATCHER_VERSION],
      // A typo is only proposed, never matched without asking (§6.4).
      ["zuchine", "unresolved", null, MATCHER_VERSION],
      ["farina", "confirmed", "person", MATCHER_VERSION],
      ["burro di arachidi", "inferred", "alias", MATCHER_VERSION],
    ]);
    expect((await alice.req("DELETE", `/recipes/${(res.json as RecipeDetail).id}`)).status).toBe(204);
  });

  it("keeps it invisible to others", async () => {
    expect((await bob.req("GET", `/recipes/${created.id}`)).status).toBe(404);
    expect((await a().req("GET", `/recipes/${created.id}`)).status).toBe(404);
    const bobList = titles((await bob.req("GET", "/recipes?q=nonna")).json);
    expect(bobList).toEqual([]);
    const mine = (await alice.req("GET", "/recipes?mine=true")).json as RecipeList;
    expect(titles(mine)).toEqual(["Pasta della nonna Tina"]);
    expect((await bob.req("PUT", `/favorites/${created.id}`)).status).toBe(404);
    expect((await bob.req("DELETE", `/recipes/${created.id}`)).status).toBe(404);
    expect((await bob.req("POST", `/recipes/${created.id}/versions`, { expectedVersion: 0, recipe: myRecipe() })).status).toBe(404);
  });

  it("excludes an unknown total time from a hard time filter (AC-30)", async () => {
    const quick = titles((await alice.req("GET", "/recipes?mine=true&maxTotalMinutes=600")).json);
    expect(quick).toEqual([]);
  });

  it("adds immutable revisions and rejects stale versions", async () => {
    const res = await alice.req("POST", `/recipes/${created.id}/versions`, { expectedVersion: 0, recipe: myRecipe({ title: "Pasta della nonna Tina, rivista" }) });
    expect(res.status).toBe(201);
    const v2 = res.json as RecipeDetail;
    expect(v2).toMatchObject({ version: 1, title: "Pasta della nonna Tina, rivista", slug: "pasta-della-nonna-tina-rivista" });
    expect(v2.versions.map((v) => v.revision)).toEqual([2, 1]);

    const old = await alice.req("GET", `/recipes/${created.id}/versions/${created.currentVersion.id}`);
    expect(old.json).toMatchObject({ title: "Pasta della nonna Tina", shownVersion: { revision: 1 }, currentVersion: { revision: 2 } });

    const stale = await alice.req("POST", `/recipes/${created.id}/versions`, { expectedVersion: 0, recipe: myRecipe() });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1 });
  });

  it("refuses to edit or delete the public catalog", async () => {
    const pub = ((await alice.req("GET", "/recipes?q=tiramis")).json as RecipeList).items[0]!;
    expect((await alice.req("DELETE", `/recipes/${pub.id}`)).status).toBe(403);
    expect((await alice.req("POST", `/recipes/${pub.id}/versions`, { expectedVersion: 0, recipe: myRecipe() })).status).toBe(403);
  });

  it("validates input: q.b. cannot carry a number", async () => {
    const bad = myRecipe();
    bad.ingredients = [{ ...bad.ingredients[0]!, quantityKind: "to_taste" }];
    const res = await alice.req("POST", "/recipes", bad);
    expect(res.status).toBe(422);
    expect(res.json.error.code).toBe("VALIDATION_FAILED");
  });

  it("manages favorites idempotently", async () => {
    const pub = ((await alice.req("GET", "/recipes?q=tiramis")).json as RecipeList).items[0]!;
    expect((await alice.req("PUT", `/favorites/${pub.id}`)).status).toBe(204);
    expect((await alice.req("PUT", `/favorites/${pub.id}`)).status).toBe(204);
    expect((await alice.req("PUT", `/favorites/${created.id}`)).status).toBe(204);
    const favs = (await alice.req("GET", "/favorites")).json as RecipeList;
    expect(favs.items.map((r) => r.id).sort()).toEqual([pub.id, created.id].sort());
    expect(favs.items.every((r) => r.isFavorite)).toBe(true);
    expect(((await bob.req("GET", "/favorites")).json as RecipeList).items).toEqual([]);
    expect((await alice.req("DELETE", `/favorites/${pub.id}`)).status).toBe(204);
    expect((await alice.req("DELETE", `/favorites/${pub.id}`)).status).toBe(204);
    expect(((await alice.req("GET", "/favorites")).json as RecipeList).items).toHaveLength(1);
  });

  it("exports own recipes in full and favorites by reference (AC-47)", async () => {
    const res = await alice.req("GET", "/me/export");
    expect(res.json.recipes).toHaveLength(1);
    expect(res.json.recipes[0].ingredients.length).toBeGreaterThan(0);
    expect(res.json.favorites).toEqual([expect.objectContaining({ recipeId: created.id, sourceKey: "own" })]);
  });

  it("deletes own recipes", async () => {
    expect((await alice.req("DELETE", `/recipes/${created.id}`)).status).toBe(204);
    expect((await alice.req("GET", `/recipes/${created.id}`)).status).toBe(404);
  });
});

describe("ingredient resolution", () => {
  it("recognizes reviewed aliases and keeps ambiguity visible", async () => {
    const res = await new Client(ctx.app).req("POST", "/ingredients/resolve", { names: ["Uova", "panna", "zibibbo"] });
    expect(res.status).toBe(200);
    const [uova, panna, unknown] = res.json.items;
    expect(uova).toMatchObject({ status: "inferred", ingredient: { name: "uovo" } });
    // «panna» is fresh or cooking cream (alimenti.md §4.3): asked, with both and none chosen.
    expect(panna.status).toBe("unresolved");
    expect(panna.candidates.map((c: { name: string }) => c.name)).toEqual(["panna da cucina", "panna fresca liquida"]);
    expect(unknown).toMatchObject({ status: "unresolved", candidates: [] });
  });

  it("goes through the matcher: neutral words, proposals, allergen warnings (alimenti.md §6)", async () => {
    const names = ["patate medie", "zuchine", "burro", "Ingredienti per 4 persone", "sale e pepe", "spaghetti senza glutine"];
    const res = await new Client(ctx.app).req("POST", "/ingredients/resolve", { names });
    expect(res.status).toBe(200);
    const [patate, zuchine, burro, heading, saleEPepe, glutenFree] = res.json.items;
    // «senza glutine» declares what the catalogue cannot check: asked, and ordinary spaghetti
    // is not offered in its place (§6.5, §7.1).
    expect(glutenFree).toMatchObject({ status: "unresolved", ingredient: null, candidates: [] });
    expect(patate).toMatchObject({ status: "inferred", ingredient: { name: "patata" } });
    // The approximate search proposes, first among the candidates, and selects nothing.
    expect(zuchine).toMatchObject({ status: "unresolved", ingredient: null });
    expect(zuchine.candidates[0]).toMatchObject({ name: "zucchina" });
    expect(burro).toMatchObject({ status: "inferred", ingredient: { name: "burro" } });
    // Not an ingredient, and two ingredients in one row: unresolved, as before.
    expect(heading).toMatchObject({ status: "unresolved", candidates: [] });
    expect(saleEPepe).toMatchObject({ status: "unresolved", candidates: [] });
  });

  it("suggests canonical ingredients by prefix", async () => {
    const res = await new Client(ctx.app).req("GET", "/ingredients/suggest?q=pomod");
    expect(res.json.items.map((i: { name: string }) => i.name)).toEqual(expect.arrayContaining(["pomodoro", "pomodorino"]));
  });
});
