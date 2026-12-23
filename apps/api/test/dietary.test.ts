import type { DietaryProfile, RecipeDetail, RecipeList, RecipeSearchResponse, RoomCreated, SuggestionsResponse } from "@boh/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Allergies and foods a person doesn't eat (spec §9.7; docs/decisions.md, «Allergie e cibi che
 * non mangi»). The 18 sample recipes are the catalogue here.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

async function recipe(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

const allTitles = (r: RecipeSearchResponse) => [...r.results, ...r.indicative].map((x) => x.recipe.title);

describe("the profile: /me/dietary", () => {
  it("needs an account: 401 without a session, 403 for a guest", async () => {
    const anon = await new Client(ctx.app).req("GET", "/me/dietary");
    expect([anon.status, anon.json.error.code]).toEqual([401, "ACCOUNT_REQUIRED"]);
    const guest = new Client(ctx.app);
    await guest.guest();
    const put = await guest.req("PUT", "/me/dietary", { allergens: ["glutine"] });
    expect([put.status, put.json.error.code]).toEqual([403, "ACCOUNT_REQUIRED"]);
  });

  it("is saved whole, private to its owner, exported, and validated", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    expect((await a.req("GET", "/me/dietary")).json).toEqual({ allergens: [], avoidedIngredients: [] });
    const coriandolo = await ingredientId(a, "coriandolo");
    const saved = await a.req("PUT", "/me/dietary", { allergens: ["latte", "frutta_a_guscio", "latte"], avoidedIngredientIds: [coriandolo] });
    expect(saved.status).toBe(200);
    expect(saved.json as DietaryProfile).toEqual({ allergens: ["latte", "frutta_a_guscio"], avoidedIngredients: [{ id: coriandolo, name: "coriandolo" }] });
    // Someone else's profile is untouched and unseen.
    expect((await b.req("GET", "/me/dietary")).json).toEqual({ allergens: [], avoidedIngredients: [] });
    // Replaced, not merged.
    expect((await a.req("PUT", "/me/dietary", { allergens: ["sesamo"] })).json).toEqual({ allergens: ["sesamo"], avoidedIngredients: [] });
    expect((await a.req("GET", "/me/export")).json.dietary).toEqual({ allergens: ["sesamo"], avoidedIngredients: [] });

    expect((await a.req("PUT", "/me/dietary", { allergens: ["pomodoro"] })).status).toBe(422);
    expect((await a.req("PUT", "/me/dietary", { avoidedIngredientIds: ["00000000-0000-4000-8000-00000000abcd"] })).status).toBe(422);
  });
});

