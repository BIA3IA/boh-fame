import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, HouseSummary, Meal, MealCommentList, OptionHistory, OptionResult, RecipeDetail, RecipeInput } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate, zonedHour } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sweepVoteDeadlines, VOTE_CLOSE_JOB, voteCloseHandler } from "../src/calendar/deadline.ts";
import { runRetention } from "../src/jobs/retention.ts";
import { JobWorker } from "../src/jobs/worker.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Step 4b of docs/algoritmi/calendario-proposte.md §14: «Mi va» and the deadline. Who counts, the
 * vote of who proposes, the job that closes once, the write that finds the time already past,
 * ties and no votes, moves, «Annulla», the sweep after a restart, races, export and deletion. The
 * pure rules (order, hours in Rome, defaults) are in the domain's vote.test.ts, the access matrix
 * in houses-access.test.ts.
 */

let shift = 0;
const now = () => new Date(Date.now() + shift);
/** The clock of the server at that hour of that day in Rome; only forward from the real one. */
const clockAt = (date: string, hour: number, minutes = 0) => {
  shift = zonedHour(date, hour).getTime() + minutes * 60_000 - Date.now();
};
const day = (n: number) => addDays(zonedDate(new Date()), n);
/** Dinner of a day whose evening before is always ahead. */
const D = day(3);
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

async function house() {
  const bianca = await ctx.account();
  const giulia = await ctx.account();
  const anna = await ctx.account();
  const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
  await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" });
  await anna.req("POST", "/houses/join", { token, displayName: "Anna" });
  const calendars = (await bianca.req("GET", "/calendars")).json.items as CalendarSummary[];
  return { bianca, giulia, anna, house: h, cal: calendars.find((c) => c.owner.kind === "house")!.id, mine: calendars.find((c) => c.owner.kind === "me")!.id };
}

const free = (text: string) => ({ kind: "free" as const, text });
async function ok<T>(res: Promise<{ status: number; json: unknown }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.json)).toBe(status);
  return r.json as T;
}
const refused = async (res: Promise<{ status: number; json: { error: { code: string } } }>) => {
  const r = await res;
  return [r.status, r.json.error.code];
};
const undecided = (c: Client, cal: string, options: string[] = [], over: Record<string, unknown> = {}) =>
  ok<Meal>(c.req("POST", `/calendars/${cal}/meals`, { kind: "undecided", date: D, slot: "dinner", options: options.map(free), ...over }), 201);
const propose = (c: Client, m: Meal, option: unknown) => c.req("POST", `/meals/${m.id}/options`, { option });
const optionId = (m: Meal, title: string) => m.vote!.options.find((o) => o.title === title)!.id;
const vote = (c: Client, m: Meal, title: string, approve = true) => c.req("PUT", `/meals/${m.id}/options/${optionId(m, title)}/vote`, { approve });
const choose = (c: Client, m: Meal, title: string) => c.req("POST", `/meals/${m.id}/decision`, { optionId: optionId(m, title), expectedRound: m.vote!.round });
const undo = (c: Client, m: Meal) => c.req("DELETE", `/meals/${m.id}/decision?round=${m.decided!.round}&decidedVersion=${m.decided!.decidedVersion}`);
const week = (c: Client, cal: string, on = D) => ok<CalendarDays>(c.req("GET", `/calendars/${cal}/days?from=${addDays(on, -10)}&to=${addDays(on, 10)}`));
const read = async (c: Client, cal: string, m: Meal) => (await week(c, cal)).days.flatMap((x) => x.meals).find((x) => x.id === m.id)!;
const lines = async (c: Client, m: Meal) => (await ok<MealCommentList>(c.req("GET", `/meals/${m.id}/comments`))).items;
const board = (m: Meal) => m.vote!.options.map((o) => [o.title, o.votes!.count, o.standing]);
/** Bianca proposes Ramen and Sushi (and votes both), then takes back the vote on Sushi: Ramen 1, Sushi 0. */
async function ramenAhead() {
  const w = await house();
  const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"]);
  await ok(vote(w.bianca, m, "Sushi", false));
  return { ...w, m };
}

