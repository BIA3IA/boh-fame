import type { CookingRecordList, RecipeDetail, RecipeInput, RecipeList, RecipeSearchResponse, RoomCreated, RoomView, ShoppingList, SuggestionsResponse } from "@boh/contracts";
import { removeSampleCatalog, schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Owner's decisions of 18/12/2026 (docs/decisions.md): the 18 synthetic `boh-fame` recipes
 * leave production (deleted at start, dependents kept as snapshots), and own recipes can be
 * public or private, with no two public ones under the same title.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

function ownRecipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
    difficulty: "easy",
    categories: ["secondi"],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("4 uova\nsale q.b."),
    steps: parseStepsText("Sbattete le uova.\nCuocete in padella."),
  };
}

async function guest() {
  const c = new Client(ctx.app);
  await c.guest();
  return c;
}

async function catalogRecipe(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

const sampleCount = async () =>
  (
    await ctx.db.execute<{ n: number }>(
      sql`select count(*)::int as n from recipes r join recipe_sources src on src.id = r.source_id where src.key = 'boh-fame'`,
    )
  )[0]!.n;

describe("own recipes: «Rendila pubblica» or «Tienila per te»", () => {
  let alice: Client;
  let bob: Client;
  beforeAll(async () => {
    alice = await ctx.account();
    bob = await ctx.account();
  });

  it("keeps a new recipe private unless asked, and lets everyone read a public one", async () => {
    const priv = await alice.req("POST", "/recipes", ownRecipe("Frittata solo mia"));
    expect(priv.status).toBe(201);
    expect(priv.json).toMatchObject({ visibility: "private", isOwn: true });
    expect((await bob.req("GET", `/recipes/${priv.json.id}`)).status).toBe(404);

    const pub = await alice.req("POST", "/recipes", { ...ownRecipe("Frittata per tutti"), visibility: "public" });
    expect(pub.status).toBe(201);
    expect(pub.json).toMatchObject({ visibility: "public", isOwn: true, capabilities: { canEdit: true } });
    for (const reader of [bob, await guest(), new Client(ctx.app)]) {
      const res = await reader.req("GET", `/recipes/${pub.json.id}`);
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ visibility: "public", isOwn: false, capabilities: { canEdit: false, canShowInstructions: true } });
    }
    expect(((await new Client(ctx.app).req("GET", "/recipes?q=frittata%20per")).json as RecipeList).items.map((r) => r.id)).toEqual([pub.json.id]);
    // Read-only for others.
    expect((await bob.req("POST", `/recipes/${pub.json.id}/versions`, { expectedVersion: 0, recipe: ownRecipe("Mia ora") })).status).toBe(403);
    expect((await bob.req("DELETE", `/recipes/${pub.json.id}`)).status).toBe(403);
  });

  it("refuses a second public recipe with the same title, case and accents ignored, and allows private copies", async () => {
    await alice.req("POST", "/recipes", { ...ownRecipe("Caffè shakerato"), visibility: "public" });
    const first = ((await alice.req("GET", "/recipes?q=shakerato")).json as RecipeList).items[0]!;

    const dup = await bob.req("POST", "/recipes", { ...ownRecipe("  caffe SHAKERATO "), visibility: "public" });
    expect(dup.status).toBe(409);
    expect(dup.json.error).toMatchObject({ code: "DUPLICATE_RECIPE", details: { recipeId: first.id, title: "Caffè shakerato" } });

    const mine = await bob.req("POST", "/recipes", ownRecipe("Caffè shakerato"));
    expect(mine.status).toBe(201);
    // Making the private copy public later meets the same check; renaming it is fine.
    const toPublic = await bob.req("POST", `/recipes/${mine.json.id}/versions`, { expectedVersion: 0, recipe: ownRecipe("Caffè shakerato"), visibility: "public" });
    expect(toPublic.status).toBe(409);
    expect(toPublic.json.error.code).toBe("DUPLICATE_RECIPE");
    const renamed = await bob.req("POST", `/recipes/${mine.json.id}/versions`, { expectedVersion: 0, recipe: ownRecipe("Caffè shakerato alla vaniglia"), visibility: "public" });
    expect(renamed.status).toBe(201);
    expect(renamed.json).toMatchObject({ visibility: "public", title: "Caffè shakerato alla vaniglia" });

    // A public recipe keeps its own title on edit, and can go back to private.
    const back = await bob.req("POST", `/recipes/${mine.json.id}/versions`, { expectedVersion: 1, recipe: ownRecipe("Caffè shakerato alla vaniglia"), visibility: "private" });
    expect(back.status).toBe(201);
    expect(back.json.visibility).toBe("private");
    expect((await alice.req("GET", `/recipes/${mine.json.id}`)).status).toBe(404);
  });

  it("switches «Privata» from the recipe page without a new revision, with the same title check", async () => {
    const mine = await bob.req("POST", "/recipes", ownRecipe("Frittata dell'interruttore"));
    expect(mine.json).toMatchObject({ visibility: "private", version: 0 });
    const pub = await bob.req("PUT", `/recipes/${mine.json.id}/visibility`, { expectedVersion: 0, visibility: "public" });
    expect(pub.status).toBe(200);
    expect(pub.json).toMatchObject({ visibility: "public", version: 1, currentVersion: { revision: 1 } });
    expect((await alice.req("GET", `/recipes/${mine.json.id}`)).status).toBe(200);
    // A stale switch is a conflict, not a silent overwrite.
    expect((await bob.req("PUT", `/recipes/${mine.json.id}/visibility`, { expectedVersion: 0, visibility: "private" })).status).toBe(409);
    const back = await bob.req("PUT", `/recipes/${mine.json.id}/visibility`, { expectedVersion: 1, visibility: "private" });
    expect(back.json).toMatchObject({ visibility: "private", version: 2 });
    expect((await alice.req("GET", `/recipes/${mine.json.id}`)).status).toBe(404);
    // Already private: nothing changes, not even the version, and a repeated switch is no conflict.
    const again = await bob.req("PUT", `/recipes/${mine.json.id}/visibility`, { expectedVersion: 1, visibility: "private" });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ visibility: "private", version: 2 });

    // Same title as a public recipe: refused when going public.
    await alice.req("POST", "/recipes", { ...ownRecipe("Torta dell'interruttore"), visibility: "public" });
    const copy = await bob.req("POST", "/recipes", ownRecipe("Torta dell'interruttore"));
    const dup = await bob.req("PUT", `/recipes/${copy.json.id}/visibility`, { expectedVersion: 0, visibility: "public" });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe("DUPLICATE_RECIPE");
    // A stale request says so before the title check: reloading is what helps.
    const stale = await bob.req("PUT", `/recipes/${copy.json.id}/visibility`, { expectedVersion: 7, visibility: "public" });
    expect(stale.status).toBe(409);
    expect(stale.json.error.code).toBe("VERSION_CONFLICT");

    // Someone else's recipe: read-only (public) or not found (private).
    const alices = ((await alice.req("GET", "/recipes?q=interruttore&mine=true")).json as RecipeList).items[0]!;
    expect((await bob.req("PUT", `/recipes/${alices.id}/visibility`, { expectedVersion: 0, visibility: "private" })).status).toBe(403);
    expect((await alice.req("PUT", `/recipes/${copy.json.id}/visibility`, { expectedVersion: 0, visibility: "public" })).status).toBe(404);
  });

  it("checks titles against the curated catalog too", async () => {
    const carbonara = await catalogRecipe(alice, "carbonara");
    const dup = await alice.req("POST", "/recipes", { ...ownRecipe(carbonara.title.toUpperCase()), visibility: "public" });
    expect(dup.status).toBe(409);
    expect(dup.json.error.details.recipeId).toBe(carbonara.id);
  });
});

