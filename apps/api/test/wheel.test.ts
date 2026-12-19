import type { RecipeDetail, RecipeList, WheelFillResponse } from "@boh/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/** The personal wheel's fill (docs/decisions.md, «Boh, sceglie la ruota»). The 18 sample recipes are the catalogue. */

let now = new Date("2026-12-18T12:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => now });
});
afterAll(async () => ctx?.dispose());

async function recipe(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

describe("POST /wheel-fill", () => {
  it("works for guests too, varied, from the visible catalogue", async () => {
    const res = await new Client(ctx.app).req("POST", "/wheel-fill", { count: 6, seed: "guest" });
    expect(res.status).toBe(200);
    const body = res.json as WheelFillResponse;
    expect(body.personal).toBe(false);
    expect(body.items).toHaveLength(6);
    expect(new Set(body.items.map((i) => i.recipeId)).size).toBe(6);
    // Six categories exist among the samples: no repeats before they run out.
    expect(new Set(body.items.map((i) => i.category)).size).toBe(6);
    // No taste for a guest: at most the meal's sentence (a working-day lunch, docs/algoritmi/consigli.md §5.4).
    expect(body.items.every((i) => (i.reason === null || i.reason === "Veloce per un pranzo in settimana") && i.dietary === null)).toBe(true);
    // Same seed, same wheel; the entries already on it are skipped.
    const again = (await new Client(ctx.app).req("POST", "/wheel-fill", { count: 6, seed: "guest" })).json as WheelFillResponse;
    expect(again.items.map((i) => i.recipeId)).toEqual(body.items.map((i) => i.recipeId));
    const skipped = (await new Client(ctx.app).req("POST", "/wheel-fill", { count: 12, seed: "guest", exclude: body.items.map((i) => i.recipeId) })).json as WheelFillResponse;
    expect(skipped.items.some((i) => body.items.some((b) => b.recipeId === i.recipeId))).toBe(false);
  });

  it("signed in: Sorprendimi's taste profile; never «non rifarei» or allergens, recent dishes only in the places left", async () => {
    const a = await ctx.account();
    await a.req("PUT", "/me/dietary", { allergens: ["latte"] });
    const hummus = await recipe(a, "hummus");
    const patate = await recipe(a, "patate al forno");
    const bruschette = await recipe(a, "bruschette");
    const aglio = await recipe(a, "aglio, olio");
    expect((await a.req("PUT", `/favorites/${hummus.id}`)).status).toBe(204);
    // Rated «rifarei» ten days ago, «non rifarei» ten days ago, and cooked yesterday.
    now = new Date("2026-12-08T12:00:00Z");
    expect((await a.req("POST", "/cooking-records", { operationId: "wheel-fill-again-1", recipeVersionId: patate.shownVersion.id, feedback: "again" })).status).toBe(201);
    expect((await a.req("POST", "/cooking-records", { operationId: "wheel-fill-never-1", recipeVersionId: bruschette.shownVersion.id, feedback: "never" })).status).toBe(201);
    now = new Date("2026-12-17T12:00:00Z");
    expect((await a.req("POST", "/cooking-records", { operationId: "wheel-fill-recent-1", recipeVersionId: aglio.shownVersion.id, feedback: "again" })).status).toBe(201);
    now = new Date("2026-12-18T12:00:00Z");

    const body = (await a.req("POST", "/wheel-fill", { count: 8, seed: "mine" })).json as WheelFillResponse;
    expect(body.personal).toBe(true);
    const ids = body.items.map((i) => i.recipeId);
    // Sorprendimi's weighted draw: the liked and the saved are likelier, with its own words.
    expect(ids).toContain(hummus.id);
    expect(ids).toContain(patate.id);
    expect(body.items.find((i) => i.recipeId === hummus.id)!.reason).toBe("Tra i tuoi preferiti");
    expect(body.items.find((i) => i.recipeId === patate.id)!.reason).toBe("Ti era piaciuta");
    // Never «non rifarei» or an allergen.
    expect(ids).not.toContain(bruschette.id);
    // Cooked yesterday: queued (docs/algoritmi/consigli.md, decision 3). With milk left out, the
    // other safe ones don't fill eight places: it takes one after all of them, before the ones to
    // check, and its «rifarei» says nothing while it is held back.
    const recent = ids.indexOf(aglio.id);
    expect(recent).toBeGreaterThanOrEqual(0);
    expect(body.items.slice(0, recent).every((i) => i.dietary?.status !== "unverified")).toBe(true);
    expect(body.items.slice(recent + 1).every((i) => i.dietary?.status === "unverified")).toBe(true);
    expect(body.items[recent]!.reason).toBeNull();
    const carbonara = await recipe(a, "carbonara");
    expect(ids).not.toContain(carbonara.id);
    expect(body.items.every((i) => i.dietary?.status !== "incompatible")).toBe(true);
    // To check against the allergies only after every safe one.
    const firstToCheck = body.items.findIndex((i) => i.dietary?.status === "unverified");
    if (firstToCheck >= 0) expect(body.items.slice(firstToCheck).every((i) => i.dietary?.status === "unverified")).toBe(true);
  });
});
