import type { RecipeDetail, RecipeList } from "@boh/contracts";
import { cleanStepPhotoMarkers, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Recipes imported before 19/12/2026 kept the source's photo numbers in their steps. The
 * production seed takes them out of saved versions and of drafts still to check, once.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => ctx?.dispose());

const WITH_MARKERS = [
  "Tritate la cipolla 1 . Unite un filo d'olio 2 e cuocete per 5 minuti.",
  "Versate il riso 3 e tostatelo per 3 minuti 4 .",
  "Servite subito 5 !",
];
const CLEAN = ["Tritate la cipolla. Unite un filo d'olio e cuocete per 5 minuti.", "Versate il riso e tostatelo per 3 minuti.", "Servite subito!"];

describe("photo numbers in saved steps", () => {
  it("are taken out of a saved version and of a ready draft, and a second run changes nothing", async () => {
    const guest = await ctx.account();
    const list = (await guest.req("GET", "/recipes?limit=1")).json as RecipeList;
    const id = list.items[0]!.id;
    const versionId = ((await guest.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
    await ctx.db.delete(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, versionId));
    await ctx.db.insert(s.recipeSteps).values(WITH_MARKERS.map((text, position) => ({ recipeVersionId: versionId, position, text })));
    const owner = (await new Client(ctx.app).guest()).json as { principalId: string };
    const [source] = await ctx.db.select({ id: s.recipeSources.id }).from(s.recipeSources).limit(1);
    const draftRecipe = { title: "Risotto di prova", steps: WITH_MARKERS.map((text) => ({ section: null, text, timerSeconds: null })) };
    const [ready] = await ctx.db
      .insert(s.recipeDrafts)
      .values({ ownerPrincipalId: owner.principalId, sourceId: source!.id, canonicalUrl: "https://ricette.example.it/a", extracted: {}, recipe: draftRecipe, sourceContentHash: "a" })
      .returning({ id: s.recipeDrafts.id });
    const [committed] = await ctx.db
      .insert(s.recipeDrafts)
      .values({ ownerPrincipalId: owner.principalId, sourceId: source!.id, canonicalUrl: "https://ricette.example.it/b", extracted: {}, recipe: draftRecipe, sourceContentHash: "b", status: "committed" })
      .returning({ id: s.recipeDrafts.id });

    const first = await cleanStepPhotoMarkers(ctx.db);
    // Only that version: the 18 sample recipes, full of real numbers («3 uova», «180 gradi»), stay as they are.
    expect(first.versions).toBe(1);
    expect(first.drafts).toBe(1);

    const shown = ((await guest.req("GET", `/recipes/${id}`)).json as RecipeDetail).steps!.map((st) => st.text);
    expect(shown).toEqual(CLEAN);
    const draft = await ctx.db.select({ recipe: s.recipeDrafts.recipe }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, ready!.id));
    expect((draft[0]!.recipe as typeof draftRecipe).steps.map((st) => st.text)).toEqual(CLEAN);
    expect((draft[0]!.recipe as typeof draftRecipe).title).toBe("Risotto di prova");
    // A saved draft is history: left as it was.
    const old = await ctx.db.select({ recipe: s.recipeDrafts.recipe }).from(s.recipeDrafts).where(eq(s.recipeDrafts.id, committed!.id));
    expect((old[0]!.recipe as typeof draftRecipe).steps.map((st) => st.text)).toEqual(WITH_MARKERS);

    expect(await cleanStepPhotoMarkers(ctx.db)).toEqual({ versions: 0, drafts: 0 });
  });
});