describe("«Mi va» (§5.1–§5.4)", () => {
  it("is a value: twice is once, the last one wins, and the meal's version never moves", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"]);
    expect(board(m)).toEqual([["Ramen", 1, "tied"], ["Sushi", 1, "tied"]]);
    await ok(vote(w.giulia, m, "Sushi"));
    const seen = await ok<Meal>(vote(w.giulia, m, "Sushi"));
    expect(board(seen)).toEqual([["Sushi", 2, "leading"], ["Ramen", 1, "none"]]);
    expect(seen.vote!.options[0]!.votes).toEqual({
      count: 2,
      mine: true,
      voters: [{ name: "Bianca", inHouse: true, me: false, proposer: true, counts: true }, { name: "Giulia", inHouse: true, me: true, proposer: false, counts: true }],
    });
    expect(seen.version).toBe(m.version);
    expect(board(await ok<Meal>(vote(w.giulia, m, "Sushi", false)))).toEqual([["Ramen", 1, "tied"], ["Sushi", 1, "tied"]]);
    expect(board(await ok<Meal>(vote(w.giulia, m, "Sushi", false)))).toEqual([["Ramen", 1, "tied"], ["Sushi", 1, "tied"]]);
    // No line in the comments for a vote (§9.5).
    expect((await lines(w.giulia, m)).map((c) => c.kind)).toEqual(["meal_undecided", "option_added", "option_added"]);
  });

  it("counts who is at the table: away it stays with the name, back it counts, out of the house it doesn't", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen"]);
    await ok(propose(w.giulia, m, free("Sushi")), 201);
    const away = await ok<Meal>(w.giulia.req("PUT", `/meals/${m.id}/table/me`, { present: false }));
    expect(board(away)).toEqual([["Ramen", 1, "leading"], ["Sushi", 0, "none"]]);
    expect(away.vote!.options[1]!.votes!.voters).toEqual([{ name: "Giulia", inHouse: true, me: true, proposer: true, counts: false }]);
    // Away one may vote, and isn't told to.
    await ok(vote(w.giulia, away, "Sushi", false));
    expect((await read(w.giulia, w.cal, m)).vote!.awaitingMyVote).toBe(false);
    await ok(vote(w.giulia, away, "Sushi"));
    expect(board(await ok<Meal>(w.giulia.req("PUT", `/meals/${m.id}/table/me`, { present: true })))).toEqual([["Ramen", 1, "tied"], ["Sushi", 1, "tied"]]);
    await ok(w.giulia.req("POST", `/houses/${w.house.id}/leave`, {}));
    const left = await read(w.bianca, w.cal, m);
    expect(board(left)).toEqual([["Ramen", 1, "leading"], ["Sushi", 0, "none"]]);
    expect(left.vote!.options[1]!.votes!.voters).toEqual([{ name: "Giulia", inHouse: false, me: false, proposer: true, counts: false }]);
  });

  it("«Da votare» until one says «Mi va» on something; an empty meal waits for nobody", async () => {
    const w = await house();
    expect((await undecided(w.bianca, w.cal, [], { slot: "lunch" })).vote!.awaitingMyVote).toBe(false);
    const m = await undecided(w.bianca, w.cal, ["Ramen"]);
    expect(m.vote!.awaitingMyVote).toBe(false);
    expect((await read(w.giulia, w.cal, m)).vote!.awaitingMyVote).toBe(true);
    // In «Mie» the house meal says it too (§9.6).
    const hers = ((await w.giulia.req("GET", "/calendars")).json.items as CalendarSummary[]).find((c) => c.owner.kind === "me")!.id;
    expect(await read(w.giulia, hers, m)).toMatchObject({ readOnly: true, vote: { awaitingMyVote: true } });
    expect((await ok<Meal>(vote(w.giulia, m, "Ramen"))).vote!.awaitingMyVote).toBe(false);
  });

  it("in one's own calendar there are neither votes nor a deadline", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.mine, ["Ramen"]);
    expect(m.vote).toMatchObject({ closeRule: null, closesAt: null, closing: false, awaitingMyVote: false, options: [{ votes: null, standing: "none" }] });
    expect(await refused(vote(w.bianca, m, "Ramen"))).toEqual([404, "NOT_FOUND"]);
    expect(await refused(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, closeRule: "manual" }))).toEqual([422, "VALIDATION_FAILED"]);
    expect(await refused(w.bianca.req("POST", `/calendars/${w.mine}/meals`, { kind: "undecided", date: D, slot: "lunch", closeRule: "manual" }))).toEqual([422, "VALIDATION_FAILED"]);
    const chosen = await ok<Meal>(choose(w.bianca, m, "Ramen"));
    expect(chosen.decided).toMatchObject({ how: "chosen", tally: null });
  });

  it("proposing is voting: a duplicate gets the vote, an alternative two, a copy none, «Riproponi» one", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen"]);
    const same = await ok<OptionResult>(propose(w.giulia, m, free("ramen!")), 200);
    expect([same.created, same.meal.vote!.options[0]!.votes!.count]).toEqual([false, 2]);
    const copy = await ok<Meal>(w.anna.req("POST", `/meals/${m.id}/copy`, { date: addDays(D, 1), slot: "dinner" }), 201);
    expect(board(copy)).toEqual([["Ramen", 0, "none"]]);
    expect(copy.vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(D, 20).toISOString() });

    // Giulia had put the dinner: her vote stays on it, Anna's is on the alternative; at a tie what was there is ahead.
    const dinner = await ok<Meal>(w.giulia.req("POST", `/calendars/${w.cal}/meals`, { kind: "free", date: D, slot: "lunch", text: "Zuppa" }), 201);
    const open = await ok<Meal>(w.anna.req("POST", `/meals/${dinner.id}/alternatives`, { expectedVersion: dinner.version, option: free("Pizza"), closeRule: "manual" }), 201);
    expect(board(open)).toEqual([["Zuppa", 1, "leading"], ["Pizza", 1, "none"]]);
    expect(open.vote!.options.map((o) => o.votes!.voters.map((v) => v.name))).toEqual([["Giulia"], ["Anna"]]);
    expect(open.vote).toMatchObject({ closeRule: "manual", closesAt: null });
    const decided = await ok<Meal>(choose(w.anna, open, "Zuppa"));
    // Who had put it and proposes the alternative votes only for the new one.
    const second = await ok<Meal>(w.giulia.req("POST", `/meals/${dinner.id}/alternatives`, { expectedVersion: decided.version, option: { kind: "again", optionId: optionId(open, "Pizza") } }), 201);
    expect(board(second)).toEqual([["Pizza", 1, "leading"], ["Zuppa", 0, "none"]]);
  });

  it("refuses a vote on a decided meal, an option gone, and after the day of the meal", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"], { closeRule: "manual" });
    await ok(w.bianca.req("DELETE", `/meals/${m.id}/options/${optionId(m, "Sushi")}`), 204);
    expect(await refused(vote(w.giulia, m, "Sushi"))).toEqual([409, "VERSION_CONFLICT"]);
    const other = await undecided(w.bianca, w.cal, ["Ramen"], { slot: "lunch" });
    expect(await refused(w.giulia.req("PUT", `/meals/${m.id}/options/${optionId(other, "Ramen")}/vote`, { approve: true }))).toEqual([404, "NOT_FOUND"]);
    expect((await w.giulia.req("PUT", `/meals/${m.id}/options/${optionId(m, "Ramen")}/vote`, {})).status).toBe(422);
    await ok(choose(w.bianca, other, "Ramen"));
    expect(await refused(vote(w.giulia, other, "Ramen"))).toEqual([409, "VOTE_CLOSED"]);
    clockAt(addDays(D, 1), 0, 1);
    const late = await vote(w.giulia, m, "Ramen");
    expect([late.status, late.json.error.message]).toEqual([409, "Il giorno è passato: non si vota più. Scegliete cosa avete mangiato."]);
    expect((await read(w.giulia, w.cal, m)).vote).toMatchObject({ open: false, awaitingMyVote: false });
    // Still to be chosen, for what was really eaten.
    expect(await ok<Meal>(choose(w.giulia, m, "Ramen"))).toMatchObject({ title: "Ramen", decided: { how: "vote", tally: { votes: 1, members: 3 } } });
  });
});

