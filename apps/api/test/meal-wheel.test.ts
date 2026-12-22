import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, MealCommentList, MealWheelDrawResult, OptionHistory, RecipeDetail, RecipeInput, WheelScope } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate, zonedHour } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { VOTE_CLOSE_JOB, voteCloseHandler } from "../src/calendar/deadline.ts";
import { runRetention } from "../src/jobs/retention.ts";
import { JobWorker } from "../src/jobs/worker.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Step 4c of docs/algoritmi/calendario-proposte.md §14: the wheel for one meal. Drawn once by the
 * server and the same for everybody, also at the deadline on a tie; «Annulla», the history, the
 * limit, races, export, deletion. The slices are in the domain's vote.test.ts, the access matrix in
 * houses-access.test.ts, a recipe deleted meanwhile and the deadlocks in crossed-writes.test.ts.
 */

let shift = 0;
const now = () => new Date(Date.now() + shift);
/** The clock of the server a minute after the default deadline of the dinner of D. */
const pastDeadline = () => {
  shift = zonedHour(EVE, 20).getTime() + 60_000 - Date.now();
};
const D = addDays(zonedDate(new Date()), 3);
const EVE = addDays(D, -1);

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let worker: JobWorker;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now });
  worker = new JobWorker({ db: ctx.db, handlers: { [VOTE_CLOSE_JOB]: voteCloseHandler({ db: ctx.db, now }) }, now });
});
afterAll(async () => {
  await ctx.dispose();
});
afterEach(() => {
  shift = 0;
});

type Answer = Awaited<ReturnType<Client["req"]>>;
async function ok<T>(res: Promise<Answer>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.json)).toBe(status);
  return r.json as T;
}
const refused = async (res: Promise<Answer>) => {
  const r = await res;
  return [r.status, r.json.error.code];
};

async function house() {
  const bianca = await ctx.account();
  const giulia = await ctx.account();
  const h = await ok<HouseDetail>(bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" }), 201);
  const { token } = await ok<HouseInviteCreated>(bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 }), 201);
  await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" });
  const calendars = (await bianca.req("GET", "/calendars")).json.items as CalendarSummary[];
  return { bianca, giulia, house: h, cal: calendars.find((c) => c.owner.kind === "house")!.id, mine: calendars.find((c) => c.owner.kind === "me")!.id };
}

const free = (text: string) => ({ kind: "free" as const, text });
const undecided = (c: Client, cal: string, options: string[], over: Record<string, unknown> = {}) =>
  ok<Meal>(c.req("POST", `/calendars/${cal}/meals`, { kind: "undecided", date: D, slot: "dinner", options: options.map(free), ...over }), 201);
const optionId = (m: Meal, title: string) => m.vote!.options.find((o) => o.title === title)!.id;
const vote = (c: Client, m: Meal, title: string, approve = true) => c.req("PUT", `/meals/${m.id}/options/${optionId(m, title)}/vote`, { approve });
const withdraw = (c: Client, m: Meal, title: string) => c.req("DELETE", `/meals/${m.id}/options/${optionId(m, title)}`);
const choose = (c: Client, m: Meal, title: string) => c.req("POST", `/meals/${m.id}/decision`, { optionId: optionId(m, title), expectedRound: m.vote!.round });
const spin = (c: Client, m: Meal, scope: WheelScope = "all", headers?: Record<string, string>) =>
  c.req("POST", `/meals/${m.id}/wheel/draws`, { expectedRound: m.vote!.round, expectedDraws: m.wheel?.draws ?? 0, scope }, headers);
