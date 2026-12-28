import type { CalendarDays, CalendarShoppingPreview, PantrySummary, Recalculation, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, changesOf, get, houseOf, input, needs, put, recipe, refresh, row, shop, versionOf } from "./week.ts";

/**
 * «La spesa della settimana» (docs/algoritmi/calendario.md §8, step 6 of §14; docs/algoritmi/
 * spesa.md §3 and §9.1, S1 and S2). It is always Sunday 20 December 2026 here. Who may call what
 * is in houses-access.test.ts and access.test.ts; the rules without a database in the domain.
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

const MON = "2026-12-21";
const WED = "2026-12-23";
const THU = "2026-12-24";
const FRI = "2026-12-25";
const SAT = "2026-12-26";
const SUN = "2026-12-27";

const CARBONARA = "200 g di spaghetti\n150 g di guanciale\n2 uova\n60 g di pecorino\npepe nero q.b.";
const AMATRICIANA = "200 g di spaghetti\n100 g di guanciale\n40 g di pecorino\n400 g di pomodori pelati";
const FRITTATA = "8 uova\n300 g di cipolle\n60 g di pecorino\nsale fino q.b.";

/** Bianca alone, with the week of spesa.md §3.5 in her calendar. */
async function week() {
  const c = await ctx.account();
  const cal = await calendarOf(c, "me");
  const [carbonara, amatriciana, frittata] = [await recipe(c, input("Carbonara", 2, CARBONARA)), await recipe(c, input("Amatriciana", 2, AMATRICIANA)), await recipe(c, input("Frittata di cipolle", 4, FRITTATA))];
  const mon = await put(c, cal.id, MON, "dinner", carbonara, 2);
  const wed = await put(c, cal.id, WED, "dinner", amatriciana, 4);
  const fri = await put(c, cal.id, FRI, "lunch", frittata, 2);
  const sat = await put(c, cal.id, SAT, "dinner", "pizza fuori");
  return { c, cal, carbonara, amatriciana, frittata, mon, wed, fri, sat };
}

const house = async () => houseOf(await ctx.account(), await ctx.account());