describe("deciding with votes (§5.5)", () => {
  it("the one ahead is «col voto», any other is a choice; the numbers stay the ones of then", async () => {
    const w = await ramenAhead();
    const voted = await ok<Meal>(choose(w.giulia, w.m, "Ramen"));
    expect(voted.decided).toMatchObject({ how: "vote", by: { name: "Giulia" }, tally: { votes: 1, members: 3 } });
    expect((await lines(w.anna, w.m)).at(-1)!.vote).toMatchObject({ how: "vote", votes: 1, tableMembers: 3 });
    // Someone away later doesn't change what was counted.
    await ok(w.bianca.req("PUT", `/meals/${w.m.id}/table/me`, { present: false }));
    expect((await read(w.anna, w.cal, w.m)).decided).toMatchObject({ tally: { votes: 1, members: 3 } });
    await ok(undo(w.giulia, voted), 204);
    const against = await ok<Meal>(choose(w.giulia, w.m, "Sushi"));
    expect(against.decided).toMatchObject({ how: "chosen", tally: { votes: 0, members: 2 } });
    const h = await ok<OptionHistory>(w.anna.req("GET", `/meals/${w.m.id}/options/history`));
    expect(h.rounds[0]!.options.map((o) => [o.title, o.voters])).toEqual([["Ramen", [{ name: "Bianca", inHouse: true }]], ["Sushi", []]]);
  });

  it("«Annulla» gives back votes, people and a deadline still ahead; one already past becomes by hand", async () => {
    const w = await ramenAhead();
    const decided = await ok<Meal>(choose(w.giulia, w.m, "Ramen"));
    await ok(undo(w.bianca, decided), 204);
    const back = await read(w.bianca, w.cal, w.m);
    expect(back.vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(EVE, 20).toISOString() });
    expect(board(back)).toEqual([["Ramen", 1, "leading"], ["Sushi", 0, "none"]]);
    expect(back).toMatchObject({ servings: 3, followTable: true });
    // Chosen a moment before the time, taken back a moment after.
    clockAt(EVE, 19, 58);
    const late = await ok<Meal>(choose(w.giulia, back, "Ramen"));
    clockAt(EVE, 20, 3);
    expect(await worker.drain()).toBeGreaterThanOrEqual(1);
    await ok(undo(w.giulia, late), 204);
    expect((await read(w.bianca, w.cal, w.m)).vote).toMatchObject({ closeRule: "manual", closesAt: null, open: true, closing: false });
    await sweepVoteDeadlines(ctx.db, now());
    await worker.drain();
    expect((await read(w.bianca, w.cal, w.m)).kind).toBe("undecided");
  });
});