const undo = (c: Client, m: Meal) => c.req("DELETE", `/meals/${m.id}/decision?round=${m.decided!.round}&decidedVersion=${m.decided!.decidedVersion}`);
const week = (c: Client, cal: string) => ok<CalendarDays>(c.req("GET", `/calendars/${cal}/days?from=${addDays(D, -10)}&to=${addDays(D, 10)}`));
const read = async (c: Client, cal: string, m: { id: string }) => (await week(c, cal)).days.flatMap((x) => x.meals).find((x) => x.id === m.id)!;
const lines = async (c: Client, m: Meal) => (await ok<MealCommentList>(c.req("GET", `/meals/${m.id}/comments`))).items;
const history = (c: Client, m: Meal) => ok<OptionHistory>(c.req("GET", `/meals/${m.id}/options/history`));
const drawn = async (m: Meal) => (await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from meal_wheel_draws where meal_id = ${m.id}`))[0]!.n;
const chosen = async (m: Meal) => (await ctx.db.execute<{ title: string }>(sql`select title from meal_options where meal_id = ${m.id} and status = 'chosen'`)).map((r) => r.title);
/** A tie between Ramen and Sushi, both Bianca's; Toast has no vote. */
async function tie() {
  const w = await house();
  const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi", "Toast"]);
  return { ...w, m: await ok<Meal>(vote(w.bianca, m, "Toast", false)) };
}

describe("«Gira la ruota» (§6)", () => {
  it("draws among all or only the tied ones, decides the meal and is the same for everybody", async () => {
    for (const [scope, slices] of [["all", ["Ramen", "Sushi", "Toast"]], ["tied", ["Ramen", "Sushi"]]] as const) {
      const w = await tie();
      expect(w.m.wheel).toBeNull();
      const { draw, meal } = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, scope), 201);
      expect(draw).toMatchObject({ seq: 1, round: 1, scope, automatic: false, undone: false, drawnBy: { name: "Giulia", inHouse: true } });
      expect(draw.entries.map((e) => e.title)).toEqual(slices);
      const winner = draw.entries[draw.winnerIndex]!;
      expect(meal).toMatchObject({ id: w.m.id, kind: "free", title: winner.title, version: w.m.version + 1, wheel: { draws: 1, last: draw }, decided: { how: "wheel", by: { name: "Giulia" } } });
      // The meal, the option chosen and the wheel say the same, on every page.
      expect(await chosen(w.m)).toEqual([winner.title]);
      const seen = await read(w.bianca, w.cal, w.m);
      expect(seen).toMatchObject({ title: winner.title, wheel: { draws: 1, last: draw }, discardedCount: 2 });
    }
  });

  it("each option can win, and none is favoured by its votes", async () => {
    const wins = new Map<string, number>();
    const w = await house();
    let m = await undecided(w.bianca, w.mine, ["Ramen", "Sushi"]);
    for (let i = 0; i < 20; i++) {
      const { meal } = await ok<MealWheelDrawResult>(spin(w.bianca, m), 201);
      wins.set(meal.title, (wins.get(meal.title) ?? 0) + 1);
      await ok(undo(w.bianca, meal), 204);
      m = await read(w.bianca, w.mine, m);
    }
    // One of the two never coming out in 20 fair spins happens twice in a million.
    expect([...wins.keys()].sort()).toEqual(["Ramen", "Sushi"]);
  });

  it("is said in the comments, with who spun and among how many", async () => {
    const w = await tie();
    const { meal } = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "tied"), 201);
    expect((await lines(w.bianca, w.m)).at(-1)).toMatchObject({ kind: "decided", author: { name: "Giulia" }, vote: { how: "wheel", title: meal.title, slices: 2 } });
    // A choice by hand has no slices.
    const other = await undecided(w.bianca, w.cal, ["Ramen"], { slot: "lunch" });
    await ok(choose(w.bianca, other, "Ramen"));
    expect((await lines(w.bianca, other)).at(-1)!.vote).toMatchObject({ slices: null });
  });

  it("in one's own calendar turns on all of them, with nobody's name", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.mine, ["Ramen", "Sushi"]);
    expect(await refused(spin(w.bianca, m, "tied"))).toEqual([409, "VERSION_CONFLICT"]);
    const { draw, meal } = await ok<MealWheelDrawResult>(spin(w.bianca, m), 201);
    expect([draw.entries.length, draw.drawnBy, meal.decided!.how]).toEqual([2, null, "wheel"]);
    expect(await refused(spin(w.giulia, m))).toEqual([404, "NOT_FOUND"]);
  });

  it("needs two that can be chosen; a recipe nobody can choose any more is not a slice", async () => {
    const w = await house();
    const own = await ok<RecipeDetail>(w.giulia.req("POST", "/recipes", privateRecipe("Lasagne di Giulia")), 201);
    await ok(w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${own.id}`));
    const m = await undecided(w.giulia, w.cal, [], { options: [{ kind: "recipe", recipeId: own.id }, free("Sushi")] });
    await ok(w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${own.id}`), 204);
    const res = await spin(w.bianca, m);
    expect([res.status, res.json.error.code, res.json.error.message]).toEqual([409, "VERSION_CONFLICT", "Per la ruota servono almeno due opzioni."]);
    expect(res.json.error.details.meal.vote.options.map((o: { selectable: boolean }) => o.selectable)).toEqual([false, true]);
    expect(await drawn(m)).toBe(0);
    await ok(w.bianca.req("POST", `/meals/${m.id}/options`, { option: free("Toast") }), 201);
    const { draw } = await ok<MealWheelDrawResult>(spin(w.bianca, m), 201);
    expect(draw.entries.map((e) => e.title).sort()).toEqual(["Sushi", "Toast"]);
  });

  it("«Solo le pari» with nothing tied any more says it, and draws nothing", async () => {
    const w = await tie();
    await ok(vote(w.giulia, w.m, "Sushi"));
    const res = await spin(w.bianca, w.m, "tied");
    expect([res.status, res.json.error.code, res.json.error.details.meal.vote.options[0].title]).toEqual([409, "VERSION_CONFLICT", "Sushi"]);
    expect(await drawn(w.m)).toBe(0);
  });

  it("like «Scegli questa» works in the days after, and then no more", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"], { closeRule: "manual" });
    const at = (n: number) => {
      shift = zonedHour(addDays(D, n), 12).getTime() - Date.now();
    };
    at(15);
    const late = await refused(spin(w.bianca, m));
    expect(late).toEqual(await refused(choose(w.bianca, m, "Ramen")));
    at(14);
    await ok(spin(w.bianca, m), 201);
  });
});

describe("«Annulla» and the history (§6.4, §7.1)", () => {
  it("reopens the vote as it was; the spin stays, undone, and the next one counts on", async () => {
    const w = await tie();
    const first = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "tied"), 201);
    await ok(undo(w.bianca, first.meal), 204);
    const open = await read(w.bianca, w.cal, w.m);
    expect(open).toMatchObject({ kind: "undecided", discardedCount: 0, wheel: { draws: 1, last: { id: first.draw.id, undone: true } } });
    expect(open.vote!.options.map((o) => [o.title, o.standing])).toEqual([["Ramen", "tied"], ["Sushi", "tied"], ["Toast", "none"]]);
    expect(await history(w.giulia, w.m)).toMatchObject({ rounds: [], currentDraws: [{ id: first.draw.id, undone: true, drawnBy: { name: "Giulia" } }] });

    // Saved on the row too, not only read from the round.
    expect([...(await ctx.db.execute(sql`select undone_at is not null as undone from meal_wheel_draws where meal_id = ${w.m.id}`))]).toEqual([{ undone: true }]);

    // A page still on the first spin is told, and doesn't spin over the «Annulla».
    const stale = await spin(w.giulia, w.m);
    expect([stale.status, stale.json.error.code, stale.json.error.details.draw.undone]).toEqual([409, "VERSION_CONFLICT", true]);
    const second = await ok<MealWheelDrawResult>(spin(w.giulia, open), 201);
    expect(second.draw).toMatchObject({ seq: 2, undone: false });
    const h = await history(w.bianca, w.m);
    expect(h.currentDraws).toEqual([]);
    expect(h.rounds).toMatchObject([{ round: 1, how: "wheel", decidedBy: { name: "Giulia" }, draws: [{ seq: 1, undone: true }, { seq: 2, undone: false }] }]);
  });

  it("reads as undone also when the version of before took the decision back (A.9)", async () => {
    const w = await tie();
    const { meal } = await ok<MealWheelDrawResult>(spin(w.giulia, w.m), 201);
    await ok(undo(w.bianca, meal), 204);
    await ctx.db.execute(sql`update meal_wheel_draws set undone_at = null where meal_id = ${w.m.id}`);
    expect((await read(w.bianca, w.cal, w.m)).wheel!.last.undone).toBe(true);
    await ok(choose(w.bianca, w.m, "Toast"));
    expect((await history(w.bianca, w.m)).rounds[0]!.draws!.map((d) => d.undone)).toEqual([true]);
    expect((await read(w.bianca, w.cal, w.m)).wheel!.last.undone).toBe(true);
  });

  it("an alternative opens a new round and the spin of before stands; a move keeps it, a copy starts without", async () => {
    const w = await tie();
    const { draw, meal } = await ok<MealWheelDrawResult>(spin(w.giulia, w.m), 201);
    const again = await ok<Meal>(w.bianca.req("POST", `/meals/${w.m.id}/alternatives`, { expectedVersion: meal.version, option: free("Pizza") }), 201);
    expect(again).toMatchObject({ kind: "undecided", vote: { round: 2 }, wheel: { draws: 1, last: { id: draw.id, undone: false } } });
    const moved = await ok<Meal>(w.bianca.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: again.version, date: addDays(D, 1) }));
    expect(moved.wheel).toMatchObject({ draws: 1 });
    const copy = await ok<Meal>(w.bianca.req("POST", `/meals/${w.m.id}/copy`, { date: addDays(D, 2), slot: "dinner" }), 201);
    expect(copy.wheel).toBeNull();
    const second = await ok<MealWheelDrawResult>(spin(w.bianca, moved), 201);
    expect(second.draw).toMatchObject({ seq: 2, round: 2 });
    expect((await history(w.bianca, w.m)).rounds.map((r) => [r.round, r.draws!.map((d) => d.seq)])).toEqual([[2, [2]], [1, [1]]]);
  });

  it("twenty spins for a meal, then one decides by hand, also at the deadline", async () => {
    const w = await house();
    let m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"]);
    for (let i = 0; i < 20; i++) {
      const { meal } = await ok<MealWheelDrawResult>(spin(w.bianca, m), 201);
      await ok(undo(w.bianca, meal), 204);
      m = await read(w.bianca, w.cal, m);
    }
    expect(m.wheel!.draws).toBe(20);
    const res = await spin(w.giulia, m);
    expect([res.status, res.json.error.code, res.json.error.message]).toEqual([409, "WHEEL_LIMIT", "Basta ruota per questo pasto: sceglietene una."]);
    pastDeadline();
    await worker.drain();
    expect(await read(w.bianca, w.cal, m)).toMatchObject({ kind: "undecided", vote: { closeRule: "manual" }, wheel: { draws: 20 } });
    expect((await lines(w.bianca, m)).at(-1)).toMatchObject({ kind: "vote_unresolved", vote: { reason: "tie" } });
    await ok(choose(w.giulia, m, "Sushi"));
  });
});

describe("the deadline on a tie (§5.5)", () => {
  it("turns the wheel by itself among the tied ones, once, and says so with nobody's name", async () => {
    const w = await tie();
    pastDeadline();
    await ctx.db.execute(sql`insert into jobs (type, payload, run_at) select type, payload, run_at from jobs where type = ${VOTE_CLOSE_JOB} and payload->>'mealId' = ${w.m.id}`);
    expect(await worker.drain()).toBeGreaterThanOrEqual(2);
    const done = await read(w.giulia, w.cal, w.m);
    expect(done).toMatchObject({ kind: "free", decided: { how: "deadline_wheel", by: null }, wheel: { draws: 1, last: { scope: "tied", automatic: true, drawnBy: null, undone: false } } });
    const { last } = done.wheel!;
    expect(last.entries.map((e) => e.title)).toEqual(["Ramen", "Sushi"]);
    expect(done.title).toBe(last.entries[last.winnerIndex]!.title);
    expect((await lines(w.giulia, w.m)).filter((c) => c.kind === "decided")).toMatchObject([{ author: { name: null }, vote: { how: "deadline_wheel", title: done.title, slices: 2 } }]);
    expect((await history(w.giulia, w.m)).rounds[0]).toMatchObject({ how: "deadline_wheel", decidedBy: null });
    // Anyone takes it back; past its time it is by hand, and the wheel can be spun again.
    await ok(undo(w.giulia, done), 204);
    const open = await read(w.giulia, w.cal, w.m);
    expect(open).toMatchObject({ kind: "undecided", vote: { closeRule: "manual", open: true }, wheel: { last: { undone: true } } });
    await ok(spin(w.bianca, open, "tied"), 201);
  });

  it("without the job, whoever spins a second later gets the draw of the deadline", async () => {
    const w = await tie();
    pastDeadline();
    const res = await spin(w.giulia, w.m);
    expect([res.status, res.json.error.code, res.json.error.message]).toEqual([409, "VERSION_CONFLICT", "La ruota è appena stata girata: ecco il risultato."]);
    const { draw, meal } = res.json.error.details as MealWheelDrawResult;
    expect([draw.automatic, meal.title]).toEqual([true, draw.entries[draw.winnerIndex]!.title]);
    expect(await drawn(w.m)).toBe(1);
  });
});

describe("at the same time (§8)", () => {
  it("two spins are one draw, and the second gets the result of the first", async () => {
    for (let i = 0; i < 4; i++) {
      const w = await tie();
      const both = await Promise.all([spin(w.bianca, w.m), spin(w.giulia, w.m, "tied")]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
      const won = both.find((r) => r.status === 201)!.json as MealWheelDrawResult;
      const lost = both.find((r) => r.status === 409)!.json.error;
      expect([lost.code, lost.details.draw]).toEqual(["VERSION_CONFLICT", won.draw]);
      expect(await drawn(w.m)).toBe(1);
      expect(await chosen(w.m)).toEqual([won.meal.title]);
      expect((await lines(w.bianca, w.m)).filter((c) => c.kind === "decided")).toHaveLength(1);
    }
  });

  it("the same request again gives the same draw", async () => {
    const w = await tie();
    const key = { "idempotency-key": "gira-una-volta" };
    const first = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "all", key), 201);
    const again = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "all", key), 201);
    expect(again.draw).toEqual(first.draw);
    expect(await drawn(w.m)).toBe(1);
  });

  it("the same request again, after someone took the decision back, says how things are now", async () => {
    const w = await tie();
    const key = { "idempotency-key": "gira-e-annulla" };
    const first = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "all", key), 201);
    await ok(undo(w.bianca, first.meal), 204);
    const undone = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "all", key), 201);
    expect(undone.draw).toEqual({ ...first.draw, undone: true });
    expect(undone.meal).toMatchObject({ kind: "undecided", decided: null, wheel: { draws: 1, last: { undone: true } } });
    expect(await drawn(w.m)).toBe(1);
    // Spun again by the other: the draw is still the one asked for, the meal the one of now.
    const second = await ok<MealWheelDrawResult>(spin(w.bianca, undone.meal), 201);
    const later = await ok<MealWheelDrawResult>(spin(w.giulia, w.m, "all", key), 201);
    expect([later.draw.id, later.draw.undone]).toEqual([first.draw.id, true]);
    expect([later.meal.title, later.meal.wheel!.last.id]).toEqual([second.meal.title, second.draw.id]);
    expect(await drawn(w.m)).toBe(2);
  });

  it("a choice by hand and a spin: one of the two, and the other is told what", async () => {
    for (let i = 0; i < 4; i++) {
      const w = await tie();
      const [spun, chose] = await Promise.all([spin(w.giulia, w.m), choose(w.bianca, w.m, "Toast")]);
      const [title] = await chosen(w.m);
      if (chose.status === 200) {
        expect([spun.status, spun.json.error.code, spun.json.error.message]).toEqual([409, "VOTE_CLOSED", "Bianca ha appena scelto: Toast."]);
        expect(await drawn(w.m)).toBe(0);
      } else {
        expect(spun.status).toBe(201);
        expect([chose.json.error.code, chose.json.error.message]).toEqual(["VOTE_CLOSED", `Ha appena deciso la ruota: ${title}.`]);
      }
    }
  });

  it("a vote that breaks the tie and a spin of the tied ones: never a vote after, never a slice that isn't tied", async () => {
    for (let i = 0; i < 4; i++) {
      const w = await tie();
      const [spun, voted] = await Promise.all([spin(w.bianca, w.m, "tied"), vote(w.giulia, w.m, "Sushi")]);
      expect([spun.status, voted.status].sort()).toEqual(spun.status === 201 ? [201, 409] : [200, 409]);
      if (spun.status === 201) expect(voted.json.error.code).toBe("VOTE_CLOSED");
      expect(await drawn(w.m)).toBe(spun.status === 201 ? 1 : 0);
    }
  });

  it("the deadline and a spin: one draw, the one of the deadline", async () => {
    for (let i = 0; i < 4; i++) {
      shift = 0;
      const w = await tie();
      pastDeadline();
      const [spun] = await Promise.all([spin(w.giulia, w.m), worker.drain()]);
      expect([spun.status, spun.json.error.details.draw.automatic]).toEqual([409, true]);
      expect(await drawn(w.m)).toBe(1);
      expect((await lines(w.bianca, w.m)).filter((c) => c.kind === "decided")).toHaveLength(1);
    }
  });

  it("an option withdrawn is never a slice", async () => {
    for (let i = 0; i < 4; i++) {
      const w = await tie();
      const [spun, gone] = await Promise.all([spin(w.giulia, w.m), withdraw(w.bianca, w.m, "Ramen")]);
      const { draw } = await ok<MealWheelDrawResult>(Promise.resolve(spun), 201);
      expect(gone.status === 204 ? 2 : 3).toBe(draw.entries.length);
      expect(draw.entries.some((e) => e.title === "Ramen")).toBe(gone.status !== 204);
    }
  });
});

/**
 * Sharing a recipe takes no lock of the calendar: whatever a transaction reads twice may differ. The
 * recipe is not shared any more only for the `gap`-th query of the next transaction. Gives how many
 * queries it made.
 */
function unsharedDuring(gap: number, house: string, recipe: string) {
  const share = sql`insert into house_recipe_shares select * from held_share where house_id = ${house} and recipe_id = ${recipe} on conflict do nothing`;
  const real = ctx.db.transaction.bind(ctx.db);
  let queries = 0;
  const spy = vi.spyOn(ctx.db, "transaction").mockImplementationOnce((run, config) =>
    real(async (tx) => {
      const { session } = tx._ as unknown as { session: { prepareQuery: (...a: unknown[]) => { execute: (...a: unknown[]) => Promise<unknown> } } };
      const prepare = session.prepareQuery.bind(session);
      session.prepareQuery = (...a) => {
        const query = prepare(...a);
        const execute = query.execute.bind(query);
        query.execute = async (...x) => {
          const hidden = ++queries === gap;
          if (hidden) await ctx.db.execute(sql`delete from house_recipe_shares where house_id = ${house} and recipe_id = ${recipe}`);
          try {
            return await execute(...x);
          } finally {
            if (hidden) await ctx.db.execute(share);
          }
        };
        return query;
      };
      return run(tx);
    }, config),
  );
  return { queries: () => queries, end: () => spy.mockRestore() };
}

describe("a recipe not shared for an instant, while the wheel turns", () => {
  /** A tie between a recipe of Giulia's, private and shared with the house, and Sushi. */
  async function sharedTie() {
    const w = await house();
    const own = await ok<RecipeDetail>(w.giulia.req("POST", "/recipes", privateRecipe("Lasagne di Giulia")), 201);
    await ok(w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${own.id}`));
    await ctx.db.execute(sql`insert into held_share select * from house_recipe_shares where recipe_id = ${own.id}`);
    const m = await undecided(w.giulia, w.cal, [], { options: [{ kind: "recipe", recipeId: own.id }, free("Sushi")] });
    return { ...w, m, recipe: own.id };
  }
  beforeAll(async () => {
    await ctx.db.execute(sql`create table held_share as select * from house_recipe_shares where false`);
  });
  /** What must hold whatever was read when: the week opens, and a draw has two slices with their titles. */
  async function sound(c: Client, cal: string, m: Meal, gap: number) {
    const after = await read(c, cal, m);
    // Seen without the recipe from the start, Sushi was alone and there was no tie.
    if (!after.wheel && after.decided) expect([after.title, after.decided.how], `query ${gap}`).toEqual(["Sushi", "deadline"]);
    if (after.wheel) expect(after.wheel.last.entries.map((e) => e.title), `query ${gap}`).toEqual(["Lasagne di Giulia", "Sushi"]);
    return after;
  }

  it("by hand: a draw whose slices all have a title, or no draw at all", async () => {
    let gap = 0;
    for (let more = true; more; ) {
      shift = 0;
      const { bianca, cal, house: h, m, recipe } = await sharedTie();
      const during = unsharedDuring(++gap, h.id, recipe);
      const res = await spin(bianca, m);
      during.end();
      expect([201, 409, 422], `query ${gap}: ${JSON.stringify(res.json)}`).toContain(res.status);
      const after = await sound(bianca, cal, m, gap);
      expect(after.wheel !== null).toBe(res.status === 201);
      more = gap < during.queries();
    }
    expect(gap).toBeGreaterThan(10);
  }, 60_000);

  it("at the deadline: the same, and a closing that failed is done by the next one", async () => {
    let gap = 0;
    for (let more = true; more; ) {
      shift = 0;
      const { bianca, cal, house: h, m, recipe } = await sharedTie();
      pastDeadline();
      const during = unsharedDuring(++gap, h.id, recipe);
      const [job] = await ctx.db.execute<{ payload: unknown }>(sql`select payload from jobs where type = ${VOTE_CLOSE_JOB} and payload->>'mealId' = ${m.id}`);
      const close = () => voteCloseHandler({ db: ctx.db, now }).run(job as never, undefined as never);
      const failed = await close().then(() => null, (err: Error) => err.message);
      during.end();
      // Nothing to turn on would mean that the tie was read twice, and differently.
      if (failed) expect(failed, `query ${gap}`).not.toMatch(/nothing to spin/);
      expect((await sound(bianca, cal, m, gap)).kind === "undecided", `query ${gap}`).toBe(failed !== null);
      if (failed) {
        await close();
        expect((await sound(bianca, cal, m, gap)).decided?.how).toBe("deadline_wheel");
      }
      more = gap < during.queries();
    }
    expect(gap).toBeGreaterThan(10);
  }, 60_000);
});

