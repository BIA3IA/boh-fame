import type { RecipeDetail, RecipeList } from "@boh/contracts";
import { cleanStepPhotoMarkers, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Web pages imported before `jsonld-3` and `microdata-2` kept the site's photo numbers in their steps.
 * The production seed takes them out of those versions, of the revisions their owners made
 * of them and of their ready drafts, and of nothing else.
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
const IMPORT_1 = { kind: "import", adapter: "jsonld", adapterVersion: "jsonld-1", sourceKey: "giallozafferano" };

async function versionWithSteps(c: Client, id: string, provenance: object) {
  const versionId = ((await c.req("GET", `/recipes/${id}`)).json as RecipeDetail).shownVersion.id;
  await ctx.db.update(s.recipeVersions).set({ provenance }).where(eq(s.recipeVersions.id, versionId));
  await ctx.db.delete(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, versionId));
  await ctx.db.insert(s.recipeSteps).values(WITH_MARKERS.map((text, position) => ({ recipeVersionId: versionId, position, text })));
  return versionId;
}

const stepsOf = async (c: Client, id: string) => ((await c.req("GET", `/recipes/${id}`)).json as RecipeDetail).steps!.map((st) => st.text);

describe("photo numbers in saved steps", () => {
  it("are taken out of earlier imports and their ready drafts only, once", async () => {
    const reader = await ctx.account();
    const items = ((await reader.req("GET", "/recipes?limit=5")).json as RecipeList).items;
    const [imported, manual, newer, second, microdata] = items.map((r) => r.id);
    const importedVersion = await versionWithSteps(reader, imported!, IMPORT_1);
    await versionWithSteps(reader, manual!, { kind: "manual" });
    await versionWithSteps(reader, newer!, { ...IMPORT_1, adapterVersion: "jsonld-3" });
    const secondVersion = await versionWithSteps(reader, second!, { ...IMPORT_1, adapterVersion: "jsonld-2" });
    const microdataVersion = await versionWithSteps(reader, microdata!, { ...IMPORT_1, adapter: "microdata", adapterVersion: "microdata-1" });

    // The owner corrected the import: a new revision, saved as manual, with the numbers still in.
    const [revised] = await ctx.db
      .select({ version: s.recipeVersions })
      .from(s.recipeVersions)
      .where(eq(s.recipeVersions.id, secondVersion));
    const { id: _id, ...copy } = revised!.version;
    const [revision] = await ctx.db
      .insert(s.recipeVersions)
      .values({ ...copy, revision: copy.revision + 1, provenance: { kind: "manual" } })
      .returning({ id: s.recipeVersions.id });
    await ctx.db.insert(s.recipeSteps).values(WITH_MARKERS.map((text, position) => ({ recipeVersionId: revision!.id, position, text })));

    const owner = (await new Client(ctx.app).guest()).json as { principalId: string };
    const [source] = await ctx.db.select({ id: s.recipeSources.id }).from(s.recipeSources).limit(1);
    const draftRecipe = { title: "Risotto di prova", steps: WITH_MARKERS.map((text) => ({ section: null, text, timerSeconds: null })) };
    const draft = (n: string, status: "ready" | "committed", adapterVersion: string) => ({
      ownerPrincipalId: owner.principalId,
      sourceId: source!.id,
      canonicalUrl: `https://ricette.example.it/${n}`,
      extracted: { provenance: { adapter: "jsonld", adapterVersion } },
      recipe: draftRecipe,
      sourceContentHash: n,
      status,
    });
    const [ready, committed, newerDraft, readySecond] = await ctx.db
      .insert(s.recipeDrafts)
      .values([draft("a", "ready", "jsonld-1"), draft("b", "committed", "jsonld-1"), draft("c", "ready", "jsonld-3"), draft("d", "ready", "jsonld-2")])
      .returning({ id: s.recipeDrafts.id, version: s.recipeDrafts.version });

    const first = await cleanStepPhotoMarkers(ctx.db);
    expect([...first.versionIds].sort()).toEqual([importedVersion, secondVersion, revision!.id, microdataVersion].sort());
    expect([...first.draftIds].sort()).toEqual([ready!.id, readySecond!.id].sort());

    for (const id of [imported!, second!, microdata!]) expect(await stepsOf(reader, id)).toEqual(CLEAN);
    const revisedSteps = await ctx.db.select({ text: s.recipeSteps.text }).from(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, revision!.id)).orderBy(s.recipeSteps.position);
    expect(revisedSteps.map((r) => r.text)).toEqual(CLEAN);
    // Own recipes and newer imports are never read: their numbers are the author's.
    expect(await stepsOf(reader, manual!)).toEqual(WITH_MARKERS);
    expect(await stepsOf(reader, newer!)).toEqual(WITH_MARKERS);

    const rows = new Map(
      (await ctx.db.select({ id: s.recipeDrafts.id, recipe: s.recipeDrafts.recipe, version: s.recipeDrafts.version }).from(s.recipeDrafts)).map((r) => [r.id, r]),
    );
    const texts = (id: string) => (rows.get(id)!.recipe as typeof draftRecipe).steps.map((st) => st.text);
    expect(texts(ready!.id)).toEqual(CLEAN);
    expect((rows.get(ready!.id)!.recipe as typeof draftRecipe).title).toBe("Risotto di prova");
    // A review tab left open gets a version conflict instead of saving the old text.
    expect(rows.get(ready!.id)!.version).toBe(ready!.version + 1);
    expect(texts(committed!.id)).toEqual(WITH_MARKERS);
    expect(texts(newerDraft!.id)).toEqual(WITH_MARKERS);

    expect(await cleanStepPhotoMarkers(ctx.db)).toEqual({ versionIds: [], draftIds: [] });
  });
});
