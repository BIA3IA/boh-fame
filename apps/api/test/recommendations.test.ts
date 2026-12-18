import { isPublicVisibility, type RecipeDetail, type RecipeList, type ShoppingList, type ShoppingListSummary, type TodayRecommendations } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadRecipeRefs } from "../src/lists/service.ts";
import { Client, createTestContext } from "./harness.ts";

// 18/12/2026 at 20:00 in Rome: Natale is near, zucca and spinaci are in season, zucchine are not.
let now = new Date("2026-12-18T19:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
});
afterAll(async () => {
  await ctx.dispose();
});

const today = async (c: Client, limit = 12) => {
  const res = await c.req("GET", `/recommendations/today?limit=${limit}`);
  expect(res.status).toBe(200);
  return res.json as TodayRecommendations;
};

const ownRecipe = (title: string) => ({
  title,
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
  difficulty: "easy",
  categories: ["primi"],
  occasions: ["natale"],
  attributes: [],
  ingredients: parseIngredientsText("200 g di spaghetti\nsale q.b."),
  steps: parseStepsText("Cuocete la pasta."),
});

async function slugsOf(ids: string[]): Promise<Map<string, string>> {
  const rows = await ctx.db.select({ id: s.recipes.id, slug: s.recipes.slug }).from(s.recipes).where(inArray(s.recipes.id, ids));
  return new Map(rows.map((r) => [r.id, r.slug]));
}

