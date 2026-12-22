import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, HouseSummary, Meal, MealComment, MealCommentList, RecipeDetail, RecipeList } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 4 of docs/algoritmi/calendario.md §14: comments on the meals of a house calendar (§7).
 * Writing, editing, deleting with «Annulla», taking away by who manages, the lines of the system
 * on a move or a new recipe, the «nuovi» counters, the limits (50 per meal, 20 every 10 minutes,
 * 7 days after the meal), export, deletion with the account, the nightly cleanup and no text in
 * the logs. The access matrix of these routes is in houses-access.test.ts (A.6).
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

const today = () => zonedDate(new Date());
const day = (n: number) => addDays(today(), n);

/** Casa Milano: Bianca (admin) and Giulia, and the house calendar. */
async function house(context = ctx) {
  const bianca = await context.account();
  const giulia = await context.account();
  const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
  const joined = (await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).json as HouseDetail;
  const calendars = (await bianca.req("GET", "/calendars")).json.items as CalendarSummary[];
  const cal = calendars.find((c) => c.owner.kind === "house")!;
  const mine = calendars.find((c) => c.owner.kind === "me")!;
  return { bianca, giulia, house: h, token, giuliaMemberId: joined.me.memberId, cal, biancaCal: mine };
}

async function meal(c: Client, calendarId: string, date = day(3), slot = "dinner", text = "Amatriciana"): Promise<Meal> {
  const res = await c.req("POST", `/calendars/${calendarId}/meals`, { kind: "free", date, slot, text });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Meal;
}

async function write(c: Client, mealId: string, body: string, headers: Record<string, string> = {}) {
  return c.req("POST", `/meals/${mealId}/comments`, { body }, headers);
}