describe("recipes that contain them are never proposed", () => {
  it("/scegli leaves them out and says how many; the catalogue shows «Contiene» instead of hiding", async () => {
    const a = await ctx.account();
    const before = (await a.req("POST", "/recipe-search", { mode: "catalog", limit: 48 })).json as RecipeSearchResponse;
    expect(before.dietaryExcludedCount).toBe(0);
    expect(allTitles(before)).toContain("Spaghetti alla carbonara");

    await a.req("PUT", "/me/dietary", { allergens: ["latte"] });
    const after = (await a.req("POST", "/recipe-search", { mode: "catalog", limit: 48 })).json as RecipeSearchResponse;
    const titles = allTitles(after);
    for (const t of ["Spaghetti alla carbonara", "Tiramisù", "Lasagne alla bolognese", "Polenta concia", "Risotto alla milanese", "Torta di mele soffice"]) expect(titles).not.toContain(t);
    // Parmigiano is optional in pasta al pomodoro: proposed only as "to check", never as sure.
    expect(after.results.map((r) => r.recipe.title)).not.toContain("Pasta al pomodoro e basilico");
    const pomodoro = after.indicative.find((r) => r.recipe.title === "Pasta al pomodoro e basilico")!;
    expect(pomodoro.uncertainties[0]).toMatch(/^Da controllare per le tue allergie/);
    // Safe ones stay.
    expect(titles).toContain("Spaghetti aglio, olio e peperoncino");
    expect(after.dietaryExcludedCount).toBeGreaterThanOrEqual(6);

    const carbonara = await recipe(a, "carbonara");
    expect(carbonara.dietary).toMatchObject({ status: "incompatible", contains: ["latte e derivati"] });
    expect(carbonara.dietary!.notes.join(" ")).toContain("pecorino romano");
    const list = (await a.req("GET", "/recipes?q=carbonara")).json as RecipeList;
    expect(list.items[0]!.dietary?.status).toBe("incompatible");
    expect((await recipe(a, "aglio, olio")).dietary).toEqual({ status: "compatible", contains: [], notes: [], unrecognised: [] });

    // A guest has no profile: nothing to say.
    const guest = new Client(ctx.app);
    expect((await recipe(guest, "carbonara")).dietary).toBeNull();
  });

  it("names the lines nobody recognised, only to who has a profile", async () => {
    const a = await ctx.account();
    const line = (name: string) => ({
      rawText: name,
      section: null,
      name,
      ingredientId: null,
      quantityKind: "unspecified",
      quantityMin: null,
      quantityMax: null,
      unit: null,
      unitText: null,
      preparationNote: null,
      optional: false,
      alternativeGroup: null,
      scaling: "manual",
    });
    const made = await a.req("POST", "/recipes", {
      title: "Zuppa inventata",
      description: null,
      yield: { raw: null, kind: "servings", value: "2" },
      times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
      difficulty: "unknown",
      categories: ["primi"],
      occasions: [],
      attributes: [],
      ingredients: [line("Salsa Zorbax"), line("sale"), line("Foglie di Quolp"), line("Salsa Zorbax")],
      steps: [],
    });
    expect(made.status).toBe(201);
    const read = async () => ((await a.req("GET", `/recipes/${made.json.id}`)).json as RecipeDetail).dietary;
    expect(await read()).toBeNull();
    await a.req("PUT", "/me/dietary", { allergens: ["latte"] });
    expect(await read()).toMatchObject({ status: "unverified", unrecognised: ["Salsa Zorbax", "Foglie di Quolp"] });
    // «Boh, scegli tu» gives the reason in words, with the names.
    const found = (await a.req("POST", "/recipe-search", { mode: "catalog", limit: 48 })).json as RecipeSearchResponse;
    const zuppa = found.indicative.find((r) => r.recipe.title === "Zuppa inventata")!;
    expect(zuppa.uncertainties[0]).toMatch(/^Da controllare per le tue allergie: Non riconosciamo 2 ingredienti: .*Salsa Zorbax.*Foglie di Quolp/);
  });

  it("a single avoided ingredient is enough", async () => {
    const a = await ctx.account();
    await a.req("PUT", "/me/dietary", { avoidedIngredientIds: [await ingredientId(a, "guanciale")] });
    const res = (await a.req("POST", "/recipe-search", { mode: "catalog", limit: 48 })).json as RecipeSearchResponse;
    expect(allTitles(res)).not.toContain("Spaghetti alla carbonara");
    expect(res.dietaryExcludedCount).toBe(1);
    expect((await recipe(a, "carbonara")).dietary).toMatchObject({ status: "incompatible", contains: ["guanciale"] });
  });

  it("rooms: allergens in a member's constraints keep those recipes out of the candidates", async () => {
    const host = new Client(ctx.app);
    await host.guest();
    const created = (await host.req("POST", "/rooms", { displayName: "Anna", constraints: { allergens: ["glutine"] } })).json as RoomCreated;
    const id = created.room.id;
    const sugg = (await host.req("POST", `/rooms/${id}/suggestions`, {})).json as SuggestionsResponse;
    const titles = sugg.items.map((i) => i.title);
    expect(titles).not.toContain("Spaghetti alla carbonara");
    expect(titles).not.toContain("Focaccia a lunga lievitazione");
    expect(titles).toContain("Hummus di ceci");
    expect(sugg.incompatibleCount).toBeGreaterThan(0);
    const view = (await host.req("GET", `/rooms/${id}`)).json;
    expect(view.me.constraints.allergens).toEqual(["glutine"]);
    expect(view.constraintsSummary.allergens).toEqual(["glutine"]);
    const carbonara = await recipe(host, "carbonara");
    const round = await host.req("POST", `/rooms/${id}/rounds`, { expectedVersion: view.version, recipeIds: [carbonara.id] });
    expect(round.status).toBe(422);
    expect(round.json.error.message).toContain("Spaghetti alla carbonara");
  });
});