describe("«Fai la spesa» (§8.1)", () => {
  it("S1: makes one list of the week, each meal with its people, and «pizza fuori» out of it", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT });
    const n = needs(list);
    const amount = (name: string) => Object.entries(n).find(([k]) => k.includes(name))?.[1];
    expect(amount("spaghetti")).toBe("600 g");
    expect(amount("guanciale")).toBe("350 g");
    expect(amount("uov")).toBe("6 piece");
    expect(amount("pecorino")).toBe("170 g");
    expect(amount("pelati")).toBe("800 g");
    // The catalogue counts onions: 150 g are one, by its own estimate (alimenti.md §5.2).
    expect(amount("cipoll")).toBe("1 piece");
    expect(amount("pepe")).toBeNull();
    expect(amount("sale")).toBeNull();
    expect(Object.keys(n)).toHaveLength(8);

    // Each row knows every recipe it is for (the page says it in the row).
    const recipesOf = (name: string) => row(list, name).content!.recipes.map((r) => r.title).sort();
    expect(recipesOf("spaghetti")).toEqual(["Amatriciana", "Carbonara"]);
    expect(recipesOf("pecorino")).toEqual(["Amatriciana", "Carbonara", "Frittata di cipolle"]);
    expect(recipesOf("pelati")).toEqual(["Amatriciana"]);

    expect(list.name).toBe("Spesa di domenica");
    expect(list.owner).toEqual({ kind: "me" });
    expect(list.freeEntries).toEqual([{ id: w.sat.id, date: SAT, slot: "dinner", title: "pizza fuori", reason: "free" }]);
    expect(list.selections.map((x) => [x.title, x.meal, x.input.targetYield?.value ?? null])).toEqual([
      ["Carbonara", { id: w.mon.id, date: MON, slot: "dinner", cooked: false }, null],
      ["Amatriciana", { id: w.wed.id, date: WED, slot: "dinner", cooked: false }, "4"],
      ["Frittata di cipolle", { id: w.fri.id, date: FRI, slot: "lunch", cooked: false }, "2"],
    ]);
    expect(list.calendar).toEqual({ id: w.cal.id, days: [MON, "2026-12-22", WED, THU, FRI, SAT], changes: [], reserved: [] });

    // The calendar says where each meal is.
    const days = (await w.c.req("GET", `/calendars/${w.cal.id}/days?from=${MON}&to=${SAT}`)).json as CalendarDays;
    expect(days.days.flatMap((d) => d.meals).map((m) => [m.title, m.inLists])).toEqual([
      ["Carbonara", [{ id: list.id, name: "Spesa di domenica" }]],
      ["Amatriciana", [{ id: list.id, name: "Spesa di domenica" }]],
      ["Frittata di cipolle", [{ id: list.id, name: "Spesa di domenica" }]],
      ["pizza fuori", []],
    ]);
  });

  it("S2: the same recipe in two meals is one row, and one title", async () => {
    const w = await week();
    await put(w.c, w.cal.id, THU, "dinner", w.carbonara, 3);
    await w.c.req("DELETE", `/meals/${w.wed.id}?expectedVersion=0`);
    const list = await shop(w.c, w.cal.id, { from: MON, to: THU });
    expect(row(list, "spaghetti").content!.required).toEqual({ value: "500", unit: "g" });
    expect(list.items.filter((i) => i.name.toLowerCase().includes("spaghetti"))).toHaveLength(1);
    expect(list.selections).toHaveLength(2);
    expect(list.recipeTitles).toEqual(["Carbonara"]);
  });

  it("takes away what the chosen pantry has, and prices the rest in the chosen store", async () => {
    const w = await week();
    const pantry = (await w.c.req("POST", "/pantries", { name: "Casa" })).json as PantrySummary;
    const plain = await shop(w.c, w.cal.id, { from: MON, to: MON });
    const lot = async (name: string, quantity: { value: string; unit: string } | null) => {
      const body = { ingredientId: row(plain, name).content!.ingredientId, quantityState: quantity ? "known" : "present_unknown", ...(quantity ? { quantity } : {}) };
      expect((await w.c.req("POST", `/pantries/${pantry.id}/lots`, body)).status).toBe(201);
    };
    await lot("spaghetti", { value: "500", unit: "g" });
    await lot("guanciale", { value: "1", unit: "kg" });
    await lot("pepe", null);
    await w.c.req("PATCH", `/shopping-lists/${plain.id}`, { expectedVersion: plain.version, status: "archived" });

    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT, pantryId: pantry.id, salesContextId: DEMO_IDS.contextAlfa, name: "Spesa grande" });
    expect(list).toMatchObject({ name: "Spesa grande", context: { pantryId: pantry.id, salesContextId: DEMO_IDS.contextAlfa } });
    // 600 g are needed and 500 are there: one package of 500 g at 1,19 €.
    expect(row(list, "spaghetti").content).toMatchObject({ required: { value: "600", unit: "g" }, missing: { value: "100", unit: "g" }, product: { packages: 1, costCents: 119, purchased: { value: "500", unit: "g" } } });
    expect(list.totals.knownCents).toBeGreaterThanOrEqual(119);
    // Fully covered: not a row, and said.
    expect(row(list, "guanciale")).toBeUndefined();
    expect(list.coveredByPantry).toContain("guanciale");

    const other = await ctx.account();
    const foreign = (await other.req("POST", "/pantries", { name: "Altra" })).json as PantrySummary;
    await put(w.c, w.cal.id, SUN, "dinner", w.carbonara);
    expect((await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: SUN, to: SUN, pantryId: foreign.id })).status).toBe(404);
  });

  it("leaves a meal already in another open list out, unless one asks for it", async () => {
    const w = await week();
    const first = await shop(w.c, w.cal.id, { from: MON, to: WED });
    const preview = (await w.c.req("GET", `/calendars/${w.cal.id}/shopping-list/preview?from=${MON}&to=${SAT}`)).json as CalendarShoppingPreview;
    expect(preview).toMatchObject({ mealCount: 1, inThisList: 0, lists: [{ id: first.id, name: first.name, version: first.version, auto: { days: [MON, "2026-12-22", WED], mealIds: [] } }] });
    expect(preview.freeEntries.map((e) => e.title)).toEqual(["pizza fuori"]);
    expect(preview.alreadyListed.map((x) => [x.meal.id, x.lists.map((l) => l.id)])).toEqual([
      [w.mon.id, [first.id]],
      [w.wed.id, [first.id]],
    ]);
    const second = await shop(w.c, w.cal.id, { from: MON, to: SAT, includeListedMealIds: [w.wed.id] });
    expect(second.selections.map((x) => x.meal!.id)).toEqual([w.wed.id, w.fri.id]);
    // Monday was left out on purpose: not «un pasto nuovo», not even once the first list is archived.
    await w.c.req("PATCH", `/shopping-lists/${first.id}`, { expectedVersion: first.version, status: "archived" });
    expect(await changesOf(w.c, second.id)).toEqual([]);
    // An archived list no longer holds its meals.
    const again = (await w.c.req("GET", `/calendars/${w.cal.id}/shopping-list/preview?from=${MON}&to=${MON}`)).json as CalendarShoppingPreview;
    expect(again).toMatchObject({ mealCount: 1, alreadyListed: [] });
  });

  it("leaves out what was taken out by hand, for good, and says what an open list takes by itself", async () => {
    const w = await week();
    const all = { from: MON, to: SAT };
    const none = await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { ...all, excludeMealIds: [w.mon.id, w.wed.id, w.fri.id] });
    expect([none.status, none.json.error.message]).toEqual([422, "Non hai scelto nessun pasto."]);
    const list = await shop(w.c, w.cal.id, { ...all, excludeMealIds: [w.mon.id] });
    expect(list.selections.map((x) => x.meal!.id)).toEqual([w.wed.id, w.fri.id]);
    expect(await changesOf(w.c, list.id)).toEqual([]);

    // A new meal of its days enters when it is opened; the one taken out does not.
    const sat = await put(w.c, w.cal.id, SAT, "dinner", w.carbonara);
    const preview = async () => (await w.c.req("GET", `/calendars/${w.cal.id}/shopping-list/preview?from=${MON}&to=${SAT}`)).json as CalendarShoppingPreview;
    const before = await preview();
    expect(before.meals!.map((m) => m.id)).toEqual([w.mon.id, sat.id]);
    expect(before.lists[0]!.auto!.mealIds).toEqual([sat.id]);
    // Adding to the list, what is taken out of the new days stays out too, with what already was.
    const lunch = await put(w.c, w.cal.id, SAT, "lunch", w.frittata);
    const { version } = await get(w.c, list.id);
    const more = await shop(w.c, w.cal.id, { ...all, listId: list.id, expectedVersion: version, excludeMealIds: [w.mon.id, lunch.id] }, 200);
    expect(more.selections.map((x) => x.meal!.id)).toEqual([w.wed.id, w.fri.id, sat.id]);
    expect(await changesOf(w.c, list.id)).toEqual([]);
    expect((await preview()).lists[0]!.auto!.mealIds).toEqual([]);
    // With something of it in the pantry it no longer changes by itself: nothing is promised.
    await ctx.db.update(s.shoppingItems).set({ addedToPantryAt: new Date() }).where(eq(s.shoppingItems.listId, list.id));
    expect((await preview()).lists[0]!.auto).toBeUndefined();
  });

  it("adds days to an open list: ticks and rows by hand stay, the days sum", async () => {
    const w = await week();
    const first = await shop(w.c, w.cal.id, { from: MON, to: MON });
    await w.c.req("POST", `/shopping-lists/${first.id}/items`, { name: "Tovaglioli" });
    const spaghetti = row(first, "spaghetti");
    await w.c.req("PUT", `/shopping-lists/${first.id}/items/${spaghetti.id}/check`, { checked: true });
    const before = await get(w.c, first.id);
    const stale = await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: WED, to: SAT, listId: first.id, expectedVersion: before.version - 1 });
    expect(stale.status).toBe(409);
    const list = await shop(w.c, w.cal.id, { from: WED, to: SAT, listId: first.id, expectedVersion: before.version }, 200);
    expect(list.id).toBe(first.id);
    expect(list.calendar!.days).toEqual([MON, WED, THU, FRI, SAT]);
    expect(list.selections.map((x) => x.title)).toEqual(["Carbonara", "Amatriciana", "Frittata di cipolle"]);
    expect(row(list, "spaghetti")).toMatchObject({ checked: true, topUp: { value: "400", unit: "g" } });
    expect(row(list, "tovaglioli")).toBeTruthy();
    expect(list.freeEntries!.map((e) => e.title)).toEqual(["pizza fuori"]);
    // Nothing more to add from those days.
    const nothing = await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: MON, to: SAT, listId: first.id });
    expect([nothing.status, nothing.json.error.message]).toEqual([422, "I pasti di questi giorni sono già in questa lista."]);
  });

  it("adds to a list made of recipes, which becomes the calendar's, keeping its recipes", async () => {
    const w = await week();
    const plain = (await w.c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionOf(w.frittata) }], name: "Per il pranzo" })).json as ShoppingList;
    expect(plain.calendar).toBeNull();
    const list = await shop(w.c, w.cal.id, { from: MON, to: MON, listId: plain.id }, 200);
    expect(list.selections.map((x) => [x.title, x.meal?.id ?? null])).toEqual([
      ["Frittata di cipolle", null],
      ["Carbonara", w.mon.id],
    ]);
    expect(list.calendar!.id).toBe(w.cal.id);
  });

  it("answers 404 for a list that can't take these meals", async () => {
    const w = await house();
    const mine = await calendarOf(w.bianca, "me");
    const r = await recipe(w.bianca, input("Gricia", 2, "200 g di spaghetti"), "public");
    await put(w.bianca, mine.id, MON, "dinner", r);
    await put(w.bianca, w.cal.id, MON, "dinner", r);
    const personal = await shop(w.bianca, mine.id, { from: MON, to: MON });
    const ofHouse = await shop(w.bianca, w.cal.id, { from: MON, to: MON });
    await put(w.bianca, mine.id, WED, "dinner", r);
    const into = (id: string) => w.bianca.req("POST", `/calendars/${mine.id}/shopping-list`, { from: WED, to: WED, listId: id });
    // A house list, someone else's, an archived one.
    expect((await into(ofHouse.id)).status).toBe(404);
    const other = await week();
    expect((await into((await shop(other.c, other.cal.id, { from: MON, to: MON })).id)).status).toBe(404);
    await w.bianca.req("PATCH", `/shopping-lists/${personal.id}`, { expectedVersion: personal.version, status: "archived" });
    expect((await into(personal.id)).status).toBe(404);
  });

  it("says why when the days can't be shopped for", async () => {
    const w = await week();
    const tryDays = async (from: string, to: string) => {
      const res = await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from, to });
      return [res.status, res.json.error.message];
    };
    expect(await tryDays("2026-12-19", MON)).toEqual([422, "La spesa si fa da oggi in avanti."]);
    expect(await tryDays(WED, MON)).toEqual([422, "L'ultimo giorno viene prima del primo."]);
    expect(await tryDays(MON, "2027-01-04")).toEqual([422, "Si scelgono al massimo 14 giorni."]);
    expect(await tryDays(SAT, SUN)).toEqual([422, "In questi giorni non c'è nessuna ricetta da comprare."]);
  });

  it("holds at most 28 days", async () => {
    const w = await week();
    const far = ["2027-01-10", "2027-01-24"];
    for (const d of far) await put(w.c, w.cal.id, d, "dinner", w.carbonara);
    const first = await shop(w.c, w.cal.id, { from: MON, to: "2027-01-03" });
    await shop(w.c, w.cal.id, { from: "2027-01-04", to: "2027-01-17", listId: first.id }, 200);
    const more = await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: "2027-01-18", to: "2027-01-24", listId: first.id });
    expect([more.status, more.json.error.message]).toEqual([422, "Una lista tiene al massimo 28 giorni: fanne una nuova."]);
  });

  it("the same key twice makes one list; two members at once never buy the same dinner twice", async () => {
    const w = await house();
    const r = await recipe(w.bianca, input("Risotto", 2, "160 g di riso carnaroli"), "public");
    await put(w.bianca, w.cal.id, MON, "dinner", r);
    const send = (c: Client, key: string) => c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: MON, to: MON }, { "idempotency-key": key });
    const both = await Promise.all([send(w.bianca, "k-bianca"), send(w.giulia, "k-giulia")]);
    const made = both.filter((x) => x.status === 201);
    expect(made).toHaveLength(1);
    expect([409, 422]).toContain(both.find((x) => x.status !== 201)!.status);
    const again = made[0] === both[0] ? send(w.bianca, "k-bianca") : send(w.giulia, "k-giulia");
    expect((await again).json.id).toBe(made[0]!.json.id);
    // A list of the house: everyone in it sees it.
    expect(made[0]!.json.owner).toMatchObject({ kind: "house", houseName: "Casa Milano" });
    expect((await w.giulia.req("GET", `/houses/${w.house.id}/shopping-lists`)).json.items).toHaveLength(1);
  });

  it("the same request twice at once makes one list, also for meals asked for on purpose", async () => {
    const w = await house();
    const mon = await put(w.bianca, w.cal.id, MON, "dinner", await recipe(w.bianca, input("Risotto", 2, "160 g di riso carnaroli"), "public"));
    await shop(w.bianca, w.cal.id, { from: MON, to: MON });
    const send = () => w.bianca.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: MON, to: MON, includeListedMealIds: [mon.id] }, { "idempotency-key": "k-doppia" });
    const both = await Promise.all([send(), send()]);
    expect(both.map((x) => x.status)).toEqual([201, 201]);
    expect(both[0].json.id).toBe(both[1].json.id);
    expect((await w.bianca.req("GET", `/houses/${w.house.id}/shopping-lists`)).json.items).toHaveLength(2);
  });

  it("keeps the original amounts of a recipe whose yield is not in people", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const cookies = await recipe(c, input("Biscotti", 12, "250 g di farina 00", "12 biscotti"));
    await put(c, cal.id, MON, "snack", cookies, 5);
    const list = await shop(c, cal.id, { from: MON, to: MON });
    expect(row(list, "farina").content!.required).toEqual({ value: "250", unit: "g" });
    expect(list.selections[0]!.input.targetYield).toBeNull();
  });
});