async function comments(c: Client, mealId: string): Promise<MealCommentList> {
  const res = await c.req("GET", `/meals/${mealId}/comments`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as MealCommentList;
}

async function week(c: Client, calendarId: string): Promise<CalendarDays> {
  const res = await c.req("GET", `/calendars/${calendarId}/days?from=${day(-3)}&to=${day(6)}`);
  expect(res.status).toBe(200);
  return res.json as CalendarDays;
}
const mealIn = (d: CalendarDays, id: string) => d.days.flatMap((x) => x.meals).find((m) => m.id === id)!;

describe("writing and reading (§7.1, §7.2)", () => {
  it("both members read and write, oldest first, signed with the name in the house", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const first = await write(w.giulia, m.id, "Compro io il guanciale in macelleria, non mettetelo nella lista");
    expect(first.status).toBe(201);
    expect(first.json as MealComment).toMatchObject({ kind: "text", author: { name: "Giulia", inHouse: true }, edited: false, unread: false, canEdit: true, canDelete: true, canRemove: false });
    expect((await write(w.bianca, m.id, "Perfetto")).status).toBe(201);
    const list = await comments(w.bianca, m.id);
    expect(list.items.map((c) => [c.author?.name, c.body])).toEqual([
      ["Giulia", "Compro io il guanciale in macelleria, non mettetelo nella lista"],
      ["Bianca", "Perfetto"],
    ]);
    expect(list).toMatchObject({ count: 2, open: true, full: false });
    // Bianca manages the house: she may take away Giulia's, not edit it.
    expect(list.items[0]).toMatchObject({ canEdit: false, canDelete: false, canRemove: true });
  });

  it("keeps plain text: new lines stay, empty lines in a row become one, addresses are not links", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const res = await write(w.bianca, m.id, "  Prima riga\r\n\r\n\r\n\r\nseconda   \nhttps://esempio.it/guanciale  ");
    expect((res.json as MealComment).body).toBe("Prima riga\n\nseconda\nhttps://esempio.it/guanciale");
    expect((await write(w.bianca, m.id, " \n\n ")).status).toBe(422);
    expect((await write(w.bianca, m.id, "x".repeat(501))).status).toBe(422);
    expect((await write(w.bianca, m.id, "x".repeat(500))).status).toBe(201);
  });

  it("personal comments are private notes signed Tu", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.biancaCal.id);
    expect(m.comments).toEqual({ count: 0, unread: 0, unreadWritten: 0, open: true, last: null });
    const created = await write(w.bianca, m.id, "La prossima volta meno pepe");
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ author: { name: "Tu", me: true, inHouse: null }, unread: false, canEdit: true, canDelete: true, canRemove: false });
    expect((await w.giulia.req("GET", `/meals/${m.id}/comments`)).status).toBe(404);
    expect((await w.bianca.req("PUT", `/meals/${m.id}/comments/read`, { lastCommentId: created.json.id })).status).toBe(200);
    expect((await w.bianca.req("PATCH", `/meal-comments/${created.json.id}`, { expectedVersion: 0, body: "Meno sale" })).status).toBe(200);
    expect((await w.bianca.req("DELETE", `/meal-comments/${created.json.id}`)).status).toBe(204);
    expect((await comments(w.bianca, m.id)).count).toBe(0);
    expect((await w.bianca.req("POST", `/meal-comments/${created.json.id}/restore`)).status).toBe(200);
    const moved = await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(4) });
    expect(moved.status).toBe(200);
    expect((await comments(w.bianca, m.id)).items.at(-1)).toMatchObject({ kind: "moved", author: { name: "Tu", me: true, inHouse: null }, unread: false, moved: { tableReset: false } });
    const exported = await w.bianca.req("GET", "/me/export");
    expect(exported.json.mealComments).toEqual([expect.objectContaining({ body: "Meno sale", date: day(4), slot: "dinner", mealTitle: "Amatriciana" })]);
    expect((await w.bianca.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const remaining = await ctx.db.execute(sql`select id from meal_comments where meal_id = ${m.id}`);
    expect(remaining).toHaveLength(0);
  });

  it("personal lines of the system: a swap and a new recipe are signed Tu, a copy takes no notes", async () => {
    const w = await house();
    const recipes = (await w.bianca.req("GET", "/recipes?limit=2")).json as RecipeList;
    const [first, second] = recipes.items;
    const m = (await w.bianca.req("POST", `/calendars/${w.biancaCal.id}/meals`, { kind: "recipe", date: day(3), slot: "dinner", recipeId: first!.id, servings: 2 })).json as Meal;
    await write(w.bianca, m.id, "La prossima volta meno pepe");
    const changed = await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, recipeId: second!.id });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    expect((await comments(w.bianca, m.id)).items.at(-1)).toMatchObject({ kind: "recipe_changed", author: { name: "Tu", me: true, inHouse: null }, previousTitle: first!.title, unread: false });
    const copy = (await w.bianca.req("POST", `/meals/${m.id}/copy`, { date: day(5), slot: "lunch" })).json as Meal;
    expect(copy.comments).toMatchObject({ count: 0 });
    const other = await meal(w.bianca, w.biancaCal.id, day(2));
    const now = mealIn(await week(w.bianca, w.biancaCal.id), m.id);
    expect((await w.bianca.req("POST", "/meals/swap", { first: { id: m.id, expectedVersion: now.version }, second: { id: other.id, expectedVersion: other.version } })).status).toBe(200);
    expect((await comments(w.bianca, m.id)).items.at(-1)).toMatchObject({ kind: "moved", author: { name: "Tu", me: true, inHouse: null }, moved: { from: { date: day(3) }, to: { date: day(2) } } });
  });

  it("personal limits: 500 characters, 20 per principal, idempotency, 50 per meal, seven days", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.biancaCal.id);
    expect((await write(w.bianca, m.id, "x".repeat(501))).status).toBe(422);
    const key = { "idempotency-key": "personal-retry-key" };
    const first = await write(w.bianca, m.id, "x".repeat(500), key);
    expect(first.status).toBe(201);
    expect((await write(w.bianca, m.id, "x".repeat(500), key)).json.id).toBe(first.json.id);
    for (let i = 0; i < 19; i++) expect((await write(w.bianca, m.id, `nota ${i}`)).status).toBe(201);
    const other = await meal(w.bianca, w.biancaCal.id, day(4));
    expect((await write(w.bianca, other.id, "oltre il limite")).status).toBe(429);
    const x = await house();
    const full = await meal(x.bianca, x.biancaCal.id);
    await ctx.db.execute(sql`insert into meal_comments (meal_id, kind, author_principal_id, body)
      select ${full.id}, 'text', (select owner_principal_id from calendars where id = ${x.biancaCal.id}), 'nota' from generate_series(1,50)`);
    expect((await write(x.bianca, full.id, "troppi")).json.error.code).toBe("COMMENTS_FULL");
    const old = await meal(x.bianca, x.biancaCal.id, day(-7));
    const c = await write(x.bianca, old.id, "sette giorni");
    expect(c.status).toBe(201);
    await ctx.db.execute(sql`update meals set date = ${day(-8)} where id = ${old.id}`);
    expect((await write(x.bianca, old.id, "otto giorni")).status).toBe(422);
    expect((await x.bianca.req("PATCH", `/meal-comments/${c.json.id}`, { expectedVersion: 0, body: "modifica" })).status).toBe(422);
    expect((await x.bianca.req("DELETE", `/meal-comments/${c.json.id}`)).status).toBe(204);
    await ctx.db.execute(sql`update meal_comments set deleted_at = now() - interval '25 hours' where id = ${c.json.id}`);
    await runRetention(ctx.db, ctx.config, new Date());
    expect(await ctx.db.execute(sql`select id from meal_comments where id = ${c.json.id}`)).toHaveLength(0);
  });

  it("an Idempotency-Key makes the same tap one comment", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const a = await write(w.bianca, m.id, "Porto il vino", { "idempotency-key": "commento-0001-abcd" });
    const b = await write(w.bianca, m.id, "Porto il vino", { "idempotency-key": "commento-0001-abcd" });
    expect(b.json.id).toBe(a.json.id);
    expect((await comments(w.giulia, m.id)).count).toBe(1);
  });

  it("concurrent retries with one key create exactly one comment", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const responses = await Promise.all(Array.from({ length: 5 }, () => write(w.giulia, m.id, "Porto il vino", { "idempotency-key": "concurrent-comment" })));
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(responses.map((r) => r.json.id)).size).toBe(1);
    expect((await comments(w.giulia, m.id)).count).toBe(1);
    expect((await write(w.giulia, m.id, "Porto il pane", { "idempotency-key": "concurrent-comment" })).status).toBe(422);
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await write(w.giulia, m.id, "Porto il vino", { "idempotency-key": "concurrent-comment" })).status).toBe(404);
  });

  it("goes with the meal: a deleted meal's comments are 404, «Annulla» brings them back", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Io non ci sono");
    expect((await w.bianca.req("DELETE", `/meals/${m.id}?expectedVersion=${m.version}`)).status).toBe(204);
    expect((await w.giulia.req("GET", `/meals/${m.id}/comments`)).status).toBe(404);
    expect((await w.bianca.req("POST", `/meals/${m.id}/restore`)).status).toBe(200);
    expect((await comments(w.giulia, m.id)).items.map((c) => c.body)).toEqual(["Io non ci sono"]);
  });

  it("is closed after a former member leaves: 404 for them, «(non è più in casa)» for the others", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const c = (await write(w.giulia, m.id, "Torno tardi")).json as MealComment;
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await w.giulia.req("GET", `/meals/${m.id}/comments`)).status).toBe(404);
    expect((await w.giulia.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: "Torno presto" })).status).toBe(404);
    expect((await w.giulia.req("DELETE", `/meal-comments/${c.id}`)).status).toBe(404);
    const list = await comments(w.bianca, m.id);
    expect(list.items[0]).toMatchObject({ body: "Torno tardi", author: { name: "Giulia", inHouse: false } });
  });
});

