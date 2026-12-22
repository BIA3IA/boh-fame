import type { CalendarDays, CalendarSummary, Meal, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 1 of docs/algoritmi/calendario.md §14: the personal calendar. Born with the
 * account, private (404 for anyone else's ids), three meals per place even under
 * concurrent writes, versions, idempotent creations, «Annulla» within 10 minutes.
 */

let clock: () => Date = () => new Date();
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => clock() });
});
afterAll(async () => {
  await ctx.dispose();
});

const today = () => zonedDate(clock());
const day = (n: number) => addDays(today(), n);
const ID = "00000000-0000-4000-8000-000000000000";

function ownRecipe(title: string, servings = "4"): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: `${servings} persone`, kind: "servings", value: servings },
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

async function calendarOf(c: Client): Promise<CalendarSummary> {
  const res = await c.req("GET", "/calendars");
  expect(res.status).toBe(200);
  return (res.json.items as CalendarSummary[])[0]!;
}

async function daysOf(c: Client, calendarId: string, from = day(0), to = day(6)): Promise<CalendarDays> {
  const res = await c.req("GET", `/calendars/${calendarId}/days?from=${from}&to=${to}`);
  expect(res.status).toBe(200);
  return res.json as CalendarDays;
}

const mealsOf = (d: CalendarDays) => d.days.flatMap((x) => x.meals);

async function addFree(c: Client, calendarId: string, date: string, slot: string, text: string, key?: string) {
  return c.req("POST", `/calendars/${calendarId}/meals`, { kind: "free", date, slot, text }, key ? { "idempotency-key": key } : {});
}

