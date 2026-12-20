import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, HouseRecipeShare, Meal, RecipeDetail, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 2 of docs/algoritmi/calendario.md §14: the house calendar. Every active member reads and
 * changes it, a former member gets 404; the personal calendar shows the house meals one is at
 * the table of, read-only; private recipes go in only once shared with the house
 * (condivisione.md §3.4, §8.6); polling with an ETag that is the body's fingerprint.
 * The access matrix of the house routes is in houses-access.test.ts.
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

function recipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "4 persone", kind: "servings", value: "4" },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("320 g di spaghetti\n4 uova"),
    steps: parseStepsText("Cuocete la pasta."),
  };
}

async function publicRecipeId(): Promise<string> {
  const [row] = await ctx.db.execute<{ id: string }>(sql`select id from recipes where visibility in ('public', 'public_curated') and status = 'ready' order by slug limit 1`);
  return row!.id;
}

async function calendars(c: Client): Promise<CalendarSummary[]> {
  const res = await c.req("GET", "/calendars");
  expect(res.status).toBe(200);
  return res.json.items as CalendarSummary[];
}

async function daysOf(c: Client, calendarId: string, from = day(-3), to = day(6)): Promise<CalendarDays> {
  const res = await c.req("GET", `/calendars/${calendarId}/days?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as CalendarDays;
}

const mealsOf = (d: CalendarDays) => d.days.flatMap((x) => x.meals);

/** Casa Milano: Bianca (admin) and Giulia, each with their calendars. */
async function house(name = "Casa Milano") {
  const bianca = await ctx.account();
  const giulia = await ctx.account();
  const h = (await bianca.req("POST", "/houses", { name, displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, {})).json as HouseInviteCreated;
  const joined = (await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).json as HouseDetail;
  const cal = (await calendars(bianca)).find((c) => c.owner.kind === "house")!;
  const mine = async (c: Client) => (await calendars(c)).find((x) => x.owner.kind === "me")!;
  return { bianca, giulia, house: h, giuliaMemberId: joined.me.memberId, cal, biancaCal: await mine(bianca), giuliaCal: await mine(giulia) };
}

async function addFree(c: Client, calendarId: string, date: string, slot: string, text: string) {
  return c.req("POST", `/calendars/${calendarId}/meals`, { kind: "free", date, slot, text });
}

describe("the house calendar is everyone's in the house (§3.1, condivisione.md §6.1)", () => {
  it("lists mine first, then the houses in the order I joined them, with their names", async () => {
    const w = await house();
    const second = (await w.giulia.req("POST", "/houses", { name: "Casa di mamma", displayName: "Giulia" })).json as HouseDetail;
    const list = await calendars(w.giulia);
    expect(list.map((c) => c.owner)).toEqual([
      { kind: "me" },
      { kind: "house", houseId: w.house.id, houseName: "Casa Milano" },
      { kind: "house", houseId: second.id, houseName: "Casa di mamma" },
    ]);
    expect((await calendars(w.bianca)).map((c) => c.owner.kind)).toEqual(["me", "house"]);
  });

  it("lets every member add, change and delete, and says who put each meal", async () => {
    const w = await house();
    const put = await addFree(w.bianca, w.cal.id, day(1), "dinner", "pizza fuori");
    expect(put.status).toBe(201);
    expect(put.json).toMatchObject({ createdBy: { name: "Bianca", inHouse: true }, houseId: w.house.id, houseName: "Casa Milano", readOnly: false });
    const meal = put.json as Meal;
    const changed = await w.giulia.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, text: "pizza da Gino", note: "prenoto io" });
    expect(changed.status).toBe(200);
    // Who put it stays who put it; the change is Giulia's.
    expect(changed.json).toMatchObject({ title: "pizza da Gino", note: "prenoto io", createdBy: { name: "Bianca" }, version: 1 });
    const days = await daysOf(w.giulia, w.cal.id);
    expect(days.calendar.owner).toEqual({ kind: "house", houseId: w.house.id, houseName: "Casa Milano" });
    expect(mealsOf(days).map((m) => m.id)).toEqual([meal.id]);
    // The same meal changed by both: the second gets 409 with the meal as it is now (§10).
    const stale = await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, note: "no" });
    expect(stale.status).toBe(409);
    expect(stale.json.error.details.meal).toMatchObject({ note: "prenoto io", version: 1 });
    expect((await w.bianca.req("DELETE", `/meals/${meal.id}?expectedVersion=1`)).status).toBe(204);
    expect((await w.giulia.req("POST", `/meals/${meal.id}/restore`)).status).toBe(200);
  });

  it("takes who is at the table that day as the people of a recipe without a number", async () => {
    const w = await house();
    const rid = await publicRecipeId();
    const two = await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId: rid });
    expect(two.json.servings).toBe(2);
    // Giulia joined today: yesterday only Bianca, in for five days, was at the table.
    await ctx.db.execute(sql`update house_members set joined_at = now() - interval '5 days' where house_id = ${w.house.id} and display_name = 'Bianca'`);
    const one = await w.giulia.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(-1), slot: "dinner", recipeId: rid });
    expect(one.json.servings).toBe(1);
    // A day before anyone was in the house: the recipe's own people (4), as in the personal calendar.
    const none = await w.giulia.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(-10), slot: "dinner", recipeId: rid });
    expect(none.json.servings).toBeGreaterThan(0);
    // The week says the same per day, so the page starts the people from there.
    const week = await w.giulia.req("GET", `/calendars/${w.cal.id}/days?from=${day(-10)}&to=${day(1)}`);
    const sizes = Object.fromEntries((week.json.days as Array<{ date: string; tableSize: number | null }>).map((d) => [d.date, d.tableSize]));
    expect([sizes[day(-10)], sizes[day(-1)], sizes[day(1)]]).toEqual([0, 1, 2]);
    const mine = (await w.giulia.req("GET", "/calendars")).json.items.find((c: { owner: { kind: string } }) => c.owner.kind === "me");
    const personal = await w.giulia.req("GET", `/calendars/${mine.id}/days?from=${day(0)}&to=${day(0)}`);
    expect(personal.json.days[0].tableSize).toBeNull();
    // «Segui chi è a tavola» arrives with step 3.
    expect((await w.giulia.req("PATCH", `/meals/${two.json.id}`, { expectedVersion: 0, followTable: true })).status).toBe(422);
  });

  it("answers 404 to who left, was removed or never was in, from the next request on", async () => {
    const w = await house();
    const meal = (await addFree(w.bianca, w.cal.id, day(1), "dinner", "pizza fuori")).json as Meal;
    const stranger = await ctx.account();
    expect((await stranger.req("GET", `/calendars/${w.cal.id}/days?from=${day(0)}&to=${day(1)}`)).status).toBe(404);
    expect((await stranger.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, note: "x" })).status).toBe(404);
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await w.giulia.req("GET", `/calendars/${w.cal.id}/days?from=${day(0)}&to=${day(1)}`)).status).toBe(404);
    expect((await w.giulia.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, note: "x" })).status).toBe(404);
    expect((await w.giulia.req("POST", `/meals/${meal.id}/copy`, { date: day(2), slot: "dinner" })).status).toBe(404);
    expect((await calendars(w.giulia)).map((c) => c.owner.kind)).toEqual(["me"]);
    // What she put stays, «non è più in casa».
    const hers = (await addFree(w.bianca, w.cal.id, day(2), "lunch", "avanzi")).json as Meal;
    expect(hers.createdBy).toEqual({ name: "Bianca", inHouse: true });
  });

  it("keeps the meals of who left with their name, and without a name once the account is gone", async () => {
    const w = await house();
    const meal = (await addFree(w.giulia, w.cal.id, day(1), "dinner", "pizza fuori")).json as Meal;
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).find((m) => m.id === meal.id)!.createdBy).toEqual({ name: "Giulia", inHouse: false });
    const marco = await ctx.account();
    const { token } = (await w.bianca.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    await marco.req("POST", "/houses/join", { token, displayName: "Marco" });
    const his = (await addFree(marco, w.cal.id, day(1), "lunch", "da mamma")).json as Meal;
    expect((await marco.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).find((m) => m.id === his.id)!.createdBy).toEqual({ name: null, inHouse: false });
  });
});

describe("house meals in «Mie» (§3.1)", () => {
  it("shows the meals of my houses from the day I joined, read-only, after my own", async () => {
    const w = await house();
    await ctx.db.execute(sql`update house_members set joined_at = now() - interval '10 days' where house_id = ${w.house.id} and display_name = 'Bianca'`);
    const before = (await addFree(w.bianca, w.cal.id, day(-2), "dinner", "prima di Giulia")).json as Meal;
    const after = (await addFree(w.bianca, w.cal.id, day(1), "dinner", "pizza fuori")).json as Meal;
    const own = (await addFree(w.giulia, w.giuliaCal.id, day(1), "dinner", "cena mia")).json as Meal;
    // Positions 0 and 1 here, 0 in the house: the house meal comes after both, never between.
    const own2 = (await addFree(w.giulia, w.giuliaCal.id, day(1), "dinner", "anche il dolce")).json as Meal;
    const all = mealsOf(await daysOf(w.giulia, w.giuliaCal.id));
    expect(all.map((m) => m.id)).toEqual([own.id, own2.id, after.id]);
    expect((await w.giulia.req("DELETE", `/meals/${own2.id}?expectedVersion=0`)).status).toBe(204);
    const mie = mealsOf(await daysOf(w.giulia, w.giuliaCal.id));
    expect(mie.map((m) => m.id)).toEqual([own.id, after.id]);
    expect(mie[1]).toMatchObject({ readOnly: true, houseId: w.house.id, houseName: "Casa Milano", createdBy: { name: "Bianca" } });
    expect(mie[0]).toMatchObject({ readOnly: false, houseId: null, createdBy: null });
    // Bianca, in since ten days, sees the earlier one too; it is not part of Giulia's days.
    expect(mealsOf(await daysOf(w.bianca, w.biancaCal.id)).map((m) => m.id)).toEqual([before.id, after.id]);
    // The house calendar itself is never read-only for its members.
    expect(mealsOf(await daysOf(w.giulia, w.cal.id)).every((m) => !m.readOnly)).toBe(true);
    // Gone once she leaves.
    await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {});
    expect(mealsOf(await daysOf(w.giulia, w.giuliaCal.id)).map((m) => m.id)).toEqual([own.id]);
  });

  it("does not count house meals in the three places of my own calendar", async () => {
    const w = await house();
    for (const text of ["primo", "secondo", "contorno"]) expect((await addFree(w.bianca, w.cal.id, day(1), "dinner", text)).status).toBe(201);
    for (const text of ["uno", "due", "tre"]) expect((await addFree(w.giulia, w.giuliaCal.id, day(1), "dinner", text)).status).toBe(201);
    expect((await addFree(w.giulia, w.giuliaCal.id, day(1), "dinner", "quattro")).json.error.code).toBe("SLOT_FULL");
  });

  it("never shows the house to someone who is not in it, nor my personal meals to the house", async () => {
    const w = await house();
    const mine = (await addFree(w.giulia, w.giuliaCal.id, day(1), "dinner", "cena mia")).json as Meal;
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).map((m) => m.id)).not.toContain(mine.id);
    expect((await w.bianca.req("GET", `/calendars/${w.giuliaCal.id}/days?from=${day(0)}&to=${day(1)}`)).status).toBe(404);
    expect((await w.bianca.req("PATCH", `/meals/${mine.id}`, { expectedVersion: 0, note: "x" })).status).toBe(404);
  });
});

describe("recipes shared with the house (condivisione.md §3.4, §4, §8.6)", () => {
  it("takes a private recipe in the house calendar only once it is shared, and says when the share is gone", async () => {
    const w = await house();
    const panettone = (await w.giulia.req("POST", "/recipes", recipe("Panettone farcito"))).json as RecipeDetail;
    const body = { kind: "recipe", date: day(6), slot: "dessert", recipeId: panettone.id, servings: 2 };
    // Not shared: the house calendar doesn't take it (calendario.md §3.4), the personal one does.
    expect((await w.giulia.req("POST", `/calendars/${w.cal.id}/meals`, body)).status).toBe(404);
    expect((await w.giulia.req("POST", `/calendars/${w.giuliaCal.id}/meals`, body)).status).toBe(201);
    expect((await w.bianca.req("GET", `/recipes/${panettone.id}`)).status).toBe(404);

    const shared = await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${panettone.id}`);
    expect(shared.status).toBe(200);
    expect(shared.json as HouseRecipeShare).toMatchObject({ recipeId: panettone.id, title: "Panettone farcito", sharedBy: { name: "Giulia", inHouse: true }, mine: true });
    // Sharing twice changes nothing.
    expect((await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${panettone.id}`)).status).toBe(200);
    const list = (await w.bianca.req("GET", `/houses/${w.house.id}/recipe-shares`)).json.items as HouseRecipeShare[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ recipeId: panettone.id, mine: false });

    // Now Bianca reads it, with its steps, and puts it in the house calendar.
    const read = await w.bianca.req("GET", `/recipes/${panettone.id}`);
    expect(read.status).toBe(200);
    expect(read.json).toMatchObject({ isOwn: false, capabilities: { canShowInstructions: true, canEdit: false } });
    const meal = await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, body);
    expect(meal.status).toBe(201);
    expect(meal.json.recipe).toMatchObject({ id: panettone.id, available: true, unavailable: null });
    // Every version: a correction reaches the house calendar.
    expect((await w.giulia.req("POST", `/recipes/${panettone.id}/versions`, { expectedVersion: panettone.version, recipe: recipe("Panettone farcito al mascarpone") })).status).toBe(201);
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).find((m) => m.id === meal.json.id)!.title).toBe("Panettone farcito al mascarpone");
    // Bianca can't share Giulia's recipe, nor her own with a house she is not in.
    const elsewhere = (await w.bianca.req("POST", "/houses", { name: "Casa di Bianca", displayName: "Bianca" })).json as HouseDetail;
    expect((await w.bianca.req("PUT", `/houses/${elsewhere.id}/recipe-shares/${panettone.id}`)).status).toBe(404);
    expect((await w.giulia.req("PUT", `/houses/${elsewhere.id}/recipe-shares/${panettone.id}`)).status).toBe(404);
    // Nor take it back: only who shared it or who manages the house; Bianca manages it.
    const marco = await ctx.account();
    const { token } = (await w.bianca.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    await marco.req("POST", "/houses/join", { token, displayName: "Marco" });
    expect((await marco.req("DELETE", `/houses/${w.house.id}/recipe-shares/${panettone.id}`)).status).toBe(403);
    expect((await w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${panettone.id}`)).status).toBe(204);
    expect((await w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${panettone.id}`)).status).toBe(404);

    // Unshared: the meal keeps its title with «non più condivisa», for Giulia too, and Bianca no longer opens it.
    for (const who of [w.bianca, w.giulia]) {
      const m = mealsOf(await daysOf(who, w.cal.id)).find((x) => x.id === meal.json.id)!;
      expect(m).toMatchObject({ title: "Panettone farcito", recipe: { id: panettone.id, available: false, unavailable: "not_shared", slug: null } });
    }
    expect((await w.bianca.req("GET", `/recipes/${panettone.id}`)).status).toBe(404);
    // A deleted recipe is «non più disponibile», not «non più condivisa».
    expect((await w.giulia.req("DELETE", `/recipes/${panettone.id}`)).status).toBe(204);
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).find((x) => x.id === meal.json.id)!.recipe).toMatchObject({ id: null, unavailable: "gone" });
  });

  it("drops the shares of who leaves, in the same step", async () => {
    const w = await house();
    const gricia = (await w.giulia.req("POST", "/recipes", recipe("Gricia di Giulia"))).json as RecipeDetail;
    await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${gricia.id}`);
    const meal = (await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date: day(2), slot: "dinner", recipeId: gricia.id })).json as Meal;
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await w.bianca.req("GET", `/houses/${w.house.id}/recipe-shares`)).json.items).toEqual([]);
    expect(mealsOf(await daysOf(w.bianca, w.cal.id)).find((m) => m.id === meal.id)!.recipe).toMatchObject({ available: false, unavailable: "not_shared" });
  });

  it("keeps shared recipes out of the catalog, the favorites and the personal calendar of the others", async () => {
    const w = await house();
    const r = (await w.giulia.req("POST", "/recipes", recipe("Torta segreta di Giulia"))).json as RecipeDetail;
    await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${r.id}`);
    expect(((await w.bianca.req("GET", "/recipes?q=segreta")).json.items as unknown[]).length).toBe(0);
    expect((await w.bianca.req("PUT", `/favorites/${r.id}`)).status).toBe(404);
    // calendario.md §4.2: in the personal calendar, public and one's own only.
    expect((await w.bianca.req("POST", `/calendars/${w.biancaCal.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId: r.id })).status).toBe(404);
    // Guests and visitors get what they get for any private recipe: 404.
    const guest = new Client(ctx.app);
    await guest.guest();
    expect((await guest.req("GET", `/recipes/${r.id}`)).status).toBe(404);
  });

  it("exports the meals one put in the house and the recipes one shares", async () => {
    const w = await house();
    const r = (await w.giulia.req("POST", "/recipes", recipe("Crostata di Giulia"))).json as RecipeDetail;
    await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${r.id}`);
    await addFree(w.giulia, w.cal.id, day(1), "dinner", "pizza fuori");
    const changed = (await addFree(w.giulia, w.cal.id, day(2), "dinner", "testo mio")).json as Meal;
    await w.bianca.req("PATCH", `/meals/${changed.id}`, { expectedVersion: 0, text: "testo di Bianca" });
    await addFree(w.bianca, w.cal.id, day(3), "dinner", "di Bianca");
    const out = (await w.giulia.req("GET", "/me/export")).json;
    const h = out.houses.find((x: { houseId: string }) => x.houseId === w.house.id);
    expect(h.mealsPut).toHaveLength(2);
    expect(h.mealsPut[0]).toMatchObject({ date: day(1), slot: "dinner", title: "pizza fuori", changedLater: false });
    expect(h.mealsPut[1]).toMatchObject({ title: null, changedLater: true });
    expect(JSON.stringify(out)).not.toContain("di Bianca");
    expect(h.recipesShared).toEqual([expect.objectContaining({ recipeId: r.id, title: "Crostata di Giulia" })]);
  });
});

describe("polling with an ETag (§10)", () => {
  it("answers 304 until something in the answer changes, also for the house meals in «Mie»", async () => {
    const w = await house();
    const url = `/calendars/${w.cal.id}/days?from=${day(0)}&to=${day(6)}`;
    const first = await w.giulia.req("GET", url);
    const etag = first.headers.get("etag")!;
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect((await w.giulia.req("GET", url, undefined, { "if-none-match": etag })).status).toBe(304);
    const mieUrl = `/calendars/${w.giuliaCal.id}/days?from=${day(0)}&to=${day(6)}`;
    const mieTag = (await w.giulia.req("GET", mieUrl)).headers.get("etag")!;
    await addFree(w.bianca, w.cal.id, day(1), "dinner", "pizza fuori");
    expect((await w.giulia.req("GET", url, undefined, { "if-none-match": etag })).status).toBe(200);
    expect((await w.giulia.req("GET", mieUrl, undefined, { "if-none-match": mieTag })).status).toBe(200);
    // Not a counter: a member renamed changes who put the meal, and so the answer.
    const tag2 = (await w.giulia.req("GET", url)).headers.get("etag")!;
    await ctx.db.update(s.houseMembers).set({ displayName: "Bia" }).where(eq(s.houseMembers.houseId, w.house.id));
    expect((await w.giulia.req("GET", url, undefined, { "if-none-match": tag2 })).status).toBe(200);
  });
});