describe("editing, deleting, taking away (§7.3)", () => {
  it("only who wrote it edits it, with «modificato»; a stale version is 409", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const c = (await write(w.giulia, m.id, "Compro io il pesce")).json as MealComment;
    expect((await w.bianca.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: "Compro io la carne" })).status).toBe(403);
    const edited = await w.giulia.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: "Compro io il pesce e il pane" });
    expect(edited.status).toBe(200);
    expect(edited.json as MealComment).toMatchObject({ body: "Compro io il pesce e il pane", edited: true, version: 1 });
    expect((await w.giulia.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: "altro" })).status).toBe(409);
  });

  it("deleting one's own hides it at once from the others, and «Annulla» brings it back", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const c = (await write(w.giulia, m.id, "Forse non ci sono")).json as MealComment;
    expect((await w.giulia.req("DELETE", `/meal-comments/${c.id}`)).status).toBe(204);
    expect((await comments(w.bianca, m.id)).items).toEqual([]);
    expect(mealIn(await week(w.bianca, w.cal.id), m.id).comments).toMatchObject({ count: 0, unread: 0 });
    // Someone else can't see it, so can't bring it back either.
    expect((await w.bianca.req("POST", `/meal-comments/${c.id}/restore`)).status).toBe(404);
    const back = await w.giulia.req("POST", `/meal-comments/${c.id}/restore`);
    expect(back.status).toBe(200);
    expect((await comments(w.bianca, m.id)).items.map((x) => x.body)).toEqual(["Forse non ci sono"]);
  });

  it("who manages takes away someone else's, leaving «Commento tolto da Bianca»; a member gets 403", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const mine = (await write(w.bianca, m.id, "Chi porta il vino?")).json as MealComment;
    const hers = (await write(w.giulia, m.id, "Un link strano")).json as MealComment;
    expect((await w.giulia.req("DELETE", `/meal-comments/${mine.id}`)).status).toBe(403);
    expect((await w.bianca.req("DELETE", `/meal-comments/${hers.id}`)).status).toBe(204);
    const seen = (await comments(w.giulia, m.id)).items.find((c) => c.id === hers.id)!;
    expect(seen).toMatchObject({ body: null, removed: { by: { name: "Bianca", inHouse: true } }, canEdit: false, canDelete: false });
    expect((await w.giulia.req("PATCH", `/meal-comments/${hers.id}`, { expectedVersion: seen.version, body: "di nuovo" })).status).toBe(403);
    expect((await comments(w.giulia, m.id)).count).toBe(1);
  });

  it("the implicit manager takes away too (condivisione.md §3.1)", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const c = (await write(w.bianca, m.id, "Ciao")).json as MealComment;
    // Bianca deletes her account: Giulia, the earliest member left, manages the house now. Bianca's comments go with her.
    expect((await w.bianca.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect((await w.giulia.req("GET", `/meals/${m.id}/comments`)).json.items).toEqual([]);
    // Bianca's links went with her: Giulia, who manages now, makes one.
    const { token } = (await w.giulia.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    const carol = await ctx.account();
    expect((await carol.req("POST", "/houses/join", { token, displayName: "Carla" })).status).toBe(200);
    const hers = (await write(carol, m.id, "Eccomi")).json as MealComment;
    expect((await w.giulia.req("DELETE", `/meal-comments/${hers.id}`)).status).toBe(204);
    expect((await comments(carol, m.id)).items.find((x) => x.id === c.id)).toBeUndefined();
  });

  it("the lines of the system can't be taken away", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Torno tardi");
    await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(4) });
    const line = (await comments(w.bianca, m.id)).items.find((c) => c.kind === "moved")!;
    expect((await w.bianca.req("DELETE", `/meal-comments/${line.id}`)).status).toBe(403);
  });
});

