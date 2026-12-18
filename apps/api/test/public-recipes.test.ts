import type { RecipeDetail, RecipeInput, RecipeList } from "@boh/contracts";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Owner's decision of 18/12/2026 (docs/decisions.md): own recipes can be public or private,
 * with no two public ones under the same title.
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

  it("checks titles against the curated catalog too", async () => {
    const carbonara = await catalogRecipe(alice, "carbonara");
    const dup = await alice.req("POST", "/recipes", { ...ownRecipe(carbonara.title.toUpperCase()), visibility: "public" });
    expect(dup.status).toBe(409);
    expect(dup.json.error.details.recipeId).toBe(carbonara.id);
  });
});
