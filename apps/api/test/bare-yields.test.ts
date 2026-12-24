import type { CalendarDays, ConsumptionPreview, CookingRecordList, PantryDetail, Quote, Recalculation, RecipeDetail, RoomCreated, RoomView, ShoppingList } from "@boh/contracts";
import { clearGuessedPeople, DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { calendarOf, get, input, needs, put, recipe, shop } from "./week.ts";

/**
 * Until 24/12/2026 a source that wrote only «32» made a recipe for 32 people. Who had already
 * planned, shopped, voted or cooked it keeps everything, and nothing answers with an error.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => new Date("2026-12-14T10:00:00Z") });
});
afterAll(async () => ctx?.dispose());

const NOTHING = { versionIds: [], draftIds: [], selections: 0, candidates: 0 };
const FOUR = { kind: "servings" as const, value: "4" };

/** A recipe as the old import saved it: «32» read as people. */
async function old(c: Client, title: string, raw = "32", visibility: "public" | "private" = "private"): Promise<RecipeDetail> {
  const r = await recipe(c, input(title, 32, "640 g di spaghetti"), visibility);
  await ctx.db.update(s.recipeVersions).set({ yieldRaw: raw, yieldKind: "servings", yieldValue: "32" }).where(eq(s.recipeVersions.id, r.shownVersion.id));
  return (await c.req("GET", `/recipes/${r.id}`)).json as RecipeDetail;
}
const ok = <T>(res: { status: number; json: unknown }, status = 200): T => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json as T;
};
const recalculate = async (c: Client, l: ShoppingList, targetYield: object | null) =>
  ok<Recalculation>(await c.req("POST", `/shopping-lists/${l.id}/recalculate`, { recipes: l.selections.map((r) => ({ recipeVersionId: r.recipeVersionId, targetYield, mealId: r.meal?.id ?? null })), salesContextId: DEMO_IDS.contextBeta }), 201);