describe("when the meal changes (§7.4)", () => {
  it("a move of a meal with comments adds a line; a meal without comments gets none", async () => {
    const w = await house();
    const quiet = await meal(w.bianca, w.cal.id, day(2));
    await w.giulia.req("PATCH", `/meals/${quiet.id}`, { expectedVersion: quiet.version, date: day(5) });
    expect((await comments(w.bianca, quiet.id)).items).toEqual([]);

    const m = await meal(w.bianca, w.cal.id, day(3));
    await write(w.bianca, m.id, "Io quel giorno torno tardi");
    expect((await w.giulia.req("PUT", `/meals/${m.id}/table/me`, { present: false })).status).toBe(200);
    const moved = await w.giulia.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(4), slot: "lunch" });
    expect(moved.status).toBe(200);
    expect((moved.json as Meal).table?.absent).toEqual([]);
    const line = (await comments(w.bianca, m.id)).items.at(-1)!;
    expect(line).toMatchObject({
      kind: "moved",
      author: { name: "Giulia", inHouse: true },
      body: null,
      moved: { from: { date: day(3), slot: "dinner" }, to: { date: day(4), slot: "lunch" }, tableReset: true },
      unread: true,
    });
    // Only the order inside the place: no line.
    const now = (await w.bianca.req("GET", `/calendars/${w.cal.id}/days?from=${day(4)}&to=${day(4)}`)).json as CalendarDays;
    await meal(w.bianca, w.cal.id, day(4), "lunch", "Insalata");
    const current = mealIn(now, m.id);
    await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: current.version, position: 1 });
    expect((await comments(w.bianca, m.id)).items.filter((c) => c.kind === "moved")).toHaveLength(1);
  });

  it("a swap writes a line on each meal with comments", async () => {
    const w = await house();
    const a = await meal(w.bianca, w.cal.id, day(2), "dinner", "Gricia");
    const b = await meal(w.bianca, w.cal.id, day(3), "dinner", "Carbonara");
    await write(w.giulia, a.id, "Compro io il guanciale");
    expect((await w.bianca.req("POST", "/meals/swap", { first: { id: a.id, expectedVersion: a.version }, second: { id: b.id, expectedVersion: b.version } })).status).toBe(200);
    expect((await comments(w.giulia, a.id)).items.at(-1)).toMatchObject({ kind: "moved", moved: { from: { date: day(2) }, to: { date: day(3) } } });
    expect((await comments(w.giulia, b.id)).items).toEqual([]);
  });

  it("a new recipe says what it was", async () => {
    const w = await house();
    const recipes = (await w.bianca.req("GET", "/recipes?limit=2")).json as RecipeList;
    const [first, second] = recipes.items;
    const m = (await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(3), slot: "dinner", recipeId: first!.id, servings: 2 })).json as Meal;
    await write(w.giulia, m.id, "Buona idea");
    expect((await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, recipeId: second!.id })).status).toBe(200);
    expect((await comments(w.giulia, m.id)).items.at(-1)).toMatchObject({ kind: "recipe_changed", author: { name: "Bianca" }, previousTitle: first!.title });
    // People and note are not «the recipe»: no line.
    const now = (await w.bianca.req("GET", `/meals/${m.id}/comments`)).json as MealCommentList;
    const current = mealIn(await week(w.bianca, w.cal.id), m.id);
    await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: current.version, servings: 3, note: "con il pane" });
    expect((await comments(w.giulia, m.id)).items).toHaveLength(now.items.length);
  });

  it("a recipe change never reveals a private title edited after unsharing", async () => {
    const w = await house();
    const created = await w.bianca.req("POST", "/recipes", {
      title: "Titolo condiviso", description: null,
      yield: { raw: "2 persone", kind: "servings", value: "2" },
      times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 15, totalIsDerived: false },
      difficulty: "easy", categories: [], occasions: [], attributes: [],
      ingredients: parseIngredientsText("200 g di spaghetti"), steps: parseStepsText("Cuocere la pasta."),
    });
    expect(created.status).toBe(201);
    const recipe = created.json as RecipeDetail;
    expect((await w.bianca.req("PUT", `/houses/${w.house.id}/recipe-shares/${recipe.id}`)).status).toBe(200);
    const m = (await w.giulia.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(3), slot: "dinner", recipeId: recipe.id, servings: 2 })).json as Meal;
    await write(w.giulia, m.id, "Buona idea");
    expect((await w.bianca.req("DELETE", `/houses/${w.house.id}/recipe-shares/${recipe.id}`)).status).toBe(204);
    await ctx.db.execute(sql`update recipe_versions set title = 'Titolo privato successivo' where id = ${recipe.shownVersion.id}`);
    const replacement = ((await w.giulia.req("GET", "/recipes?limit=1")).json as RecipeList).items[0]!;
    expect((await w.giulia.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, recipeId: replacement.id })).status).toBe(200);
    const list = await comments(w.giulia, m.id);
    expect(list.items.at(-1)).toMatchObject({ kind: "recipe_changed", previousTitle: "Titolo condiviso" });
    expect(JSON.stringify(list)).not.toContain("Titolo privato successivo");
  });

  it("a copy takes no comments with it", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Che bello");
    const copy = (await w.bianca.req("POST", `/meals/${m.id}/copy`, { date: day(5), slot: "lunch" })).json as Meal;
    expect(copy.comments).toMatchObject({ count: 0 });
    expect((await comments(w.giulia, copy.id)).items).toEqual([]);
  });
});