describe("the deadline (§5.5, A.4)", () => {
  it("closes once, by itself, with the one ahead: nobody's name, the votes in the comments", async () => {
    const w = await ramenAhead();
    await ok(vote(w.giulia, w.m, "Ramen"));
    clockAt(EVE, 19, 59);
    await worker.drain();
    expect((await read(w.bianca, w.cal, w.m)).kind).toBe("undecided");
    clockAt(EVE, 20);
    // Reading never closes: it says it is about to.
    const closing = await read(w.anna, w.cal, w.m);
    expect(closing.vote).toMatchObject({ closing: true, open: false, awaitingMyVote: false });
    expect(closing.vote!.options.some((o) => o.canWithdraw || o.canRemove)).toBe(false);
    expect((await read(w.anna, w.cal, w.m)).kind).toBe("undecided");
    await ctx.db.execute(sql`insert into jobs (type, payload, run_at) select type, payload, run_at from jobs where type = ${VOTE_CLOSE_JOB} and payload->>'mealId' = ${w.m.id}`);
    expect(await worker.drain()).toBeGreaterThanOrEqual(2);
    const done = await read(w.bianca, w.cal, w.m);
    expect(done).toMatchObject({ id: w.m.id, kind: "free", title: "Ramen", version: w.m.version + 1, discardedCount: 1, decided: { how: "deadline", by: null, tally: { votes: 2, members: 3 } } });
    const said = (await lines(w.giulia, w.m)).filter((c) => c.kind === "decided");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ unread: true, vote: { how: "deadline", title: "Ramen", votes: 2, tableMembers: 3 } });
    // Anyone may take it back for ten minutes.
    await ok(undo(w.anna, done), 204);
    expect((await read(w.bianca, w.cal, w.m)).vote).toMatchObject({ closeRule: "manual" });
  });

  it("without the job, whoever writes a second later finds it decided, and it stays decided", async () => {
    const attempts: Array<[string, (w: Awaited<ReturnType<typeof ramenAhead>>) => Promise<{ status: number; json: { error: { code: string } } }>, string]> = [
      ["vote", (w) => vote(w.giulia, w.m, "Sushi"), "VOTE_CLOSED"],
      ["propose", (w) => propose(w.giulia, w.m, free("Pizza")), "VOTE_CLOSED"],
      ["withdraw", (w) => w.bianca.req("DELETE", `/meals/${w.m.id}/options/${optionId(w.m, "Ramen")}`), "VOTE_CLOSED"],
      ["choose", (w) => choose(w.giulia, w.m, "Sushi"), "VOTE_CLOSED"],
      ["move", (w) => w.giulia.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: w.m.version, date: addDays(D, 1) }), "VERSION_CONFLICT"],
    ];
    for (const [what, write, code] of attempts) {
      shift = 0;
      const w = await ramenAhead();
      clockAt(EVE, 20, 1);
      expect([what, ...(await refused(write(w)))]).toEqual([what, 409, code]);
      expect([what, await read(w.anna, w.cal, w.m)]).toMatchObject([what, { kind: "free", title: "Ramen", decided: { how: "deadline", by: null } }]);
    }
  });

  it("someone who can't see the meal closes nothing", async () => {
    const w = await ramenAhead();
    const stranger = await ctx.account();
    clockAt(EVE, 20, 1);
    expect(await refused(vote(stranger, w.m, "Ramen"))).toEqual([404, "NOT_FOUND"]);
    expect((await read(w.anna, w.cal, w.m)).vote).toMatchObject({ closing: true });
  });

  it("a tie, no vote that counts, or nothing left to choose: it stays to be decided, by hand, and says why", async () => {
    const w = await house();
    const close = async (m: Meal) => {
      clockAt(EVE, 20, 1);
      await worker.drain();
      const after = await read(w.bianca, w.cal, m);
      const last = (await lines(w.bianca, m)).at(-1)!;
      shift = 0;
      expect(after).toMatchObject({ kind: "undecided", vote: { closeRule: "manual", closesAt: null, closing: false, open: true } });
      expect(last).toMatchObject({ kind: "vote_unresolved", author: { name: null, me: false } });
      return last.vote;
    };
    expect(await close(await undecided(w.bianca, w.cal, ["Ramen", "Sushi"]))).toMatchObject({ reason: "tie" });
    const nobody = await undecided(w.bianca, w.cal, ["Ramen"], { slot: "lunch" });
    await ok(w.bianca.req("PUT", `/meals/${nobody.id}/table/me`, { present: false }));
    expect(await close(nobody)).toMatchObject({ reason: "no_votes" });
    // A recipe shared with the house, voted, and then taken back.
    const own = await ok<RecipeDetail>(w.giulia.req("POST", "/recipes", privateRecipe("Lasagne di Giulia")), 201);
    await ok(w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${own.id}`));
    const gone = await ok<Meal>(w.giulia.req("POST", `/calendars/${w.cal}/meals`, { kind: "undecided", date: D, slot: "snack", options: [{ kind: "recipe", recipeId: own.id }] }), 201);
    await ok(w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${own.id}`), 204);
    expect(await close(gone)).toMatchObject({ reason: "unavailable" });
  });

  it("at a tie what was there wins (§5.4)", async () => {
    const w = await house();
    const dinner = await ok<Meal>(w.bianca.req("POST", `/calendars/${w.cal}/meals`, { kind: "free", date: D, slot: "dinner", text: "Zuppa" }), 201);
    await ok(w.anna.req("POST", `/meals/${dinner.id}/alternatives`, { expectedVersion: dinner.version, option: free("Pizza") }), 201);
    clockAt(EVE, 20, 1);
    await worker.drain();
    expect(await read(w.giulia, w.cal, dinner)).toMatchObject({ title: "Zuppa", decided: { how: "deadline", tally: { votes: 1, members: 3 } } });
  });

  it("the default is the first still ahead; one past, or the morning for a breakfast, is a 422", async () => {
    const w = await house();
    const put = (slot: string, closeRule?: string) => w.bianca.req("POST", `/calendars/${w.cal}/meals`, { kind: "undecided", date: D, slot, ...(closeRule ? { closeRule } : {}) });
    expect((await ok<Meal>(put("dinner"), 201)).vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(EVE, 20).toISOString() });
    expect((await ok<Meal>(put("lunch", "morning_of"), 201)).vote).toMatchObject({ closeRule: "morning_of", closesAt: zonedHour(D, 10).toISOString() });
    expect(await refused(put("breakfast", "morning_of"))).toEqual([422, "VALIDATION_FAILED"]);
    clockAt(EVE, 20, 1);
    expect(await refused(put("snack", "evening_before"))).toEqual([422, "VALIDATION_FAILED"]);
    expect((await ok<Meal>(put("snack"), 201)).vote).toMatchObject({ closeRule: "morning_of" });
    expect((await ok<Meal>(put("breakfast"), 201)).vote).toMatchObject({ closeRule: "manual", closesAt: null });
    clockAt(D, 10);
    expect((await ok<Meal>(put("dessert"), 201)).vote).toMatchObject({ closeRule: "manual" });
  });

  it("anyone changes it; the job of before then finds another time and does nothing", async () => {
    const w = await ramenAhead();
    const patch = (c: Client, m: Meal, body: Record<string, unknown>) => c.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, ...body });
    const later = await ok<Meal>(patch(w.giulia, w.m, { closeRule: "morning_of" }));
    expect(later).toMatchObject({ version: w.m.version + 1, vote: { closeRule: "morning_of", closesAt: zonedHour(D, 10).toISOString() } });
    expect(await refused(patch(w.anna, w.m, { closeRule: "manual" }))).toEqual([409, "VERSION_CONFLICT"]);
    clockAt(EVE, 20, 1);
    expect(await worker.drain()).toBeGreaterThanOrEqual(1);
    expect((await read(w.bianca, w.cal, w.m)).kind).toBe("undecided");
    expect(await refused(patch(w.anna, later, { closeRule: "evening_before" }))).toEqual([422, "VALIDATION_FAILED"]);
    clockAt(D, 10);
    await worker.drain();
    const decided = await read(w.bianca, w.cal, w.m);
    expect(decided).toMatchObject({ title: "Ramen", decided: { how: "deadline" } });
    expect(await refused(patch(w.anna, decided, { closeRule: "manual" }))).toEqual([422, "VALIDATION_FAILED"]);
  });

  it("moves with the meal by the same rule, by hand when that is past; also in a swap", async () => {
    const w = await ramenAhead();
    const moved = await ok<Meal>(w.giulia.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: w.m.version, date: addDays(D, 2) }));
    expect(moved.vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(addDays(D, 1), 20).toISOString() });
    // A new place on the same day keeps it; a rule asked for together with the move goes on the new day.
    const lunch = await ok<Meal>(w.giulia.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: moved.version, slot: "lunch" }));
    expect(lunch.vote!.closesAt).toBe(moved.vote!.closesAt);
    const both = await ok<Meal>(w.giulia.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: lunch.version, date: addDays(D, 1), closeRule: "morning_of" }));
    expect(both.vote).toMatchObject({ closeRule: "morning_of", closesAt: zonedHour(addDays(D, 1), 10).toISOString() });
    // «La mattina stessa» on a breakfast takes the breakfast's own.
    const early = await ok<Meal>(w.giulia.req("PATCH", `/meals/${w.m.id}`, { expectedVersion: both.version, slot: "breakfast" }));
    expect(early.vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(D, 20).toISOString() });
    clockAt(EVE, 20, 1);
    // Tomorrow's dinner: its evening before has just passed.
    const near = await ok<Meal>(w.giulia.req("POST", `/calendars/${w.cal}/meals`, { kind: "free", date: D, slot: "dinner", text: "Zuppa" }), 201);
    const swap = await ok<{ first: Meal; second: Meal }>(w.anna.req("POST", "/meals/swap", { first: { id: near.id, expectedVersion: near.version }, second: { id: early.id, expectedVersion: early.version } }));
    expect(swap.second).toMatchObject({ date: D, slot: "dinner", kind: "undecided", vote: { closeRule: "manual", closesAt: null } });
  });

  it("a deleted meal isn't decided; brought back after its time, it is", async () => {
    const w = await ramenAhead();
    clockAt(EVE, 19, 57);
    await ok(w.bianca.req("DELETE", `/meals/${w.m.id}?expectedVersion=${w.m.version}`), 204);
    clockAt(EVE, 20, 1);
    await worker.drain();
    const back = await ok<Meal>(w.bianca.req("POST", `/meals/${w.m.id}/restore`));
    expect(back).toMatchObject({ title: "Ramen", decided: { how: "deadline" } });
  });

  it("after a restart the sweep queues what was left behind, once; and puts right what the version of before moved or undid (A.9)", async () => {
    const w = await ramenAhead();
    const jobs = async (id: string) => (await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from jobs where type = ${VOTE_CLOSE_JOB} and payload->>'mealId' = ${id} and status = 'queued'`))[0]!.n;
    // Moved without its deadline, two days later: the old time must not decide it.
    const other = await undecided(w.bianca, w.cal, ["Zuppa"], { slot: "lunch" });
    await ctx.db.execute(sql`update meals set date = ${addDays(D, 2)}::date, version = version + 1 where id = ${other.id}`);
    // Moved to a day whose time is past.
    const near = await undecided(w.bianca, w.cal, ["Pane"], { slot: "snack" });
    await ctx.db.execute(sql`update meals set date = ${day(1)}::date where id = ${near.id}`);
    await ctx.db.execute(sql`delete from jobs where type = ${VOTE_CLOSE_JOB}`);
    clockAt(EVE, 20, 1);
    await sweepVoteDeadlines(ctx.db, now());
    await sweepVoteDeadlines(ctx.db, now());
    expect([await jobs(w.m.id), await jobs(other.id), await jobs(near.id)]).toEqual([1, 1, 0]);
    expect((await read(w.bianca, w.cal, other)).vote).toMatchObject({ closeRule: "evening_before", closesAt: zonedHour(addDays(D, 1), 20).toISOString() });
    expect((await read(w.bianca, w.cal, near)).vote).toMatchObject({ closeRule: "manual", closesAt: null });
    await worker.drain();
    expect(await read(w.bianca, w.cal, w.m)).toMatchObject({ title: "Ramen", decided: { how: "deadline" } });
    expect((await read(w.bianca, w.cal, other)).kind).toBe("undecided");
  });

  it("a house meal from before the deadlines reads as by hand, and takes votes", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen"]);
    await ctx.db.execute(sql`update meal_option_rounds set close_rule = null, closes_at = null where meal_id = ${m.id}`);
    await ctx.db.execute(sql`delete from meal_option_votes where option_id = ${optionId(m, "Ramen")}`);
    expect((await read(w.bianca, w.cal, m)).vote).toMatchObject({ closeRule: "manual", closesAt: null, awaitingMyVote: true });
    expect(board(await ok<Meal>(vote(w.bianca, m, "Ramen")))).toEqual([["Ramen", 1, "leading"]]);
    const moved = await ok<Meal>(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: addDays(D, 1) }));
    expect(moved.vote!.closeRule).toBe("manual");
  });
});

describe("at the same time (§8)", () => {
  it("the deadline and a choice: one of the two, never both", async () => {
    for (let i = 0; i < 4; i++) {
      shift = 0;
      const w = await ramenAhead();
      clockAt(EVE, 20, 1);
      const [chosen] = await Promise.all([choose(w.giulia, w.m, "Sushi"), worker.drain()]);
      expect(chosen.status).toBe(409);
      const [n] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from meal_options where meal_id = ${w.m.id} and status = 'chosen'`);
      expect(n!.n).toBe(1);
      expect((await lines(w.anna, w.m)).filter((c) => c.kind === "decided")).toHaveLength(1);
    }
  });

  it("the same recipe from two people is one option with two votes; the same tap ten times is one vote", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal);
    const both = await Promise.all([propose(w.giulia, m, free("Ramen")), propose(w.anna, m, free("ramen"))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const seen = await read(w.bianca, w.cal, m);
    expect(seen.vote!.options.map((o) => o.votes!.count)).toEqual([2]);
    const taps = await Promise.all(Array.from({ length: 10 }, () => vote(w.bianca, seen, seen.vote!.options[0]!.title)));
    expect(new Set(taps.map((r) => r.status))).toEqual(new Set([200]));
    expect((await read(w.bianca, w.cal, m)).vote!.options[0]!.votes!.count).toBe(3);
  });

  it("a vote never lands on a meal already decided", async () => {
    for (let i = 0; i < 4; i++) {
      const w = await ramenAhead();
      const [voted, chosen] = await Promise.all([vote(w.anna, w.m, "Sushi"), choose(w.giulia, w.m, "Ramen")]);
      expect(chosen.status).toBe(200);
      const h = await ok<OptionHistory>(w.anna.req("GET", `/meals/${w.m.id}/options/history`));
      expect(h.rounds[0]!.options.find((o) => o.title === "Sushi")!.voters!.length).toBe(voted.status === 200 ? 1 : 0);
      if (voted.status !== 200) expect(voted.json.error.code).toBe("VOTE_CLOSED");
    }
  });
});

