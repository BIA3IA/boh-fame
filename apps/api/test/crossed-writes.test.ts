import type { Meal, PantrySummary, Recalculation, ShoppingList } from "@boh/contracts";
import type { Tx } from "@boh/db";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { calendarOf, get, houseOf, input, put, recipe, row, shop } from "./week.ts";

/**
 * Two writes that cross (issue #127), on real locks: a write that Postgres ends for a deadlock runs
 * again by itself, and those that used to cross take the locks in one order (condivisione.md A.4).
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
const MON = "2026-12-21";
const TUE = "2026-12-22";
const SAT = "2026-12-26";
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

type Answer = Awaited<ReturnType<Client["req"]>>;
type Row = { table: "principals" | "houses" | "calendars" | "pantries" | "rooms" | "shopping_lists"; id: string };

const lock = (tx: Tx, r: Row, how: SQL = sql``) => tx.execute(sql`select id from ${sql.identifier(r.table)} where id = ${r.id} for update ${how}`);
/** Whether somebody else holds the row, without waiting for it. */
const taken = async (tx: Tx, r: Row) => (await lock(tx, r, sql`skip locked`)).length === 0;
const waiting = (tx: Tx) =>
  expect.poll(async () => (await tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`))[0]!.n, { timeout: 10_000, interval: 20 }).toBe(1);
const deadlocks = async () => {
  await ctx.db.execute(sql`select pg_stat_clear_snapshot()`);
  return Number((await ctx.db.execute<{ n: string }>(sql`select deadlocks as n from pg_stat_database where datname = current_database()`))[0]!.n);
};

/**
 * `write` takes `first`, then waits for `second`, which somebody else holds; then they want `first`.
 * That is a deadlock, and it is `write` that Postgres ends: the other waits longer before looking.
 */
async function crossing(first: Row, second: Row, write: () => Promise<Answer>): Promise<Answer> {
  const before = await deadlocks();
  let writing!: Promise<Answer>;
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`set local deadlock_timeout = '20s'`);
    await lock(tx, second);
    writing = write();
    await waiting(tx);
    expect(await taken(tx, first)).toBe(true);
    await lock(tx, first);
  });
  const answer = await writing;
  // It did cross: without this, a write that never took `first` would pass too.
  await expect.poll(deadlocks, { timeout: 10_000 }).toBe(before + 1);
  return answer;
}

/** While somebody holds `held` and `write` waits for it, what `write` has not taken yet. */
async function whileItWaits(held: Row, write: () => Promise<Answer>, look: (tx: Tx) => Promise<unknown>): Promise<Answer> {
  let writing!: Promise<Answer>;
  await ctx.db.transaction(async (tx) => {
    await lock(tx, held);
    writing = write();
    await waiting(tx);
    await look(tx);
  });
  return writing;
}

const idOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;
const eraseMe = (c: Client) => c.req("DELETE", "/me/data", { confirm: true });
const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Casa" })).json as PantrySummary;
const undecided = async (c: Client, calendarId: string, options = ["Pizza", "Minestrone"]) => {
  const res = await c.req("POST", `/calendars/${calendarId}/meals`, { kind: "undecided", date: MON, slot: "dinner", options: options.map((text) => ({ kind: "free", text })) });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Meal;
};

/** Casa Milano with a dinner to decide, one decided, a pantry and a list. */
async function home() {
  const h = await houseOf(await ctx.account(), await ctx.account());
  const meal = await undecided(h.bianca, h.cal.id);
  const pasta = await recipe(h.bianca, input("Pasta in bianco", 2, "200 g di spaghetti"), "public");
  const dinner = await put(h.bianca, h.cal.id, TUE, "dinner", pasta);
  const pantry = await pantryOf(h.bianca, `/houses/${h.house.id}/pantries`);
  const list = await shop(h.bianca, h.cal.id, { from: TUE, to: SAT, pantryId: null });
  return { ...h, meal, dinner, pantry, list, pasta, giuliaId: await idOf(h.giulia), biancaId: await idOf(h.bianca) };
}
type Home = Awaited<ReturnType<typeof home>>;

/** A list by hand, with the preview of the same list with a pantry. */
async function withPreview(c: Client, houseId?: string) {
  const r = await recipe(c, input("Pasta al forno", 2, "300 g di pasta"));
  const made = await c.req("POST", houseId ? `/houses/${houseId}/shopping-lists` : "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }] });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const list = made.json as ShoppingList;
  const pantry = await pantryOf(c, houseId ? `/houses/${houseId}/pantries` : "/pantries");
  const res = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: list.selections.map((x) => x.input), pantryId: pantry.id, salesContextId: null });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const preview = res.json as Recalculation;
  const apply = () => c.req("POST", `/shopping-lists/${list.id}/apply-recalculation`, { recalculationId: preview.recalculationId, expectedVersion: preview.baseListVersion });
  const purchase = () => c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: crypto.randomUUID(), pantryId: pantry.id, lines: [{ itemId: row(list, "pasta").id, quantity: { value: "300", unit: "g" } }] });
  return { list, pantry, apply, purchase };
}

describe("a write that Postgres ends for a deadlock runs again", () => {
  const calendar = (h: Home): Row => ({ table: "calendars", id: h.cal.id });
  const giulia = (h: Home): Row => ({ table: "principals", id: h.giuliaId });
  it.each<[string, (h: Home) => Promise<Answer>, number]>([
    ["«Scegli questa»", (h) => h.giulia.req("POST", `/meals/${h.meal.id}/decision`, { optionId: h.meal.vote!.options[0]!.id, expectedRound: 1 }), 200],
    ["«Copia in…»", (h) => h.giulia.req("POST", `/meals/${h.dinner.id}/copy`, { date: SAT, slot: "lunch" }), 201],
    ["«Non ci sono»", (h) => h.giulia.req("PUT", `/meals/${h.dinner.id}/table/me`, { present: false }), 200],
    ["a new option", (h) => h.giulia.req("POST", `/meals/${h.meal.id}/options`, { option: { kind: "free", text: "Risotto" } }), 201],
    ["«Fai la spesa»", (h) => h.giulia.req("POST", `/calendars/${h.cal.id}/shopping-list`, { from: MON, to: SAT, pantryId: null, includeListedMealIds: [h.dinner.id] }), 201],
  ])("%s, in the calendar of a house", async (_what, write, status) => {
    const h = await home();
    const res = await crossing(calendar(h), giulia(h), () => write(h));
    expect(res.status, JSON.stringify(res.json)).toBe(status);
  });

  it("done once: one meal more, not two", async () => {
    const h = await home();
    await crossing(calendar(h), giulia(h), () => h.giulia.req("POST", `/meals/${h.dinner.id}/copy`, { date: SAT, slot: "lunch" }, { "idempotency-key": "una-volta-sola" }));
    const days = (await h.bianca.req("GET", `/calendars/${h.cal.id}/days?from=${SAT}&to=${SAT}`)).json.days as Array<{ meals: Meal[] }>;
    expect(days.flatMap((d) => d.meals)).toHaveLength(1);
  });

  it("the purchases and «Applica», and the row is bought once", async () => {
    const h = await home();
    const w = await withPreview(h.bianca, h.house.id);
    const pantry: Row = { table: "pantries", id: w.pantry.id };
    const list: Row = { table: "shopping_lists", id: w.list.id };
    const applied = await crossing(pantry, list, w.apply);
    expect([applied.status, applied.json.context?.pantryId]).toEqual([200, w.pantry.id]);
    expect((await crossing(pantry, list, w.purchase)).status).toBe(201);
    const { lots } = (await h.bianca.req("GET", `/pantries/${w.pantry.id}`)).json as { lots: Array<{ quantity: unknown }> };
    expect(lots.map((l) => l.quantity)).toEqual([{ value: "300", unit: "g" }]);
  });

  it("a write that ran twice counts once against the limit of the comments", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const meal = await put(c, cal.id, MON, "dinner", "Pizza");
    const comment = () => c.req("POST", `/meals/${meal.id}/comments`, { body: "Senza cipolla" });
    expect((await crossing({ table: "calendars", id: cal.id }, { table: "principals", id: await idOf(c) }, comment)).status).toBe(201);
    const next: number[] = [];
    for (let i = 0; i < 20; i++) next.push((await comment()).status);
    expect(next).toEqual([...Array.from({ length: 19 }, () => 201), 429]);
  });
});

describe("one order for the locks (condivisione.md A.4)", () => {
  /** Whoever is writing there holds one of these; the person who goes must not hold anything they may need next. */
  it.each<["calendar" | "pantry" | "room" | "list"]>([["calendar"], ["pantry"], ["room"], ["list"]])("an account that goes waits for who writes in the %s before taking anything of the person", async (where) => {
    const h = await home();
    const { room } = (await h.bianca.req("POST", "/rooms", { displayName: "Bianca" })).json as { room: { id: string } };
    const held: Row = { calendar: { table: "calendars" as const, id: h.cal.id }, pantry: { table: "pantries" as const, id: h.pantry.id }, room: { table: "rooms" as const, id: room.id }, list: { table: "shopping_lists" as const, id: h.list.id } }[where];
    const res = await whileItWaits(held, () => eraseMe(h.bianca), async (tx) => {
      expect(await taken(tx, { table: "principals", id: h.biancaId })).toBe(false);
      // The meals Bianca put there would lose their name: not yet, whoever writes may be about to touch them.
      expect(await tx.execute(sql`select id from meals where calendar_id = ${h.cal.id} for update skip locked`)).toHaveLength(2);
    });
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect((await get(h.giulia, h.list.id)).id).toBe(h.list.id);
    expect((await h.bianca.req("GET", "/calendars")).status).toBe(401);
  });

  it.each([["the list of a house", true], ["a list of one's own", false]])("«Applica» with a new pantry waits for the purchases before taking the list: %s", async (_name, ofHouse) => {
    const h = await home();
    const w = await withPreview(h.bianca, ofHouse ? h.house.id : undefined);
    const res = await whileItWaits({ table: "pantries", id: w.pantry.id }, w.apply, async (tx) => expect(await taken(tx, { table: "shopping_lists", id: w.list.id })).toBe(false));
    expect([res.status, res.json.context?.pantryId]).toEqual([200, w.pantry.id]);
  });

  it("a house that goes waits for its pantry before touching the lists that use it", async () => {
    const h = await home();
    const r = await recipe(h.giulia, input("Pasta e fagioli", 2, "100 g di pasta"));
    const mine = (await h.giulia.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], pantryId: h.pantry.id })).json as ShoppingList;
    const res = await whileItWaits({ table: "pantries", id: h.pantry.id }, () => h.bianca.req("DELETE", `/houses/${h.house.id}`), async (tx) => expect(await taken(tx, { table: "shopping_lists", id: mine.id })).toBe(false));
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect((await get(h.giulia, mine.id)).context.pantryId).toBeNull();
  });
});