describe("the last comment under a closed thread (calendario-giornaliero.md §6.1)", () => {
  const last = async (c: Client, calendarId: string, id: string) => mealIn(await week(c, calendarId), id).comments!.last;

  it("is the newest one still readable, never one deleted or taken away, nor a line of the system", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    expect(await last(w.bianca, w.cal.id, m.id)).toBeNull();
    await write(w.bianca, m.id, "Apro io il vino");
    const second = (await write(w.giulia, m.id, "Compro io il pesce")).json as MealComment;
    const third = (await write(w.giulia, m.id, "Anzi, carne")).json as MealComment;
    expect(await last(w.bianca, w.cal.id, m.id)).toEqual({ author: { name: "Giulia", me: false, inHouse: true }, body: "Anzi, carne" });
    expect(await last(w.giulia, w.cal.id, m.id)).toEqual({ author: { name: "Giulia", me: true, inHouse: true }, body: "Anzi, carne" });
    // Giulia deletes one, Bianca (who manages the house) takes the other away: neither text is sent.
    expect((await w.giulia.req("DELETE", `/meal-comments/${third.id}`)).status).toBe(204);
    expect(await last(w.bianca, w.cal.id, m.id)).toMatchObject({ body: "Compro io il pesce" });
    expect((await w.bianca.req("DELETE", `/meal-comments/${second.id}`)).status).toBe(204);
    expect(await last(w.giulia, w.cal.id, m.id)).toEqual({ author: { name: "Bianca", me: false, inHouse: true }, body: "Apro io il vino" });
    const now = mealIn(await week(w.bianca, w.cal.id), m.id);
    const moved = (await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: now.version, date: day(4) })).json as Meal;
    expect(moved.comments!.last).toMatchObject({ body: "Apro io il vino" });
  });

  it("is never kept in the answers for repeated requests: gone with its author, it is gone there too", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const words = `Compro io il pesce spada ${m.id}`;
    const theirs = (await write(w.giulia, m.id, words)).json as MealComment;
    const key = (k: string) => ({ "idempotency-key": `ultimo-commento-${k}-${m.id}` });
    const guest = () => w.bianca.req("POST", `/meals/${m.id}/guests`, { name: "Luca", allergens: [], avoidedIngredientIds: [] }, key("ospite"));
    const first = await guest();
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const version = mealIn(await week(w.bianca, w.cal.id), m.id).version;
    const alternative = await w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: version, option: { kind: "free", text: "Pizza fuori" } }, key("alternativa"));
    expect(alternative.status, JSON.stringify(alternative.json)).toBe(201);
    const option = await w.bianca.req("POST", `/meals/${m.id}/options`, { option: { kind: "free", text: "Frittata" } }, key("opzione"));
    expect(option.status, JSON.stringify(option.json)).toBe(201);
    expect((await w.bianca.req("DELETE", `/meals/${m.id}/options/${option.json.optionId}`)).status).toBe(204);
    const back = await w.bianca.req("POST", `/meals/${m.id}/options/${option.json.optionId}/restore`, undefined, key("ritorno"));
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    // The week still has it; the four kept answers don't, though they keep the count.
    expect(await last(w.bianca, w.cal.id, m.id)).toMatchObject({ body: words.slice(0, 80) });
    const kept = await ctx.db.execute(sql`select operation, response::text as response from idempotency_records where key like ${`ultimo-commento-%-${m.id}`}`);
    expect(kept).toHaveLength(4);
    for (const k of kept as unknown as Array<{ response: string }>) {
      expect(k.response).not.toContain("pesce spada");
      expect(k.response).toMatch(/"comments": ?\{/);
    }
    expect((await w.giulia.req("DELETE", `/meal-comments/${theirs.id}`)).status).toBe(204);
    const again = await guest();
    expect(again.json).toEqual(first.json);
    expect(JSON.stringify(again.json)).not.toContain("pesce spada");
  });

  it("is on one line and cut short, without splitting a letter", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Prima riga\n\nseconda   riga");
    expect((await last(w.bianca, w.cal.id, m.id))!.body).toBe("Prima riga seconda riga");
    await write(w.giulia, m.id, "x".repeat(80));
    expect((await last(w.bianca, w.cal.id, m.id))!.body).toBe("x".repeat(80));
    await write(w.giulia, m.id, "🍝".repeat(81));
    expect((await last(w.bianca, w.cal.id, m.id))!.body).toBe(`${"🍝".repeat(80)}…`);
  });

  it("is signed Tu on a personal meal, which nobody else can read", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.biancaCal.id);
    await write(w.bianca, m.id, "Meno pepe");
    expect(await last(w.bianca, w.biancaCal.id, m.id)).toEqual({ author: { name: "Tu", me: true, inHouse: null }, body: "Meno pepe" });
    const range = `from=${day(-3)}&to=${day(6)}`;
    expect((await w.giulia.req("GET", `/calendars/${w.biancaCal.id}/days?${range}`)).status).toBe(404);
    const stranger = await ctx.account();
    expect((await stranger.req("GET", `/calendars/${w.cal.id}/days?${range}`)).status).toBe(404);
  });
});

