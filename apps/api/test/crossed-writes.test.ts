import type { Meal, MealWheelDrawResult, PantrySummary, Recalculation, ShoppingList } from "@boh/contracts";
import type { Tx } from "@boh/db";
import { type SQL, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { VOTE_CLOSE_JOB, voteCloseHandler } from "../src/calendar/deadline.ts";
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
let clock = NOW;
// A write looks for a deadlock once, this long after it starts waiting: whoever makes it cross must
// have asked for the other row by then, also on a slow machine.
vi.setConfig({ testTimeout: 60_000 });
beforeAll(async () => {
  ctx = await createTestContext({ now: () => clock, deadlockTimeout: "4s" });
});
afterEach(() => {
  clock = NOW;
});
afterAll(async () => {
  await ctx.dispose();
});

type Answer = Awaited<ReturnType<Client["req"]>>;
type Row = { table: "principals" | "houses" | "calendars" | "pantries" | "rooms" | "shopping_lists" | "recipes" | "meals" | "house_members"; id: string };

const lock = (tx: Tx, r: Row, how: SQL = sql``) => tx.execute(sql`select id from ${sql.identifier(r.table)} where id = ${r.id} for update ${how}`);
/** Whether somebody else holds the row, without waiting for it. */
const taken = async (tx: Tx, r: Row) => (await lock(tx, r, sql`skip locked`)).length === 0;
const waiting = (tx: Tx) =>
  expect
    .poll(
      async () => {
        // In a transaction the activity stays as it was at the first look.
        await tx.execute(sql`select pg_stat_clear_snapshot()`);
        return (await tx.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`))[0]!.n;
      },
      { timeout: 10_000, interval: 20 },
    )
    .toBe(1);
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

const mealOf = async (c: Client, calendarId: string, id: string) =>
  ((await c.req("GET", `/calendars/${calendarId}/days?from=${MON}&to=${SAT}`)).json.days as Array<{ meals: Meal[] }>).flatMap((d) => d.meals).find((m) => m.id === id)!;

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
  /** Votes are of a member of the house, everything else of a person. */
  const member = async (h: Home): Promise<Row> => ({ table: "house_members", id: (await ctx.db.execute<{ id: string }>(sql`select id from house_members where principal_id = ${h.giuliaId}`))[0]!.id });
  it.each<[string, (h: Home) => Promise<Answer>, number, ((h: Home) => Promise<Row>)?]>([
    ["«Scegli questa»", (h) => h.giulia.req("POST", `/meals/${h.meal.id}/decision`, { optionId: h.meal.vote!.options[0]!.id, expectedRound: 1 }), 200],
    ["«Gira la ruota»", (h) => h.giulia.req("POST", `/meals/${h.meal.id}/wheel/draws`, { expectedRound: 1, expectedDraws: 0, scope: "all" }), 201],
    ["«Copia in…»", (h) => h.giulia.req("POST", `/meals/${h.dinner.id}/copy`, { date: SAT, slot: "lunch" }), 201],
    ["«Non ci sono»", (h) => h.giulia.req("PUT", `/meals/${h.dinner.id}/table/me`, { present: false }), 200],
    ["a new option", (h) => h.giulia.req("POST", `/meals/${h.meal.id}/options`, { option: { kind: "free", text: "Risotto" } }), 201],
    ["«Mi va»", (h) => h.giulia.req("PUT", `/meals/${h.meal.id}/options/${h.meal.vote!.options[0]!.id}/vote`, { approve: true }), 200, member],
    ["«Fai la spesa»", (h) => h.giulia.req("POST", `/calendars/${h.cal.id}/shopping-list`, { from: MON, to: SAT, pantryId: null, includeListedMealIds: [h.dinner.id] }), 201],
  ])("%s, in the calendar of a house", async (_what, write, status, second) => {
    const h = await home();
    const res = await crossing(calendar(h), second ? await second(h) : giulia(h), () => write(h));
    expect(res.status, JSON.stringify(res.json)).toBe(status);
  });

  it("done once: one meal more, not two", async () => {
    const h = await home();
    await crossing(calendar(h), giulia(h), () => h.giulia.req("POST", `/meals/${h.dinner.id}/copy`, { date: SAT, slot: "lunch" }, { "idempotency-key": "una-volta-sola" }));
    const days = (await h.bianca.req("GET", `/calendars/${h.cal.id}/days?from=${SAT}&to=${SAT}`)).json.days as Array<{ meals: Meal[] }>;
    expect(days.flatMap((d) => d.meals)).toHaveLength(1);
  });

  /** Pizza has two votes out of three and the time to vote is over: closing it writes on the meal, which an account that goes writes on too. */
  async function due() {
    const h = await home();
    const { closesAt } = h.meal.vote!;
    expect((await h.giulia.req("PUT", `/meals/${h.meal.id}/options/${h.meal.vote!.options[0]!.id}/vote`, { approve: true })).status).toBe(200);
    clock = new Date(Date.parse(closesAt!) + 60_000);
    return { h, closesAt: closesAt!, rows: [calendar(h), { table: "meals", id: h.meal.id }] as [Row, Row] };
  }

  it("the vote that closes at its time, by the job", async () => {
    const { h, closesAt, rows } = await due();
    const job = voteCloseHandler({ db: ctx.db, now: () => clock });
    await crossing(...rows, async () => {
      expect(await job.run({ type: VOTE_CLOSE_JOB, payload: { mealId: h.meal.id, round: 1, closesAt } } as unknown as Parameters<typeof job.run>[0], 1)).toEqual({ kind: "done" });
      return undefined as unknown as Answer;
    });
    expect((await mealOf(h.bianca, h.cal.id, h.meal.id)).title).toBe("Pizza");
  });

  it("the vote that closes at its time, by who writes there first", async () => {
    const { h, rows } = await due();
    const res = await crossing(...rows, () => h.giulia.req("POST", `/meals/${h.meal.id}/options`, { option: { kind: "free", text: "Risotto" } }));
    expect([res.status, res.json.error.code, res.json.error.details.meal.title]).toEqual([409, "VOTE_CLOSED", "Pizza"]);
  });

  it("deleting a recipe that is on a meal", async () => {
    const h = await home();
    const res = await crossing({ table: "recipes", id: h.pasta.id }, { table: "meals", id: h.dinner.id }, () => h.bianca.req("DELETE", `/recipes/${h.pasta.id}`));
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect((await mealOf(h.bianca, h.cal.id, h.dinner.id)).recipe).toMatchObject({ available: false });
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

  it("an account that goes waits for who is using one of its recipes before taking anything of the person", async () => {
    const h = await home();
    const res = await whileItWaits({ table: "recipes", id: h.pasta.id }, () => eraseMe(h.bianca), async (tx) => {
      expect(await taken(tx, { table: "principals", id: h.biancaId })).toBe(false);
    });
    expect(res.status, JSON.stringify(res.json)).toBe(204);
  });

  it.each(["pantry", "list"])("a recipe that goes waits for the %s that has it before taking the recipe", async (where) => {
    const h = await home();
    const w = await withPreview(h.bianca, h.house.id);
    const { recipeId, recipeVersionId } = (await ctx.db.execute<{ recipeId: string; recipeVersionId: string }>(sql`select recipe_id as "recipeId", recipe_version_id as "recipeVersionId" from list_recipe_selections where list_id = ${w.list.id}`))[0]!;
    const cooked = await h.bianca.req("POST", "/cooking-records", { operationId: crypto.randomUUID(), recipeVersionId, servings: 2, feedback: null, note: null, consumption: { pantryId: w.pantry.id, adjustments: [] } });
    expect(cooked.status, JSON.stringify(cooked.json)).toBe(201);
    const held: Row = where === "list" ? { table: "shopping_lists", id: w.list.id } : { table: "pantries", id: w.pantry.id };
    const res = await whileItWaits(held, () => h.bianca.req("DELETE", `/recipes/${recipeId}`), async (tx) => expect(await taken(tx, { table: "recipes", id: recipeId })).toBe(false));
    expect(res.status, JSON.stringify(res.json)).toBe(204);
  });

  it("«Ho cucinato» with no lines to subtract waits for the pantry before taking the recipe", async () => {
    const h = await home();
    const write = () =>
      h.bianca.req("POST", "/cooking-records", { operationId: crypto.randomUUID(), recipeVersionId: h.pasta.shownVersion.id, servings: 2, feedback: null, note: null, consumption: { pantryId: h.pantry.id, adjustments: [] } });
    const res = await whileItWaits({ table: "pantries", id: h.pantry.id }, write, async (tx) => expect(await taken(tx, { table: "recipes", id: h.pasta.id })).toBe(false));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(res.json.record.consumption.pantryId).toBe(h.pantry.id);
  });

  it("making a recipe public does not wait for who is putting it on a meal", async () => {
    const h = await home();
    const mine = await recipe(h.bianca, input("Torta di mele", 2, "200 g di farina"));
    await ctx.db.transaction(async (tx) => {
      // If it did wait, it would wait for this transaction, which waits for it: end that here, not never.
      await tx.execute(sql`set local idle_in_transaction_session_timeout = '4s'`);
      await tx.execute(sql`select id from recipes where id = ${mine.id} for key share`);
      const res = await h.bianca.req("PUT", `/recipes/${mine.id}/visibility`, { expectedVersion: mine.version, visibility: "public" });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
    });
  });
});

/**
 * «Ho cucinato» on a meal of the calendar (calendario.md §9) takes the calendar, then the pantry,
 * then the recipe; whoever takes away the house, the person or the pantry waits or finds it done.
 */
describe("«Ho cucinato» on a meal while something else goes", () => {
  /** Monday's dinner, tomorrow: the pasta, with 1 kg of spaghetti in the pantry of the house. */
  async function dinner() {
    const h = await home();
    const meal = await put(h.bianca, h.cal.id, MON, "lunch", h.pasta);
    const proposed = await h.giulia.req("POST", "/ingredients/proposals", { name: "Spaghetti di casa", baseDimension: "mass" });
    expect(proposed.status, JSON.stringify(proposed.json)).toBeLessThan(300);
    const ingredientId = proposed.json.id as string;
    expect((await h.giulia.req("POST", `/pantries/${h.pantry.id}/lots`, { ingredientId, quantityState: "known", quantity: { value: "1000", unit: "g" } })).status).toBe(201);
    const cook = (c: Client, adjusted = true) =>
      c.req("POST", "/cooking-records", { operationId: crypto.randomUUID(), recipeVersionId: h.pasta.shownVersion.id, mealId: meal.id, servings: 2, feedback: null, note: null, consumption: { pantryId: h.pantry.id, adjustments: adjusted ? [{ ingredientId, quantity: { value: "200", unit: "g" } }] : [] } });
    const grams = async () => (await ctx.db.execute<{ n: number }>(sql`select quantity::float as n from pantry_lots where pantry_id = ${h.pantry.id}`)).map((l) => l.n);
    return { ...h, meal, cook, grams };
  }
  type Dinner = Awaited<ReturnType<typeof dinner>>;
  const calendar = (h: Dinner): Row => ({ table: "calendars", id: h.cal.id });
  const pantry = (h: Dinner): Row => ({ table: "pantries", id: h.pantry.id });
  const cookedIn = async (h: Dinner) => (await mealOf(h.bianca, h.cal.id, h.meal.id)).cooked;

  it.each([true, false])("waits for the calendar, then for the pantry, with the recipe still free (lines: %s)", async (adjusted) => {
    const h = await dinner();
    const other = await dinner();
    expect((await whileItWaits(calendar(other), () => other.cook(other.giulia, adjusted), async (tx) => expect(await taken(tx, pantry(other))).toBe(false))).status).toBe(201);
    const res = await whileItWaits(pantry(h), () => h.cook(h.giulia, adjusted), async (tx) => {
      expect([await taken(tx, calendar(h)), await taken(tx, { table: "recipes", id: h.pasta.id })]).toEqual([true, false]);
    });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(await h.grams()).toEqual([adjusted ? 800 : 1000]);
  });

  it("ended for a deadlock it runs again, and the pantry drops once", async () => {
    const h = await dinner();
    const res = await crossing(calendar(h), pantry(h), () => h.cook(h.giulia));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(await h.grams()).toEqual([800]);
  });

  it("removed from the house while waiting: 404, and nothing is written", async () => {
    const h = await dinner();
    const res = await whileItWaits(calendar(h), () => h.cook(h.giulia), (tx) => tx.execute(sql`update house_members set state = 'removed', removed_at = now() where principal_id = ${h.giuliaId}`));
    expect(res.status, JSON.stringify(res.json)).toBe(404);
    expect([await h.grams(), await cookedIn(h), (await h.giulia.req("GET", "/cooking-records")).json.items]).toEqual([[1000], null, []]);
  });

  it.each<[string, (h: Dinner) => Promise<Answer>]>([
    ["the house", (h) => h.bianca.req("DELETE", `/houses/${h.house.id}`)],
    ["the pantry the calendar uses", async (h) => h.bianca.req("DELETE", `/pantries/${h.pantry.id}`)],
  ])("%s waits for the calendar before taking the pantry", async (_what, go) => {
    const h = await dinner();
    const { version } = await calendarOf(h.bianca, "house");
    expect((await h.bianca.req("PATCH", `/calendars/${h.cal.id}`, { expectedVersion: version, pantryId: h.pantry.id })).status).toBe(200);
    const res = await whileItWaits(calendar(h), () => go(h), async (tx) => expect(await taken(tx, pantry(h))).toBe(false));
    expect(res.status, JSON.stringify(res.json)).toBe(204);
  });

  it.each<[string, (h: Dinner) => Promise<Answer>, number]>([
    ["the house", (h) => h.bianca.req("DELETE", `/houses/${h.house.id}`), 204],
    ["who leaves", (h) => h.giulia.req("POST", `/houses/${h.house.id}/leave`, {}), 200],
    ["the account of who cooks", (h) => eraseMe(h.giulia), 204],
    ["the account of who wrote the recipe", (h) => eraseMe(h.bianca), 204],
    ["the pantry", (h) => h.bianca.req("DELETE", `/pantries/${h.pantry.id}`), 204],
    ["the recipe", (h) => h.bianca.req("DELETE", `/recipes/${h.pasta.id}`), 204],
  ])("%s goes in the same moment: both end, neither with an error of the server", async (_what, go, status) => {
    for (const cookFirst of [true, false]) {
      const h = await dinner();
      const writes = cookFirst ? [h.cook(h.giulia), go(h)] : [go(h), h.cook(h.giulia)];
      const answers = await Promise.all(writes);
      const [cooked, gone] = cookFirst ? answers : [answers[1]!, answers[0]!];
      expect(gone!.status, JSON.stringify(gone!.json)).toBe(status);
      expect([201, 401, 404, 422], JSON.stringify(cooked!.json)).toContain(cooked!.status);
    }
  });
});

/**
 * Deleting a recipe takes it and then the meals, options and lists that have it. Who puts it there
 * waits for it with none of those rows in hand, and then finds a recipe that is gone.
 */
describe("a recipe deleted while somebody puts it on a meal or a list", () => {
  /** A meal to decide with the soup (Bianca's) and, voted by nobody else, a free text. */
  async function soup() {
    const h = await home();
    const zuppa = await recipe(h.bianca, input("Zuppa di farro", 2, "200 g di farro"), "public");
    const res = await h.bianca.req("POST", `/calendars/${h.cal.id}/meals`, { kind: "undecided", date: TUE, slot: "lunch", options: [{ kind: "recipe", recipeId: zuppa.id }, { kind: "free", text: "Toast" }] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const vote = res.json as Meal;
    return { ...h, zuppa, vote, option: vote.vote!.options[0]!, toast: vote.vote!.options[1]! };
  }
  type Soup = Awaited<ReturnType<typeof soup>>;

  /** `write` runs while the recipe is being deleted: it waits with nothing in hand, then the recipe is gone. */
  async function goes(recipeId: string, write: () => Promise<Answer>): Promise<Answer> {
    return whileItWaits({ table: "recipes", id: recipeId }, write, async (tx) => {
      for (const table of ["meals", "meal_options", "list_recipe_selections"]) {
        const [all] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`);
        expect(await tx.execute(sql`select id from ${sql.identifier(table)} for update skip locked`), table).toHaveLength(all!.n);
      }
      await tx.execute(sql`delete from recipes where id = ${recipeId}`);
    });
  }
  const ok = async (sent: Promise<Answer>, status = 200) => {
    const res = await sent;
    expect(res.status, JSON.stringify(res.json)).toBe(status);
    return res;
  };
  const decision = (h: Soup, optionId: string) => h.giulia.req("POST", `/meals/${h.vote.id}/decision`, { optionId, expectedRound: 1 });
  const spin = (h: Soup) => h.giulia.req("POST", `/meals/${h.vote.id}/wheel/draws`, { expectedRound: 1, expectedDraws: 0, scope: "all" });
  const alternative = (h: Soup, meal: Meal, option: unknown) => () => h.giulia.req("POST", `/meals/${meal.id}/alternatives`, { expectedVersion: meal.version, option });

  /** What each write answers; what it needs first is done before the recipe starts to go. */
  it.each<[string, (h: Soup) => Promise<() => Promise<Answer>>, number, string]>([
    ["a new meal", async (h) => () => h.giulia.req("POST", `/calendars/${h.cal.id}/meals`, { kind: "recipe", date: SAT, slot: "lunch", recipeId: h.zuppa.id }), 404, "NOT_FOUND"],
    ["a new meal to decide", async (h) => () => h.giulia.req("POST", `/calendars/${h.cal.id}/meals`, { kind: "undecided", date: SAT, slot: "lunch", options: [{ kind: "recipe", recipeId: h.zuppa.id }] }), 404, "NOT_FOUND"],
    ["another recipe on a meal, moved too", async (h) => () => h.giulia.req("PATCH", `/meals/${h.dinner.id}`, { expectedVersion: h.dinner.version, recipeId: h.zuppa.id, date: SAT }), 404, "NOT_FOUND"],
    ["a new option", async (h) => () => h.giulia.req("POST", `/meals/${h.meal.id}/options`, { option: { kind: "recipe", recipeId: h.zuppa.id } }), 404, "NOT_FOUND"],
    ["«Proponi un'alternativa» with it", async (h) => alternative(h, h.dinner, { kind: "recipe", recipeId: h.zuppa.id }), 404, "NOT_FOUND"],
    ["«Riproponi»", async (h) => alternative(h, (await ok(decision(h, h.toast.id))).json as Meal, { kind: "again", optionId: h.option.id }), 422, "RECIPE_UNAVAILABLE"],
    ["«Scegli questa»", async (h) => () => decision(h, h.option.id), 422, "RECIPE_UNAVAILABLE"],
    ["«Gira la ruota» with one other option", async (h) => () => spin(h), 409, "VERSION_CONFLICT"],
    ["«Annulla» of a withdrawal", async (h) => {
      await ok(h.bianca.req("DELETE", `/meals/${h.vote.id}/options/${h.option.id}`), 204);
      return () => h.bianca.req("POST", `/meals/${h.vote.id}/options/${h.option.id}/restore`);
    }, 422, "RECIPE_UNAVAILABLE"],
    ["«Copia in…» of a meal to decide", async (h) => () => h.giulia.req("POST", `/meals/${h.vote.id}/copy`, { date: SAT, slot: "lunch" }), 422, "VALIDATION_FAILED"],
    ["«Ho cucinato»", async (h) => () => h.giulia.req("POST", "/cooking-records", { operationId: crypto.randomUUID(), recipeVersionId: h.zuppa.shownVersion.id, servings: 2, feedback: null, note: null, consumption: null }), 404, "NOT_FOUND"],
  ])("%s: the answer of a recipe that is not there", async (_what, before, status, code) => {
    const h = await soup();
    const res = await goes(h.zuppa.id, await before(h));
    expect([res.status, res.json.error?.code], JSON.stringify(res.json)).toEqual([status, code]);
  });

  it("sharing it with the house", async () => {
    const h = await soup();
    const res = await goes(h.zuppa.id, () => h.bianca.req("PUT", `/houses/${h.house.id}/recipe-shares/${h.zuppa.id}`));
    expect([res.status, res.json.code ?? res.json.error?.code]).toEqual([404, "NOT_FOUND"]);
  });

  it("«Copia in…» of a meal with that recipe", async () => {
    const h = await soup();
    const res = await goes(h.pasta.id, () => h.giulia.req("POST", `/meals/${h.dinner.id}/copy`, { date: SAT, slot: "lunch" }));
    expect([res.status, res.json.error?.fieldErrors?.recipeId], JSON.stringify(res.json)).toEqual([422, ["La ricetta non è più disponibile."]]);
  });

  it("«Proponi un'alternativa» to it: the meal is to be decided, and what it was stays by its title", async () => {
    const h = await soup();
    const res = await goes(h.pasta.id, alternative(h, h.dinner, { kind: "free", text: "Risotto" }));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect((res.json as Meal).vote!.options.map((o) => [o.title, o.selectable])).toEqual([[h.dinner.title, false], ["Risotto", true]]);
  });

  it("«Annulla» of the decision that chose it", async () => {
    const h = await soup();
    const chosen = (await ok(decision(h, h.option.id))).json as Meal;
    const res = await goes(h.zuppa.id, () => h.giulia.req("DELETE", `/meals/${h.vote.id}/decision?round=1&decidedVersion=${chosen.version}`));
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect((await mealOf(h.bianca, h.cal.id, h.vote.id)).vote!.options.map((o) => o.selectable)).toEqual([false, true]);
  });

  it("«Gira la ruota»: it is not a slice", async () => {
    const h = await soup();
    await ok(h.giulia.req("POST", `/meals/${h.vote.id}/options`, { option: { kind: "free", text: "Risotto" } }), 201);
    const res = await goes(h.zuppa.id, () => spin(h));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect((res.json as MealWheelDrawResult).draw.entries.map((e) => e.title).sort()).toEqual(["Risotto", "Toast"]);
  });

  /** The soup is ahead with two votes; Toast has one. */
  async function voted() {
    const h = await soup();
    await ok(h.giulia.req("PUT", `/meals/${h.vote.id}/options/${h.option.id}/vote`, { approve: true }));
    return { h, closesAt: Date.parse(h.vote.vote!.closesAt!) };
  }

  it("the vote that closes at its time: the next one wins", async () => {
    const { h, closesAt } = await voted();
    clock = new Date(closesAt + 60_000);
    const res = await goes(h.zuppa.id, () => h.giulia.req("PUT", `/meals/${h.vote.id}/options/${h.toast.id}/vote`, { approve: true }));
    expect([res.status, res.json.error?.code, res.json.error?.details?.meal.title], JSON.stringify(res.json)).toEqual([409, "VOTE_CLOSED", "Toast"]);
  });

  it("a deleted meal that comes back after its time: the next one wins", async () => {
    const { h, closesAt } = await voted();
    clock = new Date(closesAt - 60_000);
    await ok(h.giulia.req("DELETE", `/meals/${h.vote.id}?expectedVersion=${h.vote.version}`), 204);
    clock = new Date(closesAt + 60_000);
    const res = await goes(h.zuppa.id, () => h.giulia.req("POST", `/meals/${h.vote.id}/restore`));
    expect([res.status, res.json.title], JSON.stringify(res.json)).toEqual([200, "Toast"]);
  });

  it("the tie that closes at its time: without the soup nothing is tied, and the other one wins", async () => {
    const h = await soup();
    clock = new Date(Date.parse(h.vote.vote!.closesAt!) + 60_000);
    const res = await goes(h.zuppa.id, () => spin(h));
    expect([res.status, res.json.error?.code, res.json.error?.details?.meal.title, res.json.error?.details?.meal.wheel], JSON.stringify(res.json)).toEqual([409, "VOTE_CLOSED", "Toast", null]);
  });

  /** In a list the recipe stays with its title, like one deleted a moment later. */
  const gone = (list: ShoppingList, title: string) => expect(list.selections.map((x) => [x.title, x.recipeId])).toEqual([[title, null]]);

  it("«Fai la spesa»", async () => {
    const h = await soup();
    const res = await goes(h.pasta.id, () => h.giulia.req("POST", `/calendars/${h.cal.id}/shopping-list`, { from: TUE, to: SAT, pantryId: null, includeListedMealIds: [h.dinner.id] }));
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    gone(res.json as ShoppingList, h.pasta.title);
  });

  it("«Applica», a list by hand and its copy", async () => {
    const h = await soup();
    const w = await withPreview(h.bianca, h.house.id);
    const used = w.list.selections[0]!;
    const applied = await goes(used.recipeId!, w.apply);
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    gone(applied.json as ShoppingList, used.title);

    const byHand = () => h.giulia.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: h.zuppa.shownVersion.id }] });
    const mine = (await ok(byHand(), 201)).json as ShoppingList;
    const other = (await ok(h.giulia.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: h.pasta.shownVersion.id }] }), 201)).json as ShoppingList;
    const copy = await goes(h.pasta.id, () => h.giulia.req("POST", `/shopping-lists/${other.id}/copy`));
    expect(copy.status, JSON.stringify(copy.json)).toBe(201);
    gone(copy.json as ShoppingList, h.pasta.title);
    const made = await goes(h.zuppa.id, byHand);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    gone(made.json as ShoppingList, h.zuppa.title);
    gone(await get(h.giulia, mine.id), h.zuppa.title);
  });
});