describe("production start: the sample recipes are deleted (removeSampleCatalog)", () => {
  it("deletes the 18 `boh-fame` recipes, keeps what users wrote, and leaves no broken reference", async () => {
    const a = await ctx.account();
    const carbonara = await catalogRecipe(a, "carbonara");
    const aglio = await catalogRecipe(a, "aglio");
    expect(await sampleCount()).toBe(18);

    // References from everywhere: favorite, history, shopping list, vote round, wheel.
    expect((await a.req("PUT", `/favorites/${carbonara.id}`)).status).toBe(204);
    expect((await a.req("POST", "/cooking-records", { operationId: "sample-cleanup-0001", recipeVersionId: carbonara.shownVersion.id })).status).toBe(201);
    const list = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: carbonara.shownVersion.id }] });
    expect(list.status).toBe(201);
    const own = await a.req("POST", "/recipes", { ...ownRecipe("Uova strapazzate di casa"), visibility: "public" });
    const priv = await a.req("POST", "/recipes", ownRecipe("Uova di nascosto"));

    const host = await guest();
    const vote = (await host.req("POST", "/rooms", { displayName: "Anna" })).json as RoomCreated;
    const round = await host.req("POST", `/rooms/${vote.room.id}/rounds`, { expectedVersion: vote.room.version, recipeIds: [carbonara.id, own.json.id] });
    expect(round.status).toBe(201);
    const wheel = (await host.req("POST", "/rooms", { displayName: "Anna", mode: "wheel" })).json as RoomCreated;
    expect((await host.req("PUT", `/rooms/${wheel.room.id}/wheel/pick`, { kind: "recipe", recipeId: aglio.id })).status).toBe(200);
    const bruno = await guest();
    expect((await bruno.req("POST", "/rooms/join", { token: wheel.inviteToken, displayName: "Bruno" })).status).toBe(200);
    expect((await bruno.req("PUT", `/rooms/${wheel.room.id}/wheel/pick`, { kind: "text", title: "Pizza" })).status).toBe(200);
    expect((await host.req("POST", `/rooms/${wheel.room.id}/wheel/draws`, { expectedDraws: 0 })).status).toBe(201);
    const wheelBefore = (await host.req("GET", `/rooms/${wheel.room.id}`)).json as RoomView;

    const removed = await removeSampleCatalog(ctx.db);
    expect(removed).toEqual({ recipes: 18, wheelPicks: 1 });
    expect(await sampleCount()).toBe(0);
    // Running it again at the next start finds nothing.
    expect(await removeSampleCatalog(ctx.db)).toEqual({ recipes: 0, wheelPicks: 0 });

    // Other recipes untouched.
    expect((await a.req("GET", `/recipes/${own.json.id}`)).status).toBe(200);
    expect((await a.req("GET", `/recipes/${priv.json.id}`)).json).toMatchObject({ visibility: "private", title: "Uova di nascosto" });
    const [versions] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from recipe_versions where recipe_id = ${own.json.id}`);
    expect(versions!.n).toBe(1);

    // Gone from the catalog, the proposals and the room suggestions.
    const anon = new Client(ctx.app);
    expect((await anon.req("GET", `/recipes/${carbonara.id}`)).status).toBe(404);
    const catalog = ((await anon.req("GET", "/recipes?limit=48")).json as RecipeList).items;
    expect(catalog.map((r) => r.attribution.sourceKey)).not.toContain("boh-fame");
    expect(catalog.map((r) => r.id)).toContain(own.json.id);
    const search = (await anon.req("POST", "/recipe-search", { limit: 48 })).json as RecipeSearchResponse;
    const proposed = [...search.results, ...search.indicative].map((r) => r.recipe.attribution.sourceKey);
    expect(proposed).not.toContain("boh-fame");
    const sugg = (await host.req("POST", `/rooms/${vote.room.id}/suggestions`, {})).json as SuggestionsResponse;
    expect(sugg.items.map((x) => x.recipeId)).not.toContain(carbonara.id);
    expect(sugg.items.map((x) => x.title)).toContain("Uova strapazzate di casa");

    // References: the saved title stays, without a link.
    expect(((await a.req("GET", "/favorites")).json as RecipeList).items).toEqual([]);
    const history = (await a.req("GET", "/cooking-records")).json as CookingRecordList;
    expect(history.items[0]).toMatchObject({ title: carbonara.title, recipeId: null, recipeVersionId: null, recipe: null });
    const savedList = await a.req("GET", `/shopping-lists/${list.json.id}`);
    expect(savedList.status).toBe(200);
    expect((savedList.json as ShoppingList).selections[0]).toMatchObject({ title: carbonara.title, recipeId: null });
    const voteRoom = await host.req("GET", `/rooms/${vote.room.id}`);
    expect(voteRoom.status).toBe(200);
    const candidates = (voteRoom.json as RoomView).round!.candidates;
    expect(candidates.find((c) => c.title === carbonara.title)).toMatchObject({ recipeId: null, recipeVersionId: null, isPublic: false });
    expect(candidates.find((c) => c.title === "Uova strapazzate di casa")).toMatchObject({ recipeId: own.json.id, isPublic: true });
    const wheelRoom = (await host.req("GET", `/rooms/${wheel.room.id}`)).json as RoomView;
    expect(wheelRoom.version).toBeGreaterThan(wheelBefore.version);
    expect(wheelRoom.wheel.picks.find((p) => p.title === aglio.title)).toMatchObject({ kind: "text", recipeId: null, recipeVersionId: null });
    const drawn = wheelRoom.wheel.draws[0]!.entries.find((e) => e.title === aglio.title);
    expect(drawn).toMatchObject({ kind: "text", recipeId: null, recipeVersionId: null, isPublic: false });
    // The room still works: a new draw uses the plain title.
    expect((await host.req("POST", `/rooms/${wheel.room.id}/wheel/draws`, { expectedDraws: 1 })).status).toBe(201);
    const [pick] = await ctx.db.select().from(s.wheelPicks).where(eq(s.wheelPicks.title, aglio.title));
    expect(pick).toMatchObject({ kind: "text", recipeId: null });
  });
});