describe("«nuovi» (§7.6)", () => {
  it("counts the others' comments on the meal, at the top of the calendar and in the page Casa, until opened", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id, day(9));
    await write(w.giulia, m.id, "Compro io il guanciale");
    await write(w.giulia, m.id, "E il pecorino");
    await write(w.bianca, m.id, "Grazie");
    expect(mealIn(await week(w.bianca, w.cal.id), m.id) ?? null).toBeNull();
    const b = (await w.bianca.req("GET", `/calendars/${w.cal.id}/days?from=${day(9)}&to=${day(9)}`)).json as CalendarDays;
    expect(mealIn(b, m.id).comments).toEqual({ count: 3, unread: 2, unreadWritten: 2, open: true, last: { author: { name: "Bianca", me: true, inHouse: true }, body: "Grazie" } });
    // In any week: «Vedi» knows where to go.
    expect((await week(w.bianca, w.cal.id)).unreadComments).toEqual({ total: 2, written: 2, first: { mealId: m.id, date: day(9) } });
    expect(((await w.bianca.req("GET", "/houses")).json.items as HouseSummary[])[0]!.newCalendarComments).toBe(2);
    // Giulia's own don't count for her.
    expect((await week(w.giulia, w.cal.id)).unreadComments).toEqual({ total: 1, written: 1, first: { mealId: m.id, date: day(9) } });

    const list = await comments(w.bianca, m.id);
    expect(list.items.map((c) => c.unread)).toEqual([true, true, false]);
    expect((await w.bianca.req("PUT", `/meals/${m.id}/comments/read`, { lastCommentId: list.items.at(-1)!.id })).status).toBe(200);
    expect((await week(w.bianca, w.cal.id)).unreadComments).toEqual({ total: 0, written: 0, first: null });
    expect(((await w.bianca.req("GET", "/houses")).json.items as HouseSummary[])[0]!.newCalendarComments).toBe(0);
    // An edit doesn't make it new; a new one does.
    const g = list.items[0]!;
    await w.giulia.req("PATCH", `/meal-comments/${g.id}`, { expectedVersion: g.version, body: "Compro io il guanciale, già fatto" });
    expect((await week(w.bianca, w.cal.id)).unreadComments!.total).toBe(0);
    await write(w.giulia, m.id, "Arrivo alle otto");
    expect((await week(w.bianca, w.cal.id)).unreadComments!.total).toBe(1);
  });

  it("tells the lines of the system apart from what people wrote", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    expect((await w.giulia.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: m.version, option: { kind: "free", text: "Sushi" } })).status).toBe(201);
    const before = await week(w.bianca, w.cal.id);
    const lines = mealIn(before, m.id).comments!.unread;
    expect(lines).toBeGreaterThan(0);
    expect(mealIn(before, m.id).comments).toEqual({ count: 0, unread: lines, unreadWritten: 0, open: true, last: null });
    expect(before.unreadComments).toMatchObject({ total: lines, written: 0 });
    await write(w.giulia, m.id, "Che ne dite?");
    const after = await week(w.bianca, w.cal.id);
    expect(mealIn(after, m.id).comments).toMatchObject({ count: 1, unread: lines + 1, unreadWritten: 1 });
    expect(after.unreadComments).toMatchObject({ total: lines + 1, written: 1 });
  });

  it("reads a kind of line written by a later version as a neutral line of the system", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await ctx.db.execute(sql`alter type meal_comment_kind add value if not exists 'future_unknown_event'`);
    await ctx.db.execute(sql`insert into meal_comments (meal_id, kind, actor_member_id, payload) values (${m.id}::uuid, 'future_unknown_event', ${w.giuliaMemberId}::uuid, '{"title":"segreto"}'::jsonb)`);
    const list = await comments(w.bianca, m.id);
    expect(list.items).toMatchObject([{ kind: "system", author: { name: "Giulia" }, body: null, moved: null, previousTitle: null, vote: null, canEdit: false, canDelete: false, canRemove: false }]);
    expect(JSON.stringify(list)).not.toMatch(/future_unknown_event|segreto/);
  });

  it("a mark with the last comment seen leaves newer ones new; without it, all is read", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const first = (await write(w.giulia, m.id, "Uno")).json as MealComment;
    await write(w.giulia, m.id, "Due");
    await w.bianca.req("PUT", `/meals/${m.id}/comments/read`, { lastCommentId: first.id });
    expect(mealIn(await week(w.bianca, w.cal.id), m.id).comments!.unread).toBe(1);
    // A mark never goes back.
    await w.bianca.req("PUT", `/meals/${m.id}/comments/read`);
    await w.bianca.req("PUT", `/meals/${m.id}/comments/read`, { lastCommentId: first.id });
    expect(mealIn(await week(w.bianca, w.cal.id), m.id).comments!.unread).toBe(0);
    // Another meal's comment is not a mark for this one.
    const other = await meal(w.bianca, w.cal.id, day(4));
    const elsewhere = (await write(w.giulia, other.id, "Altro")).json as MealComment;
    expect((await w.bianca.req("PUT", `/meals/${m.id}/comments/read`, { lastCommentId: elsewhere.id })).status).toBe(422);
  });

  it("never counts what was written before joining, nor the meals older than 7 days", async () => {
    const w = await house();
    const old = await meal(w.bianca, w.cal.id, day(-8));
    const recent = await meal(w.bianca, w.cal.id, day(-2));
    await ctx.db.execute(sql`insert into meal_comments (meal_id, kind, author_member_id, body) select ${old.id}, 'text', id, 'Buonissima' from house_members where id = ${w.giuliaMemberId}`);
    await write(w.giulia, recent.id, "Rifacciamola");
    const dave = await ctx.account();
    await dave.req("POST", "/houses/join", { token: w.token, displayName: "Davide" });
    const d = (await dave.req("GET", `/calendars/${w.cal.id}/days?from=${day(-8)}&to=${day(0)}`)).json as CalendarDays;
    expect(mealIn(d, recent.id).comments).toMatchObject({ count: 1, unread: 0 });
    const b = (await w.bianca.req("GET", `/calendars/${w.cal.id}/days?from=${day(-8)}&to=${day(0)}`)).json as CalendarDays;
    expect(mealIn(b, old.id).comments).toMatchObject({ count: 1, unread: 0, open: false });
    expect(mealIn(b, recent.id).comments).toMatchObject({ count: 1, unread: 1 });
  });

  it("reading doesn't touch the meal's version", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Ciao");
    await w.bianca.req("PUT", `/meals/${m.id}/comments/read`);
    expect(mealIn(await week(w.bianca, w.cal.id), m.id).version).toBe(m.version);
    // Writing a comment doesn't either: nobody editing the meal gets a conflict for it.
    expect((await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, note: "con il pane" })).status).toBe(200);
  });

  it("the house meals in «Mie» carry their counters too", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id, day(2));
    await write(w.giulia, m.id, "Porto il dolce");
    const mine = mealIn(await week(w.bianca, w.biancaCal.id), m.id);
    expect(mine).toMatchObject({ readOnly: true, comments: { count: 1, unread: 1 } });
    expect((await week(w.bianca, w.biancaCal.id)).unreadComments).toBeNull();
  });
});