describe("somebody taken out of the house while their write waits", () => {
  it.each<[string, (h: Home) => Promise<{ held: Row; write: () => Promise<Answer> }>, SQL]>([
    ["the name of the pantry", async (h) => ({ held: { table: "pantries", id: h.pantry.id }, write: () => h.giulia.req("PATCH", `/pantries/${h.pantry.id}`, { expectedVersion: h.pantry.version, name: "Mia" }) }), sql`select 1 from pantries where name = 'Mia'`],
    ["the pantry", async (h) => {
      const [salt] = await ctx.db.execute<{ id: string }>(sql`select id from ingredients order by id limit 1`);
      return { held: { table: "pantries", id: h.pantry.id }, write: () => h.giulia.req("POST", `/pantries/${h.pantry.id}/lots`, { ingredientId: salt!.id, quantityState: "known", quantity: { value: "7", unit: "g" }, expiresOn: null, note: "di Giulia" }) };
    }, sql`select 1 from pantry_lots where note = 'di Giulia'`],
    ["the list", async (h) => ({ held: { table: "shopping_lists", id: h.list.id }, write: () => h.giulia.req("POST", `/shopping-lists/${h.list.id}/items`, { name: "Sale di Giulia" }) }), sql`select 1 from shopping_items where name = 'Sale di Giulia'`],
    ["the calendar", async (h) => ({ held: { table: "calendars", id: h.cal.id }, write: () => h.giulia.req("DELETE", `/meals/${h.dinner.id}?expectedVersion=${h.dinner.version}`) }), sql`select 1 from meals where deleted_at is not null`],
  ])("%s: 404, and nothing written", async (_what, make, written) => {
    const h = await home();
    const { held, write } = await make(h);
    const res = await whileItWaits(held, write, (tx) => tx.execute(sql`update house_members set state = 'removed', removed_at = now() where principal_id = ${h.giuliaId}`));
    expect(res.status, JSON.stringify(res.json)).toBe(404);
    expect(await ctx.db.execute(written)).toHaveLength(0);
  });
});