describe("numbers taken for people in saved recipes", () => {
  it("only the ones too big for people lose the guess, once; the source's text stays", async () => {
    const c = await ctx.account();
    const meatballs = await old(c, "Polpette");
    const written = await old(c, "Festa", "32 persone");
    const dosi = await old(c, "Biscotti", "Dosi per 32");
    const family = await old(c, "Famiglia", "8");

    const done = await clearGuessedPeople(ctx.db);
    expect([...done.versionIds].sort()).toEqual([meatballs.shownVersion.id, dosi.shownVersion.id].sort());
    const now = async (r: RecipeDetail) => ok<RecipeDetail>(await c.req("GET", `/recipes/${r.id}`));
    expect(await now(meatballs)).toMatchObject({ yield: { raw: "32", kind: "unknown", value: null }, capabilities: { canScale: false } });
    expect((await now(dosi)).yield).toEqual({ raw: "Dosi per 32", kind: "unknown", value: null });
    expect((await now(written)).yield).toEqual(written.yield);
    expect((await now(family)).yield).toEqual(family.yield);
    expect(await clearGuessedPeople(ctx.db)).toEqual(NOTHING);
  });

  it("the owner says what they are and the doses move again; an old page can't guess again", async () => {
    const c = await ctx.account();
    const r = await old(c, "Polpette da correggere");
    await clearGuessedPeople(ctx.db);
    const content = input("Polpette da correggere", 32, "640 g di spaghetti");
    const guessed = ok<RecipeDetail>(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: { ...content, yield: { raw: "32", kind: "servings", value: "32" } } }), 201);
    expect(guessed.yield).toEqual({ raw: "32", kind: "unknown", value: null });
    const fixed = ok<RecipeDetail>(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: guessed.version, recipe: { ...content, yield: { raw: "32 pezzi", kind: "pieces", value: "32" } } }), 201);
    expect(fixed).toMatchObject({ yield: { raw: "32 pezzi", kind: "pieces", value: "32" }, capabilities: { canScale: true } });
  });

  it("a list keeps its rows; recalculating gives the written doses, also before the cleaning and from a page left open", async () => {
    const c = await ctx.operator();
    const r = await old(c, "Polpette in lista");
    const list = ok<ShoppingList>(await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id, targetYield: FOUR }], salesContextId: DEMO_IDS.contextBeta }), 201);
    expect(needs(list)).toEqual({ spaghetti: "80 g" });

    // The version is unknown and the list still asks for four people: as written by an older app.
    await ctx.db.update(s.recipeVersions).set({ yieldKind: "unknown", yieldValue: null }).where(eq(s.recipeVersions.id, r.shownVersion.id));
    const everythingAnswers = async () => {
      expect(needs(await get(c, list.id))).toEqual({ spaghetti: "80 g" });
      ok(await c.req("GET", `/shopping-lists/${list.id}/prices`));
      ok(await c.req("GET", `/shopping-lists/${list.id}/stores`));
    };
    await everythingAnswers();

    expect(await clearGuessedPeople(ctx.db)).toMatchObject({ versionIds: [], selections: 1 });
    await everythingAnswers();
    const [kept] = await ctx.db.select({ input: s.listRecipeSelections.input }).from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, list.id));
    expect(kept!.input).toMatchObject({ recipeVersionId: r.shownVersion.id, targetYield: null, quantityOverrides: [] });

    const preview = await recalculate(c, list, FOUR);
    const next = ok<ShoppingList>(await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: preview.baseListVersion }));
    expect(needs(next)).toEqual({ spaghetti: "640 g" });
    expect(next.selections).toHaveLength(1);
    // The stale people are not written back.
    expect(await clearGuessedPeople(ctx.db)).toEqual(NOTHING);
  });

  it("an estimate or a cooked dinner asked for four answers with the written doses, and says there is no target", async () => {
    const c = await ctx.operator();
    const r = await old(c, "Polpette da stimare");
    const ask = { recipeVersionId: r.shownVersion.id, targetYield: FOUR };
    const before = ok<Quote>(await c.req("POST", "/quotes", { recipes: [ask], salesContextId: DEMO_IDS.contextAlfa }), 201);
    expect(before.recipes[0]!.targetYield).toEqual(FOUR);
    ok(await c.req("POST", "/cooking-records", { operationId: "cook-operation-bare", recipeVersionId: r.shownVersion.id, servings: 4, feedback: "again" }), 201);
    const history = async () => ok<CookingRecordList>(await c.req("GET", "/cooking-records")).items.map(({ recipe: _, ...own }) => own);
    const cooked = await history();
    expect(cooked).toHaveLength(1);
    await clearGuessedPeople(ctx.db);
    expect(await history()).toEqual(cooked);
    const after = ok<Quote>(await c.req("POST", "/quotes", { recipes: [ask], salesContextId: DEMO_IDS.contextAlfa }), 201);
    expect(after.recipes[0]!.targetYield).toBeNull();
    expect(after.requirements[0]).toMatchObject({ required: "640" });
    const pantry = ok<PantryDetail>(await c.req("POST", "/pantries", { name: "Casa" }), 201);
    expect(ok<ConsumptionPreview>(await c.req("POST", "/cooking-records/preview", { recipe: ask, pantryId: pantry.id })).items).toHaveLength(1);

    // A known yield asked in another unit is still refused.
    const known = await recipe(c, input("Pasta per quattro", 4, "320 g di spaghetti"));
    expect((await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: known.shownVersion.id, targetYield: { kind: "pieces", value: "4" } }], salesContextId: DEMO_IDS.contextAlfa })).status).toBe(422);
  });

  it("the calendar keeps the meal and its people, and its shopping takes the written doses", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const r = await old(c, "Polpette di martedì");
    const meal = await put(c, cal.id, "2026-12-15", "dinner", r, 4);
    const list = await shop(c, cal.id, { from: "2026-12-14", to: "2026-12-20" });
    expect(needs(list)).toEqual({ spaghetti: "80 g" });
    await clearGuessedPeople(ctx.db);

    const seen = ok<CalendarDays>(await c.req("GET", `/calendars/${cal.id}/days?from=2026-12-14&to=2026-12-20`));
    expect(seen.days.flatMap((d) => d.meals)).toMatchObject([{ id: meal.id, servings: 4 }]);
    expect((await get(c, list.id)).items).toHaveLength(list.items.length);
    // Nothing changed in the calendar, so nothing is rewritten by itself: who recalculates sees it first.
    expect((await c.req("POST", `/shopping-lists/${list.id}/recalculate-from-calendar`)).status).toBe(409);
    const preview = await recalculate(c, await get(c, list.id), FOUR);
    const next = ok<ShoppingList>(await c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: preview.baseListVersion }));
    expect(needs(next)).toEqual({ spaghetti: "640 g" });
  });

  it("a room in the middle of a vote still chooses, after showing the new total", async () => {
    const a = await ctx.account();
    const b = new Client(ctx.app);
    await b.guest();
    const r = await old(a, "Polpette da votare", "32", "public");
    const made = ok<RoomCreated>(await a.req("POST", "/rooms", { displayName: "Anna", settings: { people: 2, salesContextId: DEMO_IDS.contextBeta } }), 201);
    ok(await b.req("POST", "/rooms/join", { token: made.inviteToken, displayName: "Bruno" }));
    const id = made.room.id;
    const read = async () => ok<RoomView>(await a.req("GET", `/rooms/${id}`));
    const round = ok<RoomView>(await a.req("POST", `/rooms/${id}/rounds`, { expectedVersion: (await read()).version, recipeIds: [r.id] }), 201).round!;
    const candidate = round.candidates[0]!;
    for (const who of [a, b]) ok(await who.req("PUT", `/rounds/${round.id}/votes/${candidate.id}`, { value: "yes", expectedVoteVersion: 0 }));

    expect(await clearGuessedPeople(ctx.db)).toMatchObject({ versionIds: [r.shownVersion.id], candidates: 1 });
    const choose = async (quoteId: string | null) => a.req("POST", `/rooms/${id}/choose`, { roundId: round.id, candidateId: candidate.id, quoteId, expectedVersion: (await read()).version });
    const changed = await choose(candidate.quoteId);
    expect(changed.status, JSON.stringify(changed.json)).toBe(409);
    expect(changed.json.error).toMatchObject({ code: "QUOTE_CHANGED", details: { requiresNewRound: false } });
    ok(await choose(changed.json.error.details.quoteId));
    expect(needs(ok<ShoppingList>(await b.req("GET", `/rooms/${id}/list`)))).toEqual({ spaghetti: "640 g" });
  });

  it("a draft still to check asks which one it is, and a review left open must reload", async () => {
    const owner = (await new Client(ctx.app).guest()).json as { principalId: string };
    const [source] = await ctx.db.select({ id: s.recipeSources.id }).from(s.recipeSources).limit(1);
    const draft = (n: string, raw: string, status: "ready" | "committed") => ({
      ownerPrincipalId: owner.principalId,
      sourceId: source!.id,
      canonicalUrl: `https://ricette.example.it/${n}`,
      extracted: {},
      recipe: { title: n, yield: { raw, kind: "servings", value: raw } },
      notes: [{ field: "title", level: "info", message: "Titolo da guardare." }],
      sourceContentHash: n,
      status,
    });
    const rows = await ctx.db
      .insert(s.recipeDrafts)
      .values([draft("a", "32", "ready"), draft("b", "32", "committed"), draft("c", "6", "ready")])
      .returning();
    const done = await clearGuessedPeople(ctx.db);
    expect(done.draftIds).toEqual([rows[0]!.id]);
    const after = async (i: number) => (await ctx.db.select().from(s.recipeDrafts).where(eq(s.recipeDrafts.id, rows[i]!.id)))[0]!;
    const fixed = await after(0);
    expect(fixed.recipe).toEqual({ title: "a", yield: { raw: "32", kind: "unknown", value: null } });
    expect(fixed.notes).toMatchObject([{ field: "yield", level: "warning", message: expect.stringContaining("La fonte scrive solo «32»: sono persone o pezzi?") }, { field: "title" }]);
    expect(fixed.version).toBe(rows[0]!.version + 1);
    for (const i of [1, 2]) expect(await after(i)).toEqual(rows[i]);
    expect(await clearGuessedPeople(ctx.db)).toEqual(NOTHING);
  });
});