describe("limits (§7.2, §11)", () => {
  it("writes until 7 days after the meal, then only reads (422); edits stop too", async () => {
    const w = await house();
    const seven = await meal(w.bianca, w.cal.id, day(-7));
    const eight = await meal(w.bianca, w.cal.id, day(-8));
    const c = (await write(w.giulia, seven.id, "Buonissima, rifacciamola")).json as MealComment;
    expect(c.canEdit).toBe(true);
    const late = await write(w.giulia, eight.id, "Troppo tardi");
    expect(late.status).toBe(422);
    expect(late.json.error.code).toBe("COMMENTS_CLOSED");
    const list = await comments(w.giulia, eight.id);
    expect(list.open).toBe(false);
    // Moving the clock is not possible here; the comment of 8 days ago is put directly.
    await ctx.db.execute(sql`insert into meal_comments (meal_id, kind, author_member_id, body) values (${eight.id}, 'text', ${w.giuliaMemberId}, 'Vecchio')`);
    const old = (await comments(w.giulia, eight.id)).items[0]!;
    expect(old).toMatchObject({ canEdit: false, canDelete: true });
    expect((await w.giulia.req("PATCH", `/meal-comments/${old.id}`, { expectedVersion: 0, body: "Nuovo" })).json.error.code).toBe("COMMENTS_CLOSED");
    expect((await w.giulia.req("DELETE", `/meal-comments/${old.id}`)).status).toBe(204);
  });

  it("50 comments per meal: the 51st is 409 COMMENTS_FULL; deleted ones don't count, taken-away ones do", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await ctx.db.execute(sql`insert into meal_comments (meal_id, kind, author_member_id, body) select ${m.id}, 'text', ${w.giuliaMemberId}, 'n. ' || g from generate_series(1, 49) g`);
    const last = (await write(w.bianca, m.id, "Il cinquantesimo")).json as MealComment;
    const over = await write(w.bianca, m.id, "Uno di troppo");
    expect(over.status).toBe(409);
    expect(over.json.error.code).toBe("COMMENTS_FULL");
    expect((await comments(w.bianca, m.id)).full).toBe(true);
    // Taking one away doesn't free a place: «Commento tolto» is still there.
    const giulias = (await comments(w.bianca, m.id)).items[0]!;
    await w.bianca.req("DELETE", `/meal-comments/${giulias.id}`);
    expect((await write(w.bianca, m.id, "Uno di troppo")).status).toBe(409);
    // Deleting one's own does; and its «Annulla» then finds the place taken.
    await w.bianca.req("DELETE", `/meal-comments/${last.id}`);
    const again = (await write(w.bianca, m.id, "Ora sì")).json as MealComment;
    expect(again.id).toBeTruthy();
    expect((await w.bianca.req("POST", `/meal-comments/${last.id}/restore`)).status).toBe(409);
  });

  it("20 comments every 10 minutes per person: the 21st is 429 with the time to wait", async () => {
    const w = await house();
    const a = await meal(w.bianca, w.cal.id, day(2));
    for (let i = 1; i <= 20; i++) expect((await write(w.bianca, a.id, `Messaggio ${i}`)).status).toBe(201);
    const over = await write(w.bianca, a.id, "Il ventunesimo");
    expect(over.status).toBe(429);
    expect(over.json.error.code).toBe("RATE_LIMITED");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    // It is per person: Giulia still writes.
    expect((await write(w.giulia, a.id, "Io posso")).status).toBe(201);
  });
});