describe("withdrawing, export, deletion, cleanup (§4.3, §11)", () => {
  const stored = async (m: Meal) => (await ctx.db.execute<{ title: string; keep: boolean }>(sql`select title, keep_in_history as keep from meal_options where meal_id = ${m.id} order by position`)).map((r) => [r.title, r.keep]);

  it("what someone else had voted for stays in the history, also after their account is gone; «Annulla» gives the votes back", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"], { closeRule: "manual" });
    await ok(vote(w.giulia, m, "Sushi"));
    const gone = (title: string) => w.bianca.req("DELETE", `/meals/${m.id}/options/${optionId(m, title)}`);
    await ok(gone("Sushi"), 204);
    const h = await ok<OptionHistory>(w.anna.req("GET", `/meals/${m.id}/options/history`));
    expect(h.currentWithdrawn).toMatchObject([{ title: "Sushi", voters: [{ name: "Bianca" }, { name: "Giulia" }], withdrawnBy: { name: "Bianca" } }]);
    expect((await read(w.anna, w.cal, m)).discardedCount).toBe(1);
    const back = await ok<OptionResult>(w.bianca.req("POST", `/meals/${m.id}/options/${optionId(m, "Sushi")}/restore`));
    expect(board(back.meal)).toEqual([["Sushi", 2, "leading"], ["Ramen", 1, "none"]]);
    await ok(gone("Sushi"), 204);
    await ok(gone("Ramen"), 204);
    expect(await stored(m)).toEqual([["Ramen", false], ["Sushi", true]]);
    await ok(w.giulia.req("DELETE", "/me/data", { confirm: true }), 204);
    await runRetention(ctx.db, ctx.config, new Date(Date.now() + 25 * 60 * 60_000));
    expect(await stored(m)).toEqual([["Sushi", true]]);
    const after = await ok<OptionHistory>(w.anna.req("GET", `/meals/${m.id}/options/history`));
    expect(after.currentWithdrawn[0]!.voters).toEqual([{ name: "Bianca", inHouse: true }]);
  });

  it("deleting an account deletes its votes and nobody else's, on open and closed rounds", async () => {
    const w = await ramenAhead();
    await ok(vote(w.giulia, w.m, "Sushi"));
    const closed = await undecided(w.giulia, w.cal, ["Pane"], { slot: "lunch" });
    await ok(vote(w.anna, closed, "Pane"));
    await ok(choose(w.anna, closed, "Pane"));
    await ok(w.giulia.req("DELETE", "/me/data", { confirm: true }), 204);
    expect(board(await read(w.bianca, w.cal, w.m))).toEqual([["Ramen", 1, "leading"], ["Sushi", 0, "none"]]);
    const h = await ok<OptionHistory>(w.bianca.req("GET", `/meals/${closed.id}/options/history`));
    expect(h.rounds[0]!.options[0]).toMatchObject({ voters: [{ name: "Anna" }], proposedBy: { name: null } });
    // The numbers of then are nobody's name.
    expect((await read(w.bianca, w.cal, closed)).decided).toMatchObject({ how: "vote", tally: { votes: 2, members: 3 } });
  });

  it("exports one's own votes with the saved title; who left gets neither the day nor the place", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi segreto"]);
    await ok(vote(w.giulia, m, "Ramen"));
    const votesOf = async () => {
      const exp = (await w.giulia.req("GET", "/me/export")).json;
      expect(JSON.stringify(exp)).not.toContain("Sushi segreto");
      return exp.houses.find((h: { houseId: string }) => h.houseId === w.house.id).mealVotes;
    };
    expect(await votesOf()).toEqual([{ title: "Ramen", date: D, slot: "dinner", createdAt: expect.any(String) }]);
    await ok(w.giulia.req("POST", `/houses/${w.house.id}/leave`, {}));
    expect(await votesOf()).toEqual([{ title: "Ramen", date: null, slot: null, createdAt: expect.any(String) }]);
  });
});