describe("the calendar changes after the list (§8.3)", () => {
  it("tells new, taken away, other people and another recipe, and brings the list up to date when asked", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT });
    await w.c.req("PUT", `/shopping-lists/${list.id}/items/${row(list, "cipoll").id}/check`, { checked: true });
    await w.c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli" });

    const thu = await put(w.c, w.cal.id, THU, "dinner", w.carbonara, 3);
    expect((await w.c.req("PATCH", `/meals/${w.wed.id}`, { expectedVersion: 0, servings: 3 })).status).toBe(200);
    expect((await w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: 0, recipeId: w.amatriciana.id })).status).toBe(200);
    expect((await w.c.req("DELETE", `/meals/${w.fri.id}?expectedVersion=0`)).status).toBe(204);
    expect(await changesOf(w.c, list.id)).toEqual([
      { kind: "added", meal: { id: thu.id, date: THU, slot: "dinner", title: "Carbonara" } },
      { kind: "recipe", meal: { id: w.mon.id, date: MON, slot: "dinner", title: "Amatriciana" }, before: "Carbonara" },
      { kind: "servings", meal: { id: w.wed.id, date: WED, slot: "dinner", title: "Amatriciana" }, before: 4, after: 3 },
      { kind: "removed", meal: { id: null, date: null, slot: null, title: "Frittata di cipolle" } },
    ]);
    // The list never changes by itself.
    expect(needs(await get(w.c, list.id))).toEqual(needs(list));

    const { preview, list: after } = await refresh(w.c, list.id);
    expect(preview.manualKept).toBe(1);
    expect(after.calendar!.changes).toEqual([]);
    expect(after.selections.map((x) => [x.title, x.meal!.id, x.input.targetYield?.value ?? null])).toEqual([
      ["Amatriciana", w.mon.id, null],
      ["Amatriciana", w.wed.id, "3"],
      ["Carbonara", thu.id, "3"],
    ]);
    // 200 + 300 + 300 g; the onions already bought stay, as no longer needed.
    expect(row(after, "spaghetti").content!.required).toEqual({ value: "800", unit: "g" });
    expect(row(after, "cipoll")).toMatchObject({ checked: true, state: "not_needed" });
    expect(row(after, "tovaglioli")).toBeTruthy();
    // Nothing left to bring.
    expect((await w.c.req("POST", `/shopping-lists/${list.id}/recalculate-from-calendar`)).status).toBe(409);
  });

  it("says nothing of a move inside the days or a note, and «tolto» for one moved out or deleted for good", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT });
    await w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: 0, date: THU, slot: "lunch" });
    await w.c.req("PATCH", `/meals/${w.fri.id}`, { expectedVersion: 0, note: "poca cipolla" });
    expect(await changesOf(w.c, list.id)).toEqual([]);
    await w.c.req("PATCH", `/meals/${w.fri.id}`, { expectedVersion: 1, date: SUN });
    await ctx.db.delete(s.meals).where(eq(s.meals.id, w.wed.id));
    expect((await changesOf(w.c, list.id)).map((x) => [x.kind, x.meal.title])).toEqual([
      ["removed", "Amatriciana"],
      ["removed", "Frittata di cipolle"],
    ]);
    const { list: after } = await refresh(w.c, list.id);
    expect(after.selections.map((x) => x.title)).toEqual(["Carbonara"]);
  });

  it("«Non nella spesa» follows the calendar by itself, with nothing to update", async () => {
    const w = await house();
    await put(w.bianca, w.cal.id, MON, "dinner", await recipe(w.bianca, input("Risotto", 2, "160 g di riso carnaroli"), "public"));
    const made = await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "undecided", date: WED, slot: "dinner", options: [{ kind: "free", text: "pizza fuori" }] });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = await shop(w.bianca, w.cal.id, { from: MON, to: SAT });
    expect(list.freeEntries).toMatchObject([{ reason: "other" }]);
    expect((await w.bianca.req("DELETE", `/meals/${made.json.id}?expectedVersion=${made.json.version}`)).status).toBe(204);
    await put(w.bianca, w.cal.id, WED, "dinner", "pizza fuori");
    const now = await get(w.bianca, list.id);
    expect(now.freeEntries).toMatchObject([{ title: "pizza fuori", reason: "free" }]);
    expect(now.calendar!.changes).toEqual([]);
    // Closed, it stays as it was that day.
    expect((await w.bianca.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: now.version, status: "archived" })).status).toBe(200);
    await put(w.bianca, w.cal.id, FRI, "dinner", "sushi");
    expect((await get(w.bianca, list.id)).freeEntries).toMatchObject([{ title: "pizza fuori", reason: "free" }]);
  });

  it("may end with no recipes at all", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: MON });
    await w.c.req("DELETE", `/meals/${w.mon.id}?expectedVersion=0`);
    const { list: after } = await refresh(w.c, list.id);
    expect(after.selections).toEqual([]);
    expect(after.items).toEqual([]);
  });

  it("stops comparing an archived list", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: MON });
    await w.c.req("DELETE", `/meals/${w.mon.id}?expectedVersion=0`);
    const archived = (await w.c.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: list.version, status: "archived" })).json as ShoppingList;
    expect(archived.calendar!.changes).toEqual([]);
  });

  it("does not bring in a meal another list took between the preview and «Aggiorna la lista»", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: THU });
    await put(w.c, w.cal.id, THU, "dinner", w.carbonara, 3);
    const preview = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate-from-calendar`)).json as Recalculation;
    await shop(w.c, w.cal.id, { from: THU, to: FRI });
    const res = await w.c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: preview.baseListVersion });
    expect([res.status, res.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(await changesOf(w.c, list.id)).toEqual([]);
  });
});

describe("a recipe no longer shared or deleted keeps its rows (condivisione.md §6.2)", () => {
  /** Giulia's private recipe, shared with the house and put in its calendar. */
  async function shared() {
    const w = await house();
    const secret = await recipe(w.giulia, input("Ragù di nonna", 2, "300 g di pomodori pelati"));
    const plain = await recipe(w.bianca, input("Pasta in bianco", 2, "160 g di spaghetti"), "public");
    const share = await w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${secret.id}`);
    expect(share.status, JSON.stringify(share.json)).toBeLessThan(300);
    const mon = await put(w.giulia, w.cal.id, MON, "dinner", secret, 2);
    const wed = await put(w.bianca, w.cal.id, WED, "dinner", plain, 2);
    const list = await shop(w.bianca, w.cal.id, { from: MON, to: SAT });
    return { ...w, secret, plain, mon, wed, list };
  }
  const recalc = (w: Awaited<ReturnType<typeof shared>>, people: string) =>
    w.bianca.req("POST", `/shopping-lists/${w.list.id}/recalculate`, {
      recipes: w.list.selections.map((x) => ({ ...x.input, mealId: x.meal!.id, targetYield: x.title === w.plain.title ? { kind: "servings", value: people } : x.input.targetYield })),
    });

  it("no longer shared: no news, the list still recalculates, a new list says «Non nella spesa»", async () => {
    const w = await shared();
    expect((await w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${w.secret.id}`)).status).toBeLessThan(300);
    expect(await changesOf(w.bianca, w.list.id)).toEqual([]);
    const res = await recalc(w, "4");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const after = await apply(w.bianca, w.list, res.json);
    expect(row(after, "pelati").content!.required).toEqual({ value: "300", unit: "g" });
    expect(row(after, "spaghetti").content!.required).toEqual({ value: "320", unit: "g" });
    // From the calendar too.
    await put(w.bianca, w.cal.id, FRI, "dinner", w.plain, 2);
    const { list: updated } = await refresh(w.bianca, w.list.id);
    expect(row(updated, "pelati").content!.required).toEqual({ value: "300", unit: "g" });
    // Bought here, it is not «Non nella spesa».
    expect(updated.freeEntries).toEqual([]);
    // The recipe is not hers to use anywhere else.
    expect((await w.bianca.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionOf(w.secret) }] })).status).toBe(404);
    const other = (await w.bianca.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionOf(w.plain) }] })).json as ShoppingList;
    expect((await w.bianca.req("POST", `/shopping-lists/${other.id}/recalculate`, { recipes: [{ recipeVersionId: versionOf(w.secret) }] })).status).toBe(404);

    await w.bianca.req("PATCH", `/shopping-lists/${w.list.id}`, { expectedVersion: updated.version, status: "archived" });
    const next = await shop(w.bianca, w.cal.id, { from: MON, to: WED });
    expect(next.freeEntries).toEqual([{ id: w.mon.id, date: MON, slot: "dinner", title: "Ragù di nonna", reason: "not_shared" }]);
    expect(next.selections.map((x) => x.title)).toEqual([w.plain.title]);
  });

  it("deleted: the rows stay as they were through a recalculation", async () => {
    const w = await shared();
    expect((await w.giulia.req("DELETE", `/recipes/${w.secret.id}`)).status).toBe(204);
    expect(await changesOf(w.bianca, w.list.id)).toEqual([]);
    const res = await recalc(w, "4");
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const after = await apply(w.bianca, w.list, res.json);
    expect(after.selections.map((x) => [x.title, x.recipeId])).toContainEqual(["Ragù di nonna", null]);
    expect(row(after, "pelati").content!.required).toEqual({ value: "300", unit: "g" });
    expect(row(after, "spaghetti").content!.required).toEqual({ value: "320", unit: "g" });
    // Taken out by hand, its rows go.
    const without = await w.bianca.req("POST", `/shopping-lists/${w.list.id}/recalculate`, { recipes: after.selections.filter((x) => x.recipeId).map((x) => ({ ...x.input, mealId: x.meal!.id })) });
    const last = await apply(w.bianca, after, without.json);
    expect(last.items.some((i) => i.name.toLowerCase().includes("pelati"))).toBe(false);
  });
});

describe("changing the list by hand (spec §15.3)", () => {
  const same = (l: ShoppingList) => l.selections.map((x) => ({ ...x.input, mealId: x.meal?.id ?? null }));

  it("remembers a meal taken out by hand: it is not «un pasto nuovo»", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT });
    const res = await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: same(list).filter((x) => x.mealId !== w.wed.id) });
    const after = await apply(w.c, list, res.json);
    expect(after.selections.map((x) => x.meal!.id)).toEqual([w.mon.id, w.fri.id]);
    expect(after.calendar!.changes).toEqual([]);
    // Choosing its day again puts it back.
    const back = await shop(w.c, w.cal.id, { from: WED, to: WED, listId: list.id }, 200);
    expect(back.selections.map((x) => x.meal!.id)).toEqual([w.mon.id, w.fri.id, w.wed.id]);
  });

  it("keeps the meals when a page of before the calendar sends the recipes without them", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: SAT });
    const res = await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: list.selections.map((x) => x.input) });
    const after = await apply(w.c, list, res.json);
    expect(after.selections.map((x) => x.meal?.id)).toEqual([w.mon.id, w.wed.id, w.fri.id]);
  });

  it("does not take a recipe added by hand for the meal that was taken out", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: MON });
    const res = await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: versionOf(w.carbonara), mealId: null }] });
    const after = await apply(w.c, list, res.json);
    expect(after.selections.map((x) => x.meal)).toEqual([null]);
    expect(after.calendar!.changes).toEqual([]);
  });

  it("refuses a meal that is not in the list and more than ten recipes by hand; an empty list of recipes is fine", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: MON, to: MON });
    const recalc = async (recipes: unknown[], id = list.id) => (await w.c.req("POST", `/shopping-lists/${id}/recalculate`, { recipes })).status;
    expect(await recalc([{ recipeVersionId: versionOf(w.amatriciana), mealId: w.wed.id }])).toBe(409);
    const byHand = { recipeVersionId: versionOf(w.frittata), mealId: null };
    expect(await recalc([...same(list), ...Array.from({ length: 10 }, () => byHand)])).toBe(201);
    expect(await recalc([...same(list), ...Array.from({ length: 11 }, () => byHand)])).toBe(422);
    const plain = (await w.c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: versionOf(w.frittata) }] })).json as ShoppingList;
    // The last recipe can go: the list stays with what was written by hand (spesa.md §3.6).
    expect(await recalc([], plain.id)).toBe(201);
  });
});

describe("whose list it is", () => {
  it("a copy and a list brought into a house leave the calendar behind", async () => {
    const w = await house();
    const mine = await calendarOf(w.bianca, "me");
    const r = await recipe(w.bianca, input("Gricia", 2, "200 g di spaghetti"), "public");
    const meal = await put(w.bianca, mine.id, MON, "dinner", r);
    await put(w.bianca, mine.id, WED, "dinner", "cena segreta");
    const list = await shop(w.bianca, mine.id, { from: MON, to: WED });
    const copy = (await w.bianca.req("POST", `/shopping-lists/${list.id}/copy`)).json as ShoppingList;
    expect(copy).toMatchObject({ calendar: null, freeEntries: [] });
    expect(copy.selections[0]!.meal).toBeNull();
    const moved = (await w.bianca.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: w.house.id })).json as ShoppingList;
    expect(moved).toMatchObject({ calendar: null, freeEntries: [] });
    const seen = JSON.stringify(await get(w.giulia, list.id));
    expect(seen).not.toContain("cena segreta");
    expect(seen).not.toContain(meal.id);
    // The meal is free again for a personal list.
    expect((await w.bianca.req("GET", `/calendars/${mine.id}/shopping-list/preview?from=${MON}&to=${MON}`)).json.mealCount).toBe(1);
  });

  it("house meals never go in a personal list", async () => {
    const w = await house();
    const mine = await calendarOf(w.bianca, "me");
    const r = await recipe(w.bianca, input("Gricia", 2, "200 g di spaghetti"), "public");
    await put(w.bianca, w.cal.id, MON, "dinner", r);
    // «Mie» shows the dinner of the house, the shopping of «Mie» does not take it.
    const days = (await w.bianca.req("GET", `/calendars/${mine.id}/days?from=${MON}&to=${MON}`)).json as CalendarDays;
    expect(days.days[0]!.meals).toHaveLength(1);
    const preview = (await w.bianca.req("GET", `/calendars/${mine.id}/shopping-list/preview?from=${MON}&to=${MON}`)).json as CalendarShoppingPreview;
    expect(preview).toMatchObject({ mealCount: 0, freeEntries: [], alreadyListed: [] });
  });
});