describe("privacy, export, deletion, cleanup (§7.5, §12, A.7)", () => {
  it.each(["leave", "remove"])("after %s, exporting one's comments omits current meal context", async (exit) => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.giulia, m.id, "Compro io il pane");
    const left = exit === "leave"
      ? await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})
      : await w.bianca.req("DELETE", `/houses/${w.house.id}/members/${w.giuliaMemberId}`);
    expect([200, 204]).toContain(left.status);
    expect((await w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(4), slot: "lunch", text: "Nuovo titolo riservato" })).status).toBe(200);
    const exp = (await w.giulia.req("GET", "/me/export")).json;
    const h = exp.houses.find((x: { houseId: string }) => x.houseId === w.house.id);
    expect(h.mealComments).toEqual([{ date: null, slot: null, mealTitle: null, body: "Compro io il pane", createdAt: expect.any(String), edited: false, removed: false }]);
    expect(JSON.stringify(h.mealComments)).not.toContain("Nuovo titolo riservato");
  });

  it("the export has one's own comments with the day, the place and the meal; never the others'", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id, day(3), "dinner", "Amatriciana");
    await write(w.giulia, m.id, "Compro io il guanciale");
    await write(w.bianca, m.id, "Grazie");
    const exp = (await w.giulia.req("GET", "/me/export")).json;
    const h = exp.houses.find((x: { houseId: string }) => x.houseId === w.house.id);
    expect(h.mealComments).toEqual([{ date: day(3), slot: "dinner", mealTitle: "Amatriciana", body: "Compro io il guanciale", createdAt: expect.any(String), edited: false, removed: false }]);
    expect(JSON.stringify(exp)).not.toContain("Grazie");
  });

  it("deleting the account deletes one's comments and marks; the lines of the system stay, nameless", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    await write(w.bianca, m.id, "Torno tardi");
    await write(w.giulia, m.id, "Va bene");
    await w.giulia.req("PUT", `/meals/${m.id}/comments/read`);
    await w.giulia.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(4) });
    expect((await w.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const list = await comments(w.bianca, m.id);
    expect(list.items.map((c) => [c.kind, c.author, c.body])).toEqual([
      ["text", { name: "Bianca", me: true, inHouse: true }, "Torno tardi"],
      ["moved", { name: null, me: false, inHouse: false }, null],
    ]);
    const [{ n }] = (await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from meal_comment_reads where meal_id = ${m.id}`)) as unknown as [{ n: number }];
    expect(n).toBe(0);
  });

  it("the nightly cleanup deletes the deleted after a day and blanks the taken-away text", async () => {
    const w = await house();
    const m = await meal(w.bianca, w.cal.id);
    const gone = (await write(w.bianca, m.id, "Lo cancello")).json as MealComment;
    const taken = (await write(w.giulia, m.id, "Lo toglie Bianca")).json as MealComment;
    await w.bianca.req("DELETE", `/meal-comments/${gone.id}`);
    await w.bianca.req("DELETE", `/meal-comments/${taken.id}`);
    const soon = await runRetention(ctx.db, ctx.config, new Date(Date.now() + 60 * 60_000));
    expect(soon).toMatchObject({ mealComments: 0, mealCommentBodies: 0 });
    const later = await runRetention(ctx.db, ctx.config, new Date(Date.now() + 25 * 60 * 60_000));
    expect(later.mealComments).toBeGreaterThanOrEqual(1);
    expect(later.mealCommentBodies).toBeGreaterThanOrEqual(1);
    const rows = await ctx.db.execute<{ id: string; body: string | null }>(sql`select id, body from meal_comments where meal_id = ${m.id}`);
    expect([...rows]).toEqual([{ id: taken.id, body: null }]);
    expect((await w.bianca.req("POST", `/meal-comments/${gone.id}/restore`)).status).toBe(404);
  });

  it("never writes the text of a comment in the logs, not even on errors", async () => {
    const loud = await createTestContext({ catalog: true, env: { LOG_LEVEL: "debug" } });
    const lines: string[] = [];
    const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
    const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk));
      return true;
    });
    try {
      const w = await house(loud);
      const m = await meal(w.bianca, w.cal.id);
      const secret = "Luca torna alle 23 segretissimo";
      const c = (await write(w.giulia, m.id, secret)).json as MealComment;
      await w.giulia.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: `${secret} modificato` });
      await w.giulia.req("PATCH", `/meal-comments/${c.id}`, { expectedVersion: 0, body: `${secret} conflitto` });
      await write(w.giulia, m.id, `${secret} ${"x".repeat(500)}`);
      await w.bianca.req("GET", `/meals/${m.id}/comments`);
      await w.bianca.req("DELETE", `/meal-comments/${c.id}`);
      const personal = await meal(w.bianca, w.biancaCal.id);
      const own = (await write(w.bianca, personal.id, secret)).json as MealComment;
      await w.bianca.req("PATCH", `/meal-comments/${own.id}`, { expectedVersion: 0, body: `${secret} privato` });
      await w.bianca.req("GET", `/meals/${personal.id}/comments`);
    } finally {
      out.mockRestore();
      err.mockRestore();
      await loud.dispose();
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain("segretissimo");
  });
});