describe("noticing it (§9.3, §9.5)", () => {
  it("the page Casa counts the meals to be decided; for 7 days after, the calendar says which one was left", async () => {
    const w = await house();
    const count = async (c: Client) => ((await c.req("GET", "/houses")).json.items as HouseSummary[])[0]!.mealsToDecide;
    expect(await count(w.giulia)).toBe(0);
    const m = await undecided(w.bianca, w.cal, ["Ramen", "Sushi"]);
    const mine = await undecided(w.bianca, w.mine, [], { slot: "lunch" });
    expect([await count(w.giulia), (await week(w.giulia, w.cal)).leftUndecided]).toEqual([1, []]);
    clockAt(addDays(D, 1), 9);
    expect((await week(w.giulia, w.cal)).leftUndecided).toEqual([{ mealId: m.id, date: D, slot: "dinner" }]);
    expect((await week(w.bianca, w.mine)).leftUndecided).toEqual([{ mealId: mine.id, date: D, slot: "lunch" }]);
    clockAt(addDays(D, 8), 9);
    expect((await week(w.giulia, w.cal)).leftUndecided).toEqual([]);
  });

  it("says from any week how many are to be decided, and the first that waits for one's vote; the same rule as on the meal", async () => {
    const w = await house();
    const far = addDays(D, 7);
    const near = await undecided(w.bianca, w.cal, ["Ramen"]);
    const later = await undecided(w.bianca, w.cal, ["Sushi"], { date: far });
    await undecided(w.bianca, w.cal, [], { slot: "lunch" });
    // A week with none of them on screen; the calendar of today, as the page Casa reads it.
    const toDecide = async (c: Client) => (await ok<CalendarDays>(c.req("GET", `/calendars/${w.cal}/days?from=${day(0)}&to=${day(1)}`))).toDecide;
    const casa = async (c: Client) => ((await c.req("GET", "/houses")).json.items as HouseSummary[])[0]!.firstToDecide;
    const at = (m: Meal) => ({ mealId: m.id, date: m.date });
    const agrees = async (c: Client) => {
      const meals = (await week(c, w.cal)).days.flatMap((x) => x.meals);
      expect((await toDecide(c))!.awaiting).toBe(meals.filter((m) => m.vote?.awaitingMyVote).length);
    };
    expect(await toDecide(w.giulia)).toEqual({ total: 3, awaiting: 2, first: at(near) });
    expect(await casa(w.giulia)).toEqual(at(near));
    // Bianca proposed both, so she has voted: the first of all, an empty one at lunch.
    expect(await toDecide(w.bianca)).toMatchObject({ total: 3, awaiting: 0, first: { date: D } });
    await agrees(w.giulia);
    await ok(vote(w.giulia, near, "Ramen"));
    expect(await toDecide(w.giulia)).toEqual({ total: 3, awaiting: 1, first: at(later) });
    expect(await casa(w.giulia)).toEqual(at(later));
    await agrees(w.giulia);
    // Away from the table one isn't waited for.
    await ok(w.giulia.req("PUT", `/meals/${later.id}/table/me`, { present: false }));
    expect((await toDecide(w.giulia))!.awaiting).toBe(0);
    await agrees(w.giulia);
    // Anna never voted; past the deadline of the near one only the far one waits for her.
    expect((await toDecide(w.anna))!.awaiting).toBe(2);
    clockAt(EVE, 20, 1);
    expect(await toDecide(w.anna)).toEqual({ total: 3, awaiting: 1, first: at(later) });
    await agrees(w.anna);
    shift = 0;
    expect((await week(w.bianca, w.mine)).toDecide).toBeNull();
  });

  it("tells who proposed an option from another person with the same name", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["Ramen"]);
    const { token } = await ok<HouseInviteCreated>(w.bianca.req("POST", `/houses/${w.house.id}/invites`, { maxUses: 5 }), 201);
    await ok(propose(w.giulia, m, free("Sushi")), 201);
    await ok(w.giulia.req("POST", `/houses/${w.house.id}/leave`, {}));
    const other = await ctx.account();
    await other.req("POST", "/houses/join", { token, displayName: "Giulia" });
    await ok(vote(other, await read(other, w.cal, m), "Sushi"));
    const sushi = (await read(w.bianca, w.cal, m)).vote!.options.find((o) => o.title === "Sushi")!;
    expect(sushi.votes!.voters.map((v) => [v.name, v.inHouse, v.proposer])).toEqual([["Giulia", false, true], ["Giulia", true, false]]);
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
