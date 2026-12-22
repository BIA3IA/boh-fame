import { schema as s, type Database, type Tx } from "@boh/db";
import { closeOutcome, zonedDate } from "@boh/domain";
import { and, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { JobHandler } from "../jobs/worker.ts";
import { inTransaction } from "../transaction.ts";
import { calendarVisible, recipeServings, type CalendarRow } from "./access.ts";
import { noteVoteEvent } from "./comments.ts";
import { drawCount } from "./draws.ts";
import { currentRound, decide, holdOpenRecipes, openOptions, type DecisionContext, type MealRow } from "./options.ts";
import { mendedDeadline, queueClose, setDeadline, standings, VOTE_CLOSE_JOB } from "./votes.ts";
import { spin } from "./wheel.ts";

/**
 * The vote that closes by itself (docs/algoritmi/calendario-proposte.md §5.5, A.4): at its time a
 * job closes it; whoever writes on the meal after that time and before the job finds it closed,
 * since the write closes it first; the scheduler picks up what a restart left behind. A read never
 * closes anything: it says `closing`.
 */

/**
 * Closes the vote of a meal whose deadline is past: the one ahead wins, tied ones go to the wheel;
 * otherwise nothing is decided, the deadline becomes by hand and the comments say why. False when
 * there is nothing to close. The calendar is locked and the meal read under that lock.
 */
export async function closeIfDue(tx: Tx, calendar: CalendarRow, meal: MealRow, now: Date): Promise<boolean> {
  const { houseId } = calendar;
  if (!houseId || meal.kind !== "undecided" || meal.deletedAt) return false;
  const round = await currentRound(tx, meal);
  if (!round) return false;
  const mended = mendedDeadline(round, meal, now);
  if (mended) {
    await setDeadline(tx, meal, mended);
    return false;
  }
  if (!round.closesAt || round.closesAt > now) return false;
  // A recipe deleted right now can't win: the next one does, as if it had gone a moment before.
  await holdOpenRecipes(tx, meal.id);
  const vote = await standings(tx, houseId, meal);
  const draws = await drawCount(tx, meal.id);
  const outcome = closeOutcome(vote.ranked, draws);
  const nobody: DecisionContext = { mealId: meal.id, calendar, principalId: null, now, today: zonedDate(now) };
  if (outcome.kind === "winner") {
    const option = (await openOptions(tx, meal.id)).find((o) => o.id === outcome.id)!;
    await decide(tx, nobody, meal, option, recipeServings);
  } else if (outcome.kind === "wheel") {
    // On the vote read just above: read again, a recipe not shared any more could have undone the tie.
    if (!(await spin(tx, nobody, meal, "tied", draws, vote))) throw new Error("A tie with nothing to spin on");
  } else {
    await setDeadline(tx, meal, { closeRule: "manual", closesAt: null });
    await noteVoteEvent(tx, houseId, meal.id, null, { kind: "vote_unresolved", round: meal.voteRound, reason: outcome.reason });
  }
  return true;
}

async function closeLocked(db: Database, mealId: string, now: Date, expected?: { round: number; closesAt: string }): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    const [found] = await tx.select({ calendarId: s.meals.calendarId }).from(s.meals).where(eq(s.meals.id, mealId));
    if (!found) return false;
    const [calendar] = await tx.select().from(s.calendars).where(eq(s.calendars.id, found.calendarId)).for("update");
    const [meal] = await tx.select().from(s.meals).where(eq(s.meals.id, mealId));
    if (!calendar || !meal) return false;
    if (expected) {
      const round = await currentRound(tx, meal);
      if (meal.voteRound !== expected.round || round?.closesAt?.toISOString() !== expected.closesAt) return false;
    }
    return closeIfDue(tx, calendar, meal, now);
  });
}

/**
 * Before a write on these meals, by someone who may see them: the votes whose time is past are
 * closed, in a transaction of their own, so the closing stays even when the write is then refused
 * because the meal is decided. With nothing due it costs one query and no lock.
 */
export async function closeDueVotes(db: Database, principalId: string, mealIds: readonly string[], now: Date): Promise<void> {
  const due = await db
    .select({ id: s.meals.id })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .innerJoin(s.mealOptionRounds, and(eq(s.mealOptionRounds.mealId, s.meals.id), eq(s.mealOptionRounds.round, s.meals.voteRound)))
    .where(and(inArray(s.meals.id, [...mealIds]), eq(s.meals.kind, "undecided"), isNull(s.meals.deletedAt), lte(s.mealOptionRounds.closesAt, now), calendarVisible(principalId)));
  for (const { id } of due) await closeLocked(db, id, now);
}

const Payload = z.object({ mealId: z.uuid(), round: z.int().positive(), closesAt: z.iso.datetime() });

/** Running it twice closes once: the second time the meal is decided, or its deadline is another. */
export function voteCloseHandler({ db, now = () => new Date() }: { db: Database; now?: () => Date }): JobHandler {
  return {
    async run(job) {
      const payload = Payload.safeParse(job.payload);
      if (!payload.success) return { kind: "fail", error: "bad_payload" };
      await closeLocked(db, payload.data.mealId, now(), payload.data);
      return { kind: "done" };
    },
  };
}

/**
 * Every few minutes, with the other schedules: the deadlines already past and still open get their
 * job (after a restart, or with the worker stopped), and the ones that no longer fit the meal are
 * put right (moved or undone by the version of before, A.9). Few rows: only the votes open now.
 */
export async function sweepVoteDeadlines(db: Database, now: Date): Promise<{ queued: number; mended: number }> {
  const rows = await db
    .select({ meal: s.meals, round: s.mealOptionRounds })
    .from(s.mealOptionRounds)
    .innerJoin(s.meals, and(eq(s.meals.id, s.mealOptionRounds.mealId), eq(s.meals.voteRound, s.mealOptionRounds.round)))
    .where(and(isNull(s.mealOptionRounds.closedAt), isNotNull(s.mealOptionRounds.closesAt), eq(s.meals.kind, "undecided"), isNull(s.meals.deletedAt)));
  let queued = 0;
  let mended = 0;
  for (const { meal, round } of rows) {
    if (mendedDeadline(round, meal, now)) {
      await closeLocked(db, meal.id, now);
      mended++;
    } else if (round.closesAt! <= now) {
      await queueClose(db, meal.id, round.round, round.closesAt!);
      queued++;
    }
  }
  return { queued, mended };
}

export { VOTE_CLOSE_JOB };