describe("GET /recommendations/today", () => {
  it("an account's allergies: never a dish that contains them, nor one that can't be checked", async () => {
    const a = await ctx.account();
    await a.req("PUT", "/me/dietary", { allergens: ["latte", "glutine"] });
    // The catalogue has dishes with milk or gluten, so the filter has something to do.
    const all = (await a.req("GET", "/recipes?limit=48")).json as RecipeList;
    expect(all.items.some((r) => r.dietary?.status === "incompatible")).toBe(true);
    const picks = (await today(a)).picks;
    expect(picks.length).toBeGreaterThan(0);
    for (const p of picks) expect(p.recipe.dietary?.status).toBe("compatible");
  });

  it("guests get the time of year: the same all day, Natale and the season say why, never personal", async () => {
    const guest = new Client(ctx.app);
    const a = await today(guest);
    expect(a.day).toBe("2026-12-18");
    expect(a.personal).toBe(false);
    expect(a.picks.length).toBe(12);
    expect(new Set(a.picks.map((p) => p.recipe.id)).size).toBe(12);
    // Same day, same picks, in the same order.
    expect((await today(guest)).picks.map((p) => p.recipe.id)).toEqual(a.picks.map((p) => p.recipe.id));
    for (const p of a.picks) {
      expect(p.recipe.status).toBe("ready");
      expect(isPublicVisibility(p.recipe.visibility)).toBe(true);
      expect(p.reason?.kind).not.toBe("taste");
    }
    // Over a few days of December the Christmas recipes come out and say so; the zucca soup
    // says «Di stagione»; the zucchini frittata never says it.
    const reasons = new Map<string, Set<string>>();
    for (let d = 1; d <= 12; d++) {
      now = new Date(Date.UTC(2026, 11, d, 19));
      for (const p of (await today(guest)).picks) {
        const set = reasons.get(p.recipe.id) ?? new Set<string>();
        set.add(p.reason?.text ?? "");
        reasons.set(p.recipe.id, set);
      }
    }
    now = new Date("2026-12-18T19:00:00Z");
    const slugs = await slugsOf([...reasons.keys()]);
    const bySlug = (slug: string) => [...reasons.entries()].find(([id]) => slugs.get(id) === slug)?.[1];
    expect(bySlug("lasagne-alla-bolognese")).toEqual(new Set(["Per Natale"]));
    expect(bySlug("biscotti-di-frolla")).toEqual(new Set(["Per Natale"]));
    expect(bySlug("vellutata-di-zucca")).toEqual(new Set(["Di stagione"]));
    expect(bySlug("frittata-di-zucchine") ?? new Set()).not.toContain("Di stagione");
  });

  it("changes from one day to the next", async () => {
    const guest = new Client(ctx.app);
    const a = (await today(guest, 6)).picks.map((p) => p.recipe.id);
    now = new Date("2026-12-19T19:00:00Z");
    const b = (await today(guest, 6)).picks.map((p) => p.recipe.id);
    now = new Date("2026-12-18T19:00:00Z");
    expect(b).not.toEqual(a);
  });

  it("accounts: their own recipes take part, «non rifarei» never, liked and favourites say why; nobody else's data leaks", async () => {
    const a = await ctx.account();
    const mine = (await a.req("POST", "/recipes", ownRecipe("Spaghetti della vigilia"))).json as RecipeDetail;
    const catalog = ((await a.req("GET", "/recipes?limit=48")).json as RecipeList).items.filter((r) => !r.isOwn);
    const [never, liked, fav] = catalog;
    const version = async (id: string) => ((await a.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    expect((await a.req("POST", "/cooking-records", { operationId: "today-never-0001", recipeVersionId: await version(never!.id), feedback: "never" })).status).toBe(201);
    expect((await a.req("POST", "/cooking-records", { operationId: "today-liked-0001", recipeVersionId: await version(liked!.id), feedback: "again" })).status).toBe(201);
    expect((await a.req("PUT", `/favorites/${fav!.id}`)).status).toBe(204);
    await ctx.db.update(s.cookingRecords).set({ cookedAt: new Date("2026-11-20T12:00:00Z") }).where(inArray(s.cookingRecords.operationId, ["today-never-0001", "today-liked-0001"]));

    const seen = new Map<string, Set<string>>();
    for (let d = 1; d <= 15; d++) {
      now = new Date(Date.UTC(2026, 11, d, 19));
      const res = await today(a);
      expect(res.personal).toBe(true);
      expect(res.picks.map((p) => p.recipe.id)).not.toContain(never!.id);
      for (const p of res.picks) {
        const set = seen.get(p.recipe.id) ?? new Set<string>();
        set.add(p.reason?.text ?? "");
        seen.set(p.recipe.id, set);
      }
    }
    now = new Date("2026-12-18T19:00:00Z");
    expect(seen.has(mine.id)).toBe(true);
    expect(seen.get(mine.id)).toEqual(new Set(["Per Natale"]));
    expect(seen.get(liked!.id)).toBeDefined();
    expect(seen.get(fav!.id)).toBeDefined();
    // The strongest factor speaks: liked ×2.5 and favourite ×1.8 lose only to a feast near (×3).
    for (const [id, expected] of [
      [liked!.id, "Ti era piaciuta"],
      [fav!.id, "Tra i tuoi preferiti"],
    ] as const) {
      for (const text of seen.get(id)!) expect([expected, "Per Natale"]).toContain(text);
    }

    // Another account and a guest: no own recipe of a, no «non rifarei» filter, no taste reasons.
    const b = await ctx.account();
    const guest = new Client(ctx.app);
    for (const other of [b, guest]) {
      const ids = new Set<string>();
      for (let d = 1; d <= 15; d++) {
        now = new Date(Date.UTC(2026, 11, d, 19));
        for (const p of (await today(other)).picks) {
          ids.add(p.recipe.id);
          expect(p.reason?.kind).not.toBe("taste");
        }
      }
      now = new Date("2026-12-18T19:00:00Z");
      expect(ids.has(mine.id)).toBe(false);
      expect(ids.has(never!.id)).toBe(true);
    }
  });

  it("a recipe that is not ready is never picked, even the account's own", async () => {
    const a = await ctx.account();
    const draft = (await a.req("POST", "/recipes", ownRecipe("Bozza di Natale"))).json as RecipeDetail;
    await ctx.db.update(s.recipes).set({ status: "needs_review" }).where(eq(s.recipes.id, draft.id));
    for (let d = 1; d <= 10; d++) {
      now = new Date(Date.UTC(2026, 11, d, 19));
      expect((await today(a)).picks.map((p) => p.recipe.id)).not.toContain(draft.id);
    }
    now = new Date("2026-12-18T19:00:00Z");
  });

  it("an empty catalogue answers an empty list; a bad limit answers 422", async () => {
    const empty = await createTestContext({ now: () => now });
    try {
      const res = await new Client(empty.app).req("GET", "/recommendations/today");
      expect(res.status).toBe(200);
      expect((res.json as TodayRecommendations).picks).toEqual([]);
    } finally {
      await empty.dispose();
    }
    expect((await new Client(ctx.app).req("GET", "/recommendations/today?limit=0")).status).toBe(422);
    expect((await new Client(ctx.app).req("GET", "/recommendations/today?limit=abc")).status).toBe(422);
  });
});

describe("shopping list summaries carry their recipes", () => {
  it("in the list's order, with title, slug and categories; a deleted recipe stays a title only", async () => {
    const a = await ctx.account();
    const find = async (q: string) => ((await a.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList).items[0]!;
    const carbonara = await find("carbonara");
    const own = (await a.req("POST", "/recipes", ownRecipe("Spaghetti per la lista"))).json as RecipeDetail;
    const version = async (id: string) => ((await a.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    const created = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: await version(own.id) }, { recipeVersionId: await version(carbonara.id) }] });
    expect(created.status).toBe(201);
    const list = created.json as ShoppingList;
    expect(list.recipes.map((r) => r.id)).toEqual([own.id, carbonara.id]);

    const summaries = (await a.req("GET", "/shopping-lists")).json.items as ShoppingListSummary[];
    const summary = summaries.find((l) => l.id === list.id)!;
    expect(summary.recipes).toEqual([
      { id: own.id, slug: own.slug, title: "Spaghetti per la lista", imageUrl: null, imageAlt: null, categories: ["primi"] },
      { id: carbonara.id, slug: carbonara.slug, title: carbonara.title, imageUrl: carbonara.imageUrl, imageAlt: carbonara.imageAlt, categories: carbonara.categories },
    ]);

    expect((await a.req("DELETE", `/recipes/${own.id}`)).status).toBe(204);
    const after = ((await a.req("GET", "/shopping-lists")).json.items as ShoppingListSummary[]).find((l) => l.id === list.id)!;
    expect(after.recipeTitles).toEqual(["Spaghetti per la lista", carbonara.title]);
    expect(after.recipes.map((r) => r.id)).toEqual([carbonara.id]);
  });

  it("cards show only what the reader may open: a private recipe only to its owner, never on a room list (no reader)", async () => {
    const a = await ctx.account();
    const own = (await a.req("POST", "/recipes", ownRecipe("Spaghetti segreti"))).json as RecipeDetail;
    const pub = ((await a.req("GET", "/recipes?q=carbonara")).json as RecipeList).items[0]!;
    const me = (await a.req("GET", "/me")).json as { principalId: string };
    const other = await ctx.account();
    const otherId = ((await other.req("GET", "/me")).json as { principalId: string }).principalId;
    const ids = [own.id, pub.id];
    expect([...(await loadRecipeRefs(ctx.db, me.principalId, ids)).keys()].sort()).toEqual(ids.slice().sort());
    // Room lists pass no reader: members are not the host.
    expect([...(await loadRecipeRefs(ctx.db, null, ids)).keys()]).toEqual([pub.id]);
    expect([...(await loadRecipeRefs(ctx.db, otherId, ids)).keys()]).toEqual([pub.id]);
  });
});