describe("the personal calendar is born with the account (§3.1)", () => {
  it("exists for a new account, once, and reading it writes nothing", async () => {
    const a = await ctx.account();
    const res = await a.req("GET", "/calendars");
    expect(res.json.items).toHaveLength(1);
    expect(res.json.items[0]).toMatchObject({ owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 });
    const count = async () => Number((await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from calendars`))[0]!.n);
    const before = await count();
    await a.req("GET", "/calendars");
    await daysOf(a, res.json.items[0].id);
    expect(await count()).toBe(before);
  });

  it("is born with a house too, and its members see it (step 2, calendar-house.test.ts)", async () => {
    const a = await ctx.account();
    const house = (await a.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json;
    const rows = await ctx.db.select().from(s.calendars).where(eq(s.calendars.houseId, house.id));
    expect(rows).toHaveLength(1);
    expect((await a.req("GET", "/calendars")).json.items).toHaveLength(2);
    expect((await a.req("GET", `/calendars/${rows[0]!.id}/days?from=${day(0)}&to=${day(1)}`)).status).toBe(200);
    expect((await (await ctx.account()).req("GET", `/calendars/${rows[0]!.id}/days?from=${day(0)}&to=${day(1)}`)).status).toBe(404);
  });

  it("is not there for a guest, who gets ACCOUNT_REQUIRED", async () => {
    const g = new Client(ctx.app);
    await g.guest();
    expect((await g.req("GET", "/calendars")).status).toBe(403);
    expect((await new Client(ctx.app).req("GET", "/calendars")).status).toBe(401);
  });
});

describe("meals (§3.3)", () => {
  it("puts a recipe with its people and a free text, in the order of the day", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const recipeId = await publicRecipeId();
    const r = await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId, servings: 3, note: "  con l'insalata " });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ kind: "recipe", slot: "dinner", position: 0, servings: 3, note: "con l'insalata", recipe: { id: recipeId, available: true }, followTable: false, readOnly: false, version: 0 });
    const f = await addFree(a, cal.id, day(1), "lunch", "pizza fuori");
    expect(f.status).toBe(201);
    expect(f.json).toMatchObject({ kind: "free", title: "pizza fuori", servings: null, recipe: null, note: null });
    const d = await daysOf(a, cal.id);
    expect(d.days).toHaveLength(7);
    expect(d.today).toBe(today());
    expect(d.days[1]!.meals.map((m) => m.slot)).toEqual(["lunch", "dinner"]);
  });

  it("takes the recipe's own people when none are given, and 2 when its yield is not in people", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const own = (await a.req("POST", "/recipes", ownRecipe("Carbonara di prova", "6"))).json;
    const m = await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(2), slot: "dinner", recipeId: own.id });
    expect(m.json.servings).toBe(6);
    const pieces = (await a.req("POST", "/recipes", { ...ownRecipe("Biscotti di prova"), yield: { raw: "20 biscotti", kind: "pieces", value: "20" } })).json;
    const p = await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(2), slot: "dessert", recipeId: pieces.id });
    expect(p.json).toMatchObject({ servings: 2, recipe: { yieldInServings: false } });
  });

  it("follows the recipe's latest title, and keeps the saved one when the recipe is gone", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const own = (await a.req("POST", "/recipes", ownRecipe("Gricia"))).json;
    const meal = (await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(3), slot: "lunch", recipeId: own.id })).json as Meal;
    expect(meal.title).toBe("Gricia");
    const detail = (await a.req("GET", `/recipes/${own.id}`)).json;
    expect((await a.req("POST", `/recipes/${own.id}/versions`, { expectedVersion: detail.version, recipe: ownRecipe("Gricia con pepe") })).status).toBe(201);
    expect(mealsOf(await daysOf(a, cal.id)).find((m) => m.id === meal.id)!.title).toBe("Gricia con pepe");
    expect((await a.req("DELETE", `/recipes/${own.id}`)).status).toBe(204);
    const gone = mealsOf(await daysOf(a, cal.id)).find((m) => m.id === meal.id)!;
    // The title saved when it was put in the calendar: reads never write (§3.1).
    expect(gone).toMatchObject({ title: "Gricia", recipe: { id: null, available: false } });
  });

  it("refuses what is out of the limits with 422, and a full place with 409", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    expect((await addFree(a, cal.id, day(0), "lunch", "x".repeat(81))).status).toBe(422);
    expect((await addFree(a, cal.id, day(0), "lunch", "   ")).status).toBe(422);
    expect((await addFree(a, cal.id, "2026-02-30", "lunch", "pizza")).status).toBe(422);
    expect((await addFree(a, cal.id, day(0), "brunch", "pizza")).status).toBe(422);
    const recipeId = await publicRecipeId();
    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(0), slot: "lunch", recipeId, servings: 51 })).status).toBe(422);
    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "free", date: day(0), slot: "lunch", text: "ok", note: "n".repeat(201) })).status).toBe(422);
    // Leftovers of a meal that is not there: a foreign or missing id is a 404.
    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "leftovers", date: day(0), slot: "lunch", leftoversOfMealId: ID, servings: 2 })).status).toBe(404);
    for (const [n, ok] of [[-14, true], [-15, false], [180, true], [181, false]] as const) {
      const res = await addFree(a, cal.id, day(n), "dinner", "pizza");
      expect([n, res.status, res.json?.error?.code ?? null]).toEqual([n, ok ? 201 : 422, ok ? null : "DATE_OUT_OF_RANGE"]);
    }
    for (const t of ["primo", "secondo", "contorno"]) expect((await addFree(a, cal.id, day(4), "lunch", t)).status).toBe(201);
    const full = await addFree(a, cal.id, day(4), "lunch", "frutta");
    expect([full.status, full.json.error.code]).toEqual([409, "SLOT_FULL"]);
  });

  it("reads 1 to 42 days in order", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    expect((await a.req("GET", `/calendars/${cal.id}/days?from=${day(0)}&to=${day(41)}`)).status).toBe(200);
    expect((await a.req("GET", `/calendars/${cal.id}/days?from=${day(0)}&to=${day(42)}`)).status).toBe(422);
    expect((await a.req("GET", `/calendars/${cal.id}/days?from=${day(1)}&to=${day(0)}`)).status).toBe(422);
    expect((await a.req("GET", `/calendars/${cal.id}/days?from=oggi&to=${day(0)}`)).status).toBe(422);
    expect((await a.req("GET", `/calendars/${cal.id}/days`)).status).toBe(422);
  });

  it("answers 304 to an unchanged calendar, and a new body after a change", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const path = `/calendars/${cal.id}/days?from=${day(0)}&to=${day(6)}`;
    const first = await a.req("GET", path);
    const etag = first.headers.get("etag")!;
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    expect((await a.req("GET", path, undefined, { "if-none-match": etag })).status).toBe(304);
    await addFree(a, cal.id, day(0), "dinner", "pizza");
    const changed = await a.req("GET", path, undefined, { "if-none-match": etag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
  });
});

describe("privacy: only the owner sees a personal calendar (§12)", () => {
  it("answers 404 for someone else's calendar, meals and private recipes, and for malformed ids", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const calA = await calendarOf(a);
    const calB = await calendarOf(b);
    const mealA = (await addFree(a, calA.id, day(1), "dinner", "pizza")).json as Meal;
    const mealB = (await addFree(b, calB.id, day(1), "dinner", "sushi")).json as Meal;
    const privateOfB = (await b.req("POST", "/recipes", ownRecipe("Segreta di B"))).json;

    const tries: Array<[string, string, unknown?]> = [
      ["GET", `/calendars/${calA.id}/days?from=${day(0)}&to=${day(1)}`],
      ["PATCH", `/calendars/${calA.id}`, { expectedVersion: 0, pinnedSlots: [] }],
      ["POST", `/calendars/${calA.id}/meals`, { kind: "free", date: day(1), slot: "lunch", text: "intruso" }],
      ["PATCH", `/meals/${mealA.id}`, { expectedVersion: 0, note: "intruso" }],
      ["POST", `/meals/${mealA.id}/copy`, { date: day(2), slot: "lunch" }],
      ["DELETE", `/meals/${mealA.id}?expectedVersion=0`],
      ["POST", `/meals/${mealA.id}/restore`],
      ["POST", "/meals/swap", { first: { id: mealB.id, expectedVersion: 0 }, second: { id: mealA.id, expectedVersion: 0 } }],
      ["POST", "/meals/swap", { first: { id: mealA.id, expectedVersion: 0 }, second: { id: mealB.id, expectedVersion: 0 } }],
      ["GET", `/calendars/not-a-uuid/days?from=${day(0)}&to=${day(1)}`],
      ["PATCH", "/meals/not-a-uuid", { expectedVersion: 0, note: "x" }],
      ["PATCH", `/meals/${ID}`, { expectedVersion: 0, note: "x" }],
    ];
    for (const [method, path, body] of tries) {
      const res = await b.req(method, path, body);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    const hidden = await a.req("POST", `/calendars/${calA.id}/meals`, { kind: "recipe", date: day(1), slot: "lunch", recipeId: privateOfB.id });
    expect(hidden.status).toBe(404);
    expect((await a.req("PATCH", `/meals/${mealA.id}`, { expectedVersion: 0, recipeId: privateOfB.id })).status).toBe(422); // a free meal has no recipe
    // A's meal is untouched.
    expect(mealsOf(await daysOf(a, calA.id))).toEqual([expect.objectContaining({ id: mealA.id, title: "pizza", version: 0 })]);
  });

  it("goes with the account, and is in its export", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    await addFree(a, cal.id, day(1), "dinner", "pizza fuori");
    const exported = (await a.req("GET", "/me/export")).json;
    expect(exported.calendar.meals).toEqual([expect.objectContaining({ title: "pizza fuori" })]);
    expect((await a.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect(await ctx.db.select().from(s.calendars).where(eq(s.calendars.id, cal.id))).toHaveLength(0);
    expect(await ctx.db.select().from(s.meals).where(eq(s.meals.calendarId, cal.id))).toHaveLength(0);
  });
});

describe("together at the same moment (§10, A.4)", () => {
  it("lets only one of several concurrent additions take the third place", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    await addFree(a, cal.id, day(5), "dinner", "primo");
    await addFree(a, cal.id, day(5), "dinner", "secondo");
    const results = await Promise.all(["a", "b", "c", "d", "e"].map((t) => addFree(a, cal.id, day(5), "dinner", t)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    const dinner = mealsOf(await daysOf(a, cal.id)).filter((m) => m.date === day(5));
    expect(dinner.map((m) => m.position)).toEqual([0, 1, 2]);
  });

  it("makes a repeated creation with the same key a single meal", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const key = crypto.randomUUID();
    const first = await addFree(a, cal.id, day(6), "lunch", "pizza", key);
    const again = await addFree(a, cal.id, day(6), "lunch", "pizza", key);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.json.id).toBe(first.json.id);
    expect(mealsOf(await daysOf(a, cal.id))).toHaveLength(1);
  });

  it("answers 409 with the current meal to a stale version, and changes nothing", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const meal = (await addFree(a, cal.id, day(1), "dinner", "pizza")).json as Meal;
    expect((await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, text: "pizza al taglio" })).json.version).toBe(1);
    const stale = await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, text: "sushi" });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toMatchObject({ code: "VERSION_CONFLICT", currentVersion: 1, details: { meal: { title: "pizza al taglio" } } });
    expect((await a.req("DELETE", `/meals/${meal.id}?expectedVersion=0`)).status).toBe(409);
    expect((await a.req("DELETE", `/meals/${meal.id}`)).status).toBe(422);
  });

  it("reads only digits as the version of a DELETE: an empty one is not version 0", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const meal = (await addFree(a, cal.id, day(1), "dinner", "pizza")).json as Meal;
    for (const v of ["", "%20", "0x0", "1e0", "-0", "0.0"]) expect((await a.req("DELETE", `/meals/${meal.id}?expectedVersion=${v}`)).status, v).toBe(422);
    expect(mealsOf(await daysOf(a, cal.id))).toHaveLength(1);
    expect((await a.req("DELETE", `/meals/${meal.id}?expectedVersion=0`)).status).toBe(204);
  });
});

describe("move, swap, copy (§4.4)", () => {
  it("moves a meal to the end of another place and closes the hole it leaves", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const m1 = (await addFree(a, cal.id, day(1), "lunch", "uno")).json as Meal;
    const m2 = (await addFree(a, cal.id, day(1), "lunch", "due")).json as Meal;
    const m3 = (await addFree(a, cal.id, day(1), "lunch", "tre")).json as Meal;
    const other = (await addFree(a, cal.id, day(2), "dinner", "altro")).json as Meal;
    const moved = await a.req("PATCH", `/meals/${m1.id}`, { expectedVersion: 0, date: day(2), slot: "dinner" });
    expect(moved.json).toMatchObject({ date: day(2), slot: "dinner", position: 1, version: 1 });
    const after = mealsOf(await daysOf(a, cal.id));
    expect(after.filter((m) => m.date === day(1)).map((m) => [m.title, m.position])).toEqual([["due", 0], ["tre", 1]]);
    // The others moved up without a new version: their next save still works.
    expect(after.find((m) => m.id === m2.id)!.version).toBe(0);
    expect(after.find((m) => m.id === other.id)!.position).toBe(0);
    // Reorder inside a place.
    const first = await a.req("PATCH", `/meals/${m3.id}`, { expectedVersion: 0, position: 0 });
    expect(first.json.position).toBe(0);
    expect(mealsOf(await daysOf(a, cal.id)).filter((m) => m.date === day(1)).map((m) => m.title)).toEqual(["tre", "due"]);
    // A full place refuses, and nothing moves.
    await addFree(a, cal.id, day(2), "dinner", "pieno");
    const full = await a.req("PATCH", `/meals/${m2.id}`, { expectedVersion: 0, date: day(2), slot: "dinner" });
    expect([full.status, full.json.error.code]).toEqual([409, "SLOT_FULL"]);
    expect(mealsOf(await daysOf(a, cal.id)).find((m) => m.id === m2.id)!.date).toBe(day(1));
    // Out of the window, before or after the move.
    expect((await a.req("PATCH", `/meals/${m2.id}`, { expectedVersion: 0, date: day(181) })).json.error.code).toBe("DATE_OUT_OF_RANGE");
  });

  it("changes recipe, people, text and note, but only what fits the kind", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const recipeId = await publicRecipeId();
    const own = (await a.req("POST", "/recipes", ownRecipe("Amatriciana"))).json;
    const meal = (await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId, servings: 2 })).json as Meal;
    const changed = await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, recipeId: own.id, servings: 4, note: "compra il guanciale" });
    expect(changed.json).toMatchObject({ title: "Amatriciana", servings: 4, note: "compra il guanciale", recipe: { id: own.id } });
    expect((await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 1, note: "" })).json.note).toBeNull();
    expect((await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 2, text: "pizza" })).status).toBe(422);
    expect((await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 2, followTable: true })).status).toBe(422);
    expect((await a.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 2 })).status).toBe(422);
    const free = (await addFree(a, cal.id, day(1), "lunch", "da mamma")).json as Meal;
    expect((await a.req("PATCH", `/meals/${free.id}`, { expectedVersion: 0, servings: 3 })).status).toBe(422);
  });

  it("swaps two meals in one go, or neither on a stale version", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const p = (await addFree(a, cal.id, day(1), "dinner", "carbonara")).json as Meal;
    const q = (await addFree(a, cal.id, day(3), "lunch", "gricia")).json as Meal;
    const ok = await a.req("POST", "/meals/swap", { first: { id: p.id, expectedVersion: 0 }, second: { id: q.id, expectedVersion: 0 } });
    expect(ok.status).toBe(200);
    expect(ok.json.first).toMatchObject({ date: day(3), slot: "lunch", version: 1 });
    expect(ok.json.second).toMatchObject({ date: day(1), slot: "dinner", version: 1 });
    const stale = await a.req("POST", "/meals/swap", { first: { id: p.id, expectedVersion: 1 }, second: { id: q.id, expectedVersion: 0 } });
    expect(stale.status).toBe(409);
    const now = mealsOf(await daysOf(a, cal.id));
    expect(now.find((m) => m.id === p.id)).toMatchObject({ date: day(3), version: 1 });
    expect((await a.req("POST", "/meals/swap", { first: { id: p.id, expectedVersion: 1 }, second: { id: p.id, expectedVersion: 1 } })).status).toBe(422);
  });

  it("copies a meal into another day, once per key, and not into a full place", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const recipeId = await publicRecipeId();
    const meal = (await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId, servings: 3, note: "doppia dose" })).json as Meal;
    const key = crypto.randomUUID();
    const copy = await a.req("POST", `/meals/${meal.id}/copy`, { date: day(2), slot: "lunch" }, { "idempotency-key": key });
    expect(copy.status).toBe(201);
    expect(copy.json).toMatchObject({ date: day(2), slot: "lunch", servings: 3, note: "doppia dose", recipe: { id: recipeId }, version: 0 });
    expect(copy.json.id).not.toBe(meal.id);
    expect((await a.req("POST", `/meals/${meal.id}/copy`, { date: day(2), slot: "lunch" }, { "idempotency-key": key })).json.id).toBe(copy.json.id);
    for (const t of ["a", "b"]) await addFree(a, cal.id, day(2), "lunch", t);
    expect((await a.req("POST", `/meals/${meal.id}/copy`, { date: day(2), slot: "lunch" })).json.error.code).toBe("SLOT_FULL");
  });
});

describe("delete with «Annulla» (§4.4)", () => {
  it("hides the meal, brings it back at the end of its place, and only for 10 minutes", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const m1 = (await addFree(a, cal.id, day(1), "dinner", "uno")).json as Meal;
    await addFree(a, cal.id, day(1), "dinner", "due");
    expect((await a.req("DELETE", `/meals/${m1.id}?expectedVersion=0`)).status).toBe(204);
    expect(mealsOf(await daysOf(a, cal.id)).map((m) => [m.title, m.position])).toEqual([["due", 0]]);
    expect((await a.req("PATCH", `/meals/${m1.id}`, { expectedVersion: 1, note: "x" })).status).toBe(404);
    const back = await a.req("POST", `/meals/${m1.id}/restore`);
    expect(back.status).toBe(200);
    expect(back.json).toMatchObject({ title: "uno", position: 1, version: 2 });
    // Restoring what is not deleted answers it as it is.
    expect((await a.req("POST", `/meals/${m1.id}/restore`)).json.version).toBe(2);

    expect((await a.req("DELETE", `/meals/${m1.id}?expectedVersion=2`)).status).toBe(204);
    const real = clock;
    clock = () => new Date(real().getTime() + 11 * 60_000);
    try {
      const late = await a.req("POST", `/meals/${m1.id}/restore`);
      expect([late.status, late.json.error.code]).toEqual([410, "GONE"]);
    } finally {
      clock = real;
    }
  });

  it("keeps the meal deleted when its place filled up meanwhile", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const m = (await addFree(a, cal.id, day(2), "lunch", "uno")).json as Meal;
    await addFree(a, cal.id, day(2), "lunch", "due");
    await addFree(a, cal.id, day(2), "lunch", "tre");
    await a.req("DELETE", `/meals/${m.id}?expectedVersion=0`);
    await addFree(a, cal.id, day(2), "lunch", "quattro");
    const res = await a.req("POST", `/meals/${m.id}/restore`);
    expect([res.status, res.json.error.code]).toEqual([409, "SLOT_FULL"]);
    expect(mealsOf(await daysOf(a, cal.id)).map((x) => x.title)).toEqual(["due", "tre", "quattro"]);
  });

  it("is cleaned up after a day, and every meal 13 months after its date (A.7)", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const kept = (await addFree(a, cal.id, day(1), "lunch", "resta")).json as Meal;
    const gone = (await addFree(a, cal.id, day(1), "dinner", "va")).json as Meal;
    await a.req("DELETE", `/meals/${gone.id}?expectedVersion=0`);
    await ctx.db.update(s.meals).set({ deletedAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(s.meals.id, gone.id));
    const [old] = await ctx.db.insert(s.meals).values({ calendarId: cal.id, date: addDays(today(), -400), slot: "lunch", position: 0, kind: "free", title: "vecchio" }).returning();
    const counts = await runRetention(ctx.db, ctx.config, new Date());
    expect(counts.meals).toBeGreaterThanOrEqual(2);
    const left = (await ctx.db.select({ id: s.meals.id }).from(s.meals).where(eq(s.meals.calendarId, cal.id))).map((r) => r.id);
    expect(left).toEqual([kept.id]);
    expect(left).not.toContain(old!.id);
  });
});

describe("settings (§3.2)", () => {
  it("pins optional places, with a version", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const res = await a.req("PATCH", `/calendars/${cal.id}`, { expectedVersion: 0, pinnedSlots: ["breakfast", "breakfast"] });
    expect(res.json).toMatchObject({ settings: { pinnedSlots: ["breakfast"], weekdayMaxMinutes: null }, version: 1 });
    expect((await a.req("PATCH", `/calendars/${cal.id}`, { expectedVersion: 0, pinnedSlots: [] })).status).toBe(409);
    expect((await a.req("PATCH", `/calendars/${cal.id}`, { expectedVersion: 1, pinnedSlots: ["lunch"] })).status).toBe(422);
  });
});


describe("day-view recipe images", () => {
  it("keeps source photos subject to rights and readability, and includes categories", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const recipeId = await publicRecipeId();
    const [recipe] = await ctx.db.select().from(s.recipes).where(eq(s.recipes.id, recipeId));
    const [source] = await ctx.db.select().from(s.recipeSources).where(eq(s.recipeSources.id, recipe!.sourceId));
    const [version] = await ctx.db.select().from(s.recipeVersions).where(eq(s.recipeVersions.id, recipe!.currentVersionId!));
    const path = `/calendars/${cal.id}/days?from=${day(0)}&to=${day(0)}`;
    await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(0), slot: "lunch", recipeId });
    const photo = "https://example.test/permitted-recipe.jpg";
    try {
      await ctx.db.update(s.recipeVersions).set({ imageUrl: photo, imageAlt: "Pasta di prova" }).where(eq(s.recipeVersions.id, version!.id));
      await ctx.db.update(s.recipeSources).set({ permissions: { ...(source!.permissions as object), publishImagesAllowed: true } }).where(eq(s.recipeSources.id, source!.id));
      const permitted = await a.req("GET", path);
      expect(permitted.status).toBe(200);
      expect(mealsOf(permitted.json)[0]!.recipe).toMatchObject({ imageUrl: photo, imageAlt: "Pasta di prova" });
      const etag = permitted.headers.get("etag")!;
      expect((await a.req("GET", path, undefined, { "if-none-match": etag })).status).toBe(304);
      await ctx.db.update(s.recipeSources).set({ permissions: { ...(source!.permissions as object), publishImagesAllowed: false } }).where(eq(s.recipeSources.id, source!.id));
      const forbidden = await a.req("GET", path, undefined, { "if-none-match": etag });
      expect(forbidden.status).toBe(200);
      expect(mealsOf(forbidden.json)[0]!.recipe).toMatchObject({ imageUrl: null, imageAlt: null });
      await ctx.db.update(s.recipes).set({ status: "archived" }).where(eq(s.recipes.id, recipeId));
      expect(mealsOf((await a.req("GET", path)).json)[0]!.recipe).toMatchObject({ available: false, imageUrl: null, imageAlt: null, categories: [] });
    } finally {
      await ctx.db.update(s.recipes).set({ status: recipe!.status }).where(eq(s.recipes.id, recipeId));
      await ctx.db.update(s.recipeSources).set({ permissions: source!.permissions }).where(eq(s.recipeSources.id, source!.id));
      await ctx.db.update(s.recipeVersions).set({ imageUrl: version!.imageUrl, imageAlt: version!.imageAlt }).where(eq(s.recipeVersions.id, version!.id));
    }
  });

  it("shows one's own photo even when the source disallows publishing images", async () => {
    const a = await ctx.account();
    const cal = await calendarOf(a);
    const own = (await a.req("POST", "/recipes", { ...ownRecipe("Pasta fotografata"), categories: ["primi"] })).json;
    await ctx.db.update(s.recipeVersions).set({ imageUrl: "https://example.test/own.jpg", imageAlt: null }).where(eq(s.recipeVersions.recipeId, own.id));
    const [recipe] = await ctx.db.select().from(s.recipes).where(eq(s.recipes.id, own.id));
    const [source] = await ctx.db.select().from(s.recipeSources).where(eq(s.recipeSources.id, recipe!.sourceId));
    try {
      await ctx.db.update(s.recipeSources).set({ permissions: { ...(source!.permissions as object), publishImagesAllowed: false } }).where(eq(s.recipeSources.id, source!.id));
      const added = await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: day(0), slot: "dinner", recipeId: own.id });
      expect(added.status).toBe(201);
      expect(added.json.recipe).toMatchObject({ imageUrl: "https://example.test/own.jpg", imageAlt: null, categories: ["primi"] });
    } finally {
      await ctx.db.update(s.recipeSources).set({ permissions: source!.permissions }).where(eq(s.recipeSources.id, source!.id));
    }
  });
});