describe("export, deletion, cleanup (§11)", () => {
  it("keeps no name in a draw, and loses who spun with the account; the result stays", async () => {
    const w = await tie();
    const { draw, meal } = await ok<MealWheelDrawResult>(spin(w.giulia, w.m), 201);
    const [stored] = await ctx.db.execute<{ row: string }>(sql`select row_to_json(d)::text as row from meal_wheel_draws d where meal_id = ${w.m.id}`);
    expect(stored!.row).not.toMatch(/Giulia|Bianca/);
    await ok(w.giulia.req("DELETE", "/me/data", { confirm: true }), 204);
    const after = await read(w.bianca, w.cal, w.m);
    expect(after).toMatchObject({ title: meal.title, decided: { how: "wheel", by: { name: null } }, wheel: { draws: 1, last: { ...draw, drawnBy: { name: null, inHouse: false } } } });
  });

  it("exports the spins of one's own calendar with the titles of then, not those of the house", async () => {
    const w = await tie();
    await ok(spin(w.bianca, w.m), 201);
    const m = await undecided(w.bianca, w.mine, ["Pane", "Pizza"]);
    const { meal } = await ok<MealWheelDrawResult>(spin(w.bianca, m), 201);
    const exp = (await w.bianca.req("GET", "/me/export")).json;
    const { wheelDraws } = exp.calendar as { wheelDraws: unknown[] };
    expect(wheelDraws).toEqual([{ date: D, slot: "dinner", round: 1, options: ["Pane", "Pizza"], winner: meal.title, undone: false, createdAt: expect.any(String) }]);
    // Taken back by the version of before, which leaves the row as it is (A.9), and spun again.
    await ok(undo(w.bianca, meal), 204);
    await ctx.db.execute(sql`update meal_wheel_draws set undone_at = null where meal_id = ${m.id}`);
    const undone = async () => ((await w.bianca.req("GET", "/me/export")).json.calendar.wheelDraws as { undone: boolean }[]).map((d) => d.undone);
    expect(await undone()).toEqual([true]);
    await ok(spin(w.bianca, await read(w.bianca, w.mine, m)), 201);
    expect(await undone()).toEqual([true, false]);
  });

  it("goes with its meal, and with the personal calendar of who goes", async () => {
    const w = await tie();
    const { meal } = await ok<MealWheelDrawResult>(spin(w.bianca, w.m), 201);
    const own = await undecided(w.bianca, w.mine, ["Pane", "Pizza"]);
    await ok(spin(w.bianca, own), 201);
    await ok(w.bianca.req("DELETE", `/meals/${w.m.id}?expectedVersion=${meal.version}`), 204);
    await runRetention(ctx.db, ctx.config, new Date(Date.now() + 40 * 24 * 60 * 60_000));
    expect(await drawn(w.m)).toBe(0);
    expect(await drawn(own)).toBe(1);
    await ok(w.bianca.req("DELETE", "/me/data", { confirm: true }), 204);
    expect(await drawn(own)).toBe(0);
  });
});

function privateRecipe(title: string): RecipeInput {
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
