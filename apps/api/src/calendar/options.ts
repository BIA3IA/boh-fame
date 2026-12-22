import type { DecidedHow, HistoricalOption, Meal, MealDecision, MealOption, MealTable, MealVote, MealWarning, OptionHistory, OptionInput, VoteCloseRule } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { closeRound, optionsPerPerson, proposalsOpenOn, proposeOption, rankOptions, recipeOptionKey, reopenRound, textOptionKey, zonedDate, type Deadline } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import { keepLeftoversTitle } from "./leftovers.ts";
import { holdRecipes } from "../transaction.ts";
import { memberRef, recipeAllowedIn, visibleRecipe, type CalendarRow } from "./access.ts";
import { myMember, noteVoteEvent } from "./comments.ts";
import { allDraws, lastDraws, undoDraws } from "./draws.ts";
import { addVote, chosenDeadline, noDeadlineHere, queueClose, setDeadline, standings, toVoter, votesOf } from "./votes.ts";

/**
 * The options of a meal to be decided (docs/algoritmi/calendario-proposte.md §3–§4, §7, A.1):
 * reading them with the meal, and writing them. Every writer here runs in the caller's
 * transaction, with the calendar locked (A.4); what is allowed comes from @boh/domain (vote.ts).
 * No option text is ever logged.
 */

type Db = Database | Tx;
export type MealRow = typeof s.meals.$inferSelect;
type OptionRow = typeof s.mealOptions.$inferSelect;
type RoundRow = typeof s.mealOptionRounds.$inferSelect;

export const UNDECIDED_TITLE = "Da decidere";

export const recipeUnavailable = () => new AppError(422, "RECIPE_UNAVAILABLE", "Questa ricetta non si può più scegliere.");
export const optionsFull = (why: "meal_full" | "person_full") =>
  new AppError(
    409,
    "OPTIONS_FULL",
    why === "meal_full"
      ? `Ci sono già ${CALENDAR_LIMITS.openOptionsPerMeal} opzioni: ritirane una o scegliete.`
      : `Hai già proposto ${CALENDAR_LIMITS.openOptionsPerPerson} opzioni: ritirane una per aggiungerne un'altra.`,
  );

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const proposer = alias(s.houseMembers, "proposer");
const withdrawer = alias(s.houseMembers, "withdrawer");
const decider = alias(s.houseMembers, "decider");

/** Nobody decided: the deadline did, by the votes or by the wheel. */
const byNobody = (how: string | null) => how === "deadline" || how === "deadline_wheel";

/** Options with their recipe as the reader may see it where the meal is, and the names used in the house. */
async function selectOptions(db: Db, principalId: string, where: SQL | undefined) {
  return db
    .select({
      option: s.mealOptions,
      houseId: s.calendars.houseId,
      recipeVisibleId: s.recipes.id,
      slug: s.recipes.slug,
      currentTitle: s.recipeVersions.title,
      currentVersionId: s.recipeVersions.id,
      proposerName: proposer.displayName,
      proposerState: proposer.state,
      withdrawerName: withdrawer.displayName,
      withdrawerState: withdrawer.state,
    })
    .from(s.mealOptions)
    .innerJoin(s.meals, eq(s.meals.id, s.mealOptions.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(proposer, and(eq(proposer.houseId, s.calendars.houseId), eq(proposer.principalId, s.mealOptions.proposedByPrincipalId)))
    .leftJoin(withdrawer, and(eq(withdrawer.houseId, s.calendars.houseId), eq(withdrawer.principalId, s.mealOptions.withdrawnByPrincipalId)))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.mealOptions.recipeId), recipeAllowedIn(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(where)
    .orderBy(asc(s.mealOptions.mealId), asc(s.mealOptions.round), asc(s.mealOptions.position), asc(s.mealOptions.id));
}
type OptionSelectRow = Awaited<ReturnType<typeof selectOptions>>[number];

/** What an open and a closed option have in common. In the personal calendar everything is the reader's. */
function optionBase(r: OptionSelectRow, principalId: string) {
  const o = r.option;
  const available = r.recipeVisibleId !== null;
  return {
    id: o.id,
    kind: o.kind,
    title: available && r.currentTitle ? r.currentTitle : o.title,
    recipe:
      o.kind === "recipe"
        ? { id: o.recipeId, slug: available ? r.slug : null, available, unavailable: available ? null : o.recipeId === null || r.houseId === null ? ("gone" as const) : ("not_shared" as const) }
        : null,
    wasMeal: o.wasMeal,
    proposedBy: r.houseId ? memberRef(o.proposedByPrincipalId, r.proposerName, r.proposerState) : null,
    mine: r.houseId === null || o.proposedByPrincipalId === principalId,
    selectable: o.kind === "free" || available,
  };
}

/** What a meal carries about its options: the open round, how it was decided, how many were discarded, the spins of the wheel. */
export interface MealChoice {
  vote: MealVote | null;
  decided: MealDecision | null;
  discardedCount: number;
  wheel: NonNullable<Meal["wheel"]> | null;
}

/** Kept in «Opzioni scartate»: the discarded ones, and the withdrawn ones someone else had voted for (§4.3). */
const inHistory = or(eq(s.mealOptions.status, "discarded"), and(eq(s.mealOptions.status, "withdrawn"), s.mealOptions.keepInHistory));

/**
 * The options, the decision and the count of the discarded ones for the meals on screen.
 * `versionsOf`: the recipe versions of a meal's open options, for the table's warnings, which come
 * back in `choiceOf`. Meals that were never to be decided cost no query.
 */
export async function loadMealChoices(db: Db, principalId: string, rows: readonly { meal: MealRow; houseId: string | null }[], now: Date) {
  const today = zonedDate(now);
  const touched = rows.filter((r) => r.meal.voteRound > 0);
  const ids = touched.map((r) => r.meal.id);
  const undecided = touched.filter((r) => r.meal.kind === "undecided");
  const undecidedIds = undecided.map((r) => r.meal.id);
  const open = undecidedIds.length ? await selectOptions(db, principalId, and(inArray(s.mealOptions.mealId, undecidedIds), eq(s.mealOptions.status, "open"))) : [];
  const openOf = new Map<string, OptionSelectRow[]>();
  for (const r of open) openOf.set(r.option.mealId, [...(openOf.get(r.option.mealId) ?? []), r]);
  const counts = ids.length
    ? await db
        .select({ mealId: s.mealOptions.mealId, n: sql<number>`count(*)::int` })
        .from(s.mealOptions)
        .where(and(inArray(s.mealOptions.mealId, ids), inHistory))
        .groupBy(s.mealOptions.mealId)
    : [];
  const votes = await votesOf(db, open.filter((r) => r.houseId !== null).map((r) => r.option.id));
  const deadlines = undecidedIds.length
    ? await db
        .select({ mealId: s.meals.id, closeRule: s.mealOptionRounds.closeRule, closesAt: s.mealOptionRounds.closesAt })
        .from(s.meals)
        .innerJoin(s.mealOptionRounds, and(eq(s.mealOptionRounds.mealId, s.meals.id), eq(s.mealOptionRounds.round, s.meals.voteRound)))
        .where(inArray(s.meals.id, undecidedIds))
    : [];
  const deadlineOf = new Map(deadlines.map((d) => [d.mealId, d]));
  const draws = await lastDraws(db, ids);
  const discardedOf = new Map(counts.map((r) => [r.mealId, r.n]));

  const decidedIds = touched.filter((r) => r.meal.decidedAt !== null).map((r) => r.meal.id);
  const decisions = decidedIds.length
    ? await db
        .select({ mealId: s.meals.id, chosenKind: s.mealOptions.kind, chosenRecipeId: s.mealOptions.recipeId, chosenTitle: s.mealOptions.title, snapshot: s.mealOptionRounds.decisionSnapshot, name: decider.displayName, state: decider.state })
        .from(s.meals)
        .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
        .innerJoin(s.mealOptionRounds, and(eq(s.mealOptionRounds.mealId, s.meals.id), eq(s.mealOptionRounds.round, s.meals.voteRound)))
        .innerJoin(s.mealOptions, eq(s.mealOptions.id, s.mealOptionRounds.chosenOptionId))
        .leftJoin(decider, and(eq(decider.houseId, s.calendars.houseId), eq(decider.principalId, s.meals.decidedByPrincipalId)))
        .where(inArray(s.meals.id, decidedIds))
    : [];
  const decisionOf = new Map(decisions.map((d) => [d.mealId, d]));

  const managed = new Map<string, boolean>();
  for (const { houseId } of undecided) {
    if (houseId && !managed.has(houseId)) managed.set(houseId, (await houseAccess(db, houseId, principalId)).role === "admin");
  }

  return {
    versionsOf: (mealId: string): string[] => (openOf.get(mealId) ?? []).flatMap((r) => (r.option.kind === "recipe" && r.currentVersionId ? [r.currentVersionId] : [])),
    /** `at`: the meal's table and the warnings of its options, for this reader; undefined in the personal calendar. */
    choiceOf(meal: MealRow, houseId: string | null, at: { table: MealTable; optionWarnings: ReadonlyMap<string, MealWarning | null> } | undefined): MealChoice {
      if (meal.voteRound === 0) return { vote: null, decided: null, discardedCount: 0, wheel: null };
      const last = draws.get(meal.id);
      return {
        vote: meal.kind === "undecided" ? voteOf(meal, houseId, at) : null,
        decided: decidedOf(meal, houseId),
        discardedCount: discardedOf.get(meal.id) ?? 0,
        wheel: last ? { draws: last.seq, last } : null,
      };
    },
  };

  function voteOf(meal: MealRow, houseId: string | null, at: { table: MealTable; optionWarnings: ReadonlyMap<string, MealWarning | null> } | undefined): MealVote {
    const deadline = deadlineOf.get(meal.id);
    const closesAt = deadline?.closesAt ?? null;
    const closing = closesAt !== null && closesAt <= now;
    const stillOpen = proposalsOpenOn(meal.date, today) && !closing;
    const seatedNow = (at?.table.present ?? []).filter((p) => p.inHouse);
    const seated = new Set(seatedNow.map((p) => p.memberId));
    const rows = openOf.get(meal.id) ?? [];
    const options = rows.map((r): MealOption => {
      const base = optionBase(r, principalId);
      const voters = (votes.get(r.option.id) ?? []).map((v) => toVoter(v, principalId, r.option.proposedByPrincipalId, seated));
      return {
        ...base,
        votes: houseId ? { count: voters.filter((v) => v.counts).length, voters, mine: voters.some((v) => v.me) } : null,
        standing: "none",
        warning: (r.currentVersionId && at?.optionWarnings.get(r.currentVersionId)) || null,
        canWithdraw: stillOpen && base.mine,
        canRemove: stillOpen && !base.mine && houseId !== null && managed.get(houseId) === true,
      };
    });
    const byId = new Map(options.map((o) => [o.id, o]));
    const ranked = rankOptions(
      rows.map((r) => ({ id: r.option.id, position: r.option.position, wasMeal: r.option.wasMeal, selectable: byId.get(r.option.id)!.selectable, voters: (votes.get(r.option.id) ?? []).map((v) => v.memberId) })),
      seated,
    );
    return {
      round: meal.voteRound,
      open: stillOpen,
      // A house meal from before the deadlines had none.
      closeRule: houseId ? (deadline?.closeRule ?? "manual") : null,
      closesAt: closesAt?.toISOString() ?? null,
      closing,
      awaitingMyVote: stillOpen && seatedNow.some((p) => p.me) && options.length > 0 && !options.some((o) => o.votes?.mine),
      options: houseId ? ranked.map((r) => ({ ...byId.get(r.id)!, standing: r.standing })) : options,
    };
  }

  function decidedOf(meal: MealRow, houseId: string | null): MealDecision | null {
    const d = decisionOf.get(meal.id);
    // Compared with the chosen option too: a version of before that changes the recipe after an
    // automatic rollback doesn't know it should clear the decision (A.9).
    const same = d !== undefined && d.chosenKind === meal.kind && (d.chosenKind === "recipe" ? d.chosenRecipeId === meal.recipeId : d.chosenTitle === meal.title);
    if (!same || !meal.decidedAt || !meal.decidedHow || meal.decidedVersion === null) return null;
    return {
      round: meal.voteRound,
      how: meal.decidedHow,
      at: meal.decidedAt.toISOString(),
      by: houseId && !byNobody(meal.decidedHow) ? memberRef(meal.decidedByPrincipalId, d.name, d.state) : null,
      tally: Snapshot.safeParse(d.snapshot).data?.tally ?? null,
      undoUntil: meal.version === meal.decidedVersion ? new Date(meal.decidedAt.getTime() + CALENDAR_LIMITS.decisionUndoMinutes * 60_000).toISOString() : null,
      decidedVersion: meal.decidedVersion,
    };
  }
}

/** «Opzioni scartate» (§7.1): the closed rounds with their spins, the latest first, and what was withdrawn or spun in the open one. */
export async function loadOptionHistory(db: Db, principalId: string, meal: MealRow, houseId: string | null): Promise<OptionHistory> {
  const rows = await selectOptions(db, principalId, and(eq(s.mealOptions.mealId, meal.id), or(eq(s.mealOptions.status, "chosen"), inHistory)));
  const rounds = await db
    .select({ round: s.mealOptionRounds, name: decider.displayName, state: decider.state })
    .from(s.mealOptionRounds)
    .leftJoin(decider, houseId ? and(eq(decider.houseId, houseId), eq(decider.principalId, s.mealOptionRounds.decidedByPrincipalId)) : sql`false`)
    .where(and(eq(s.mealOptionRounds.mealId, meal.id), isNotNull(s.mealOptionRounds.closedAt)))
    .orderBy(desc(s.mealOptionRounds.round));
  const draws = await allDraws(db, meal.id);
  const votes = await votesOf(db, houseId ? rows.map((r) => r.option.id) : []);
  const historical = (r: OptionSelectRow): HistoricalOption => ({
    ...optionBase(r, principalId),
    status: r.option.status as HistoricalOption["status"],
    closedAt: r.option.closedAt!.toISOString(),
    withdrawnBy: houseId && r.option.status === "withdrawn" ? memberRef(r.option.withdrawnByPrincipalId, r.withdrawerName, r.withdrawerState) : null,
    removed: r.option.status === "withdrawn" && r.option.withdrawnByPrincipalId !== r.option.proposedByPrincipalId,
    voters: houseId ? (votes.get(r.option.id) ?? []).map(({ name, inHouse }) => ({ name, inHouse })) : null,
  });
  const of = (round: number) => rows.filter((r) => r.option.round === round).map(historical);
  return {
    rounds: rounds.map(({ round: r, name, state }) => ({
      round: r.round,
      closedAt: r.closedAt!.toISOString(),
      how: r.decidedHow!,
      decidedBy: houseId && !byNobody(r.decidedHow) ? memberRef(r.decidedByPrincipalId, name, state) : null,
      chosenOptionId: r.chosenOptionId,
      options: of(r.round),
      draws: draws.filter((d) => d.round === r.round),
    })),
    currentWithdrawn: meal.kind === "undecided" ? of(meal.voteRound) : [],
    currentDraws: meal.kind === "undecided" ? draws.filter((d) => d.round === meal.voteRound) : [],
  };
}

// ---------------------------------------------------------------------------
// Writing, with the calendar locked
// ---------------------------------------------------------------------------

export interface NewOption {
  kind: "recipe" | "free";
  recipeId: string | null;
  title: string;
  key: string;
  fromOptionId: string | null;
}

/** Who writes, on which meal. `today` in Rome. */
export interface OptionContext {
  mealId: string;
  calendar: CalendarRow;
  principalId: string;
  now: Date;
  today: string;
}
/** Who decides: nobody, when the deadline does. */
export type DecisionContext = Omit<OptionContext, "principalId"> & { principalId: string | null };

/** The recipe of an option where the meal is, or null when it can't be there any more. */
export async function recipeOrNull(tx: Tx, ctx: Pick<DecisionContext, "principalId" | "calendar">, recipeId: string | null) {
  if (!recipeId) return null;
  // Nobody only where the reader doesn't matter: a deadline is of a house.
  return visibleRecipe(tx, ctx.principalId ?? "", recipeId, ctx.calendar).catch((err: unknown) => {
    if (err instanceof AppError && err.status === 404) return null;
    throw err;
  });
}

/**
 * The recipes of the options sent, and of the meal when it has one, held before anything is written
 * (condivisione.md A.4); the ones still there come back.
 */
export async function holdOptionRecipes(tx: Tx, inputs: readonly OptionInput[], mealRecipeId: string | null = null): Promise<Set<string>> {
  const again = inputs.flatMap((o) => (o.kind === "again" ? [o.optionId] : []));
  const old = again.length ? await tx.select({ recipeId: s.mealOptions.recipeId }).from(s.mealOptions).where(inArray(s.mealOptions.id, again)) : [];
  return holdRecipes(tx, [mealRecipeId, ...inputs.map((o) => (o.kind === "recipe" ? o.recipeId : null)), ...old.map((o) => o.recipeId)]);
}

/** The recipes of the open options of a meal, for who may be about to choose or copy one. */
export async function holdOpenRecipes(tx: Tx, mealId: string): Promise<void> {
  await holdRecipes(tx, (await openOptions(tx, mealId)).map((o) => o.recipeId));
}

/**
 * What the page sent, checked like a meal's recipe (§4.2): one the house can't open answers 404,
 * one's own private recipe included. `again` («Riproponi») must be of this meal and in its
 * history; its recipe gone meanwhile is a 422, since the reader sees the option.
 */
export async function resolveOption(tx: Tx, ctx: OptionContext, input: OptionInput): Promise<NewOption> {
  if (input.kind === "recipe") {
    const recipe = await visibleRecipe(tx, ctx.principalId, input.recipeId, ctx.calendar);
    return { kind: "recipe", recipeId: recipe.id, title: recipe.title, key: recipeOptionKey(recipe.id), fromOptionId: null };
  }
  if (input.kind === "free") return { kind: "free", recipeId: null, title: input.text, key: textOptionKey(input.text), fromOptionId: null };
  const [old] = await tx
    .select()
    .from(s.mealOptions)
    .where(and(eq(s.mealOptions.id, input.optionId), eq(s.mealOptions.mealId, ctx.mealId), or(ne(s.mealOptions.status, "withdrawn"), s.mealOptions.keepInHistory)));
  if (!old) throw notFound();
  return copyOfOption(tx, ctx, old, old.id);
}

async function copyOfOption(tx: Tx, ctx: OptionContext, o: OptionRow, fromOptionId: string | null): Promise<NewOption> {
  if (o.kind === "free") return { kind: "free", recipeId: null, title: o.title, key: textOptionKey(o.title), fromOptionId };
  const recipe = await recipeOrNull(tx, ctx, o.recipeId);
  if (!recipe) throw recipeUnavailable();
  return { kind: "recipe", recipeId: recipe.id, title: recipe.title, key: recipeOptionKey(recipe.id), fromOptionId };
}

export async function openOptions(tx: Tx, mealId: string): Promise<OptionRow[]> {
  return tx
    .select()
    .from(s.mealOptions)
    .where(and(eq(s.mealOptions.mealId, mealId), eq(s.mealOptions.status, "open")))
    .orderBy(asc(s.mealOptions.position), asc(s.mealOptions.id));
}

async function insertOption(tx: Tx, ctx: OptionContext, round: number, option: NewOption, by: { proposer: string | null; wasMeal?: boolean }): Promise<string> {
  const [row] = await tx
    .insert(s.mealOptions)
    .values({
      mealId: ctx.mealId,
      round,
      position: sql`(select coalesce(max(o.position) + 1, 0) from meal_options o where o.meal_id = ${ctx.mealId} and o.round = ${round})`,
      kind: option.kind,
      recipeId: option.recipeId,
      title: option.title,
      dedupeKey: option.key,
      wasMeal: by.wasMeal ?? false,
      proposedByPrincipalId: by.proposer,
      fromOptionId: option.fromOptionId,
    })
    .returning({ id: s.mealOptions.id });
  return row!.id;
}

/** A new round, in a house with its deadline (§5.5) and the job that closes it. */
async function openRound(tx: Tx, ctx: OptionContext, round: number, deadline: Deadline | null): Promise<void> {
  await tx.insert(s.mealOptionRounds).values({ mealId: ctx.mealId, round, openedAt: ctx.now, openedByPrincipalId: ctx.principalId, closeRule: deadline?.closeRule ?? null, closesAt: deadline?.closesAt ?? null });
  if (deadline?.closesAt) await queueClose(tx, ctx.mealId, round, deadline.closesAt);
}

/** The deadline of a new round: none in the personal calendar, where asking for one is a mistake. */
export function deadlineOfRound(ctx: OptionContext, place: Pick<MealRow, "date" | "slot">, rule: VoteCloseRule | undefined): Deadline | null {
  if (ctx.calendar.houseId) return chosenDeadline(rule, place, ctx.now);
  if (rule !== undefined) throw noDeadlineHere();
  return null;
}

/** Proposing is voting (§9.5). In the personal calendar nobody votes. */
async function voteAs(tx: Tx, ctx: OptionContext, principalId: string | null, optionId: string): Promise<void> {
  const member = ctx.calendar.houseId && principalId ? await myMember(tx, ctx.calendar.houseId, principalId) : null;
  if (member) await addVote(tx, optionId, member.id);
}

const pastDay = () => new AppError(409, "VOTE_CLOSED", "Il giorno è passato: non si propone più. Scegliete cosa avete mangiato.");

/** One more option (§4.1, §4.4), with the vote of who proposes it: what is there already gets that vote, `created: false`. */
export async function addOption(tx: Tx, ctx: OptionContext, meal: { date: string; round: number }, option: NewOption): Promise<{ optionId: string; created: boolean }> {
  const open = (await openOptions(tx, ctx.mealId)).map((o) => ({ id: o.id, key: o.dedupeKey, proposer: o.proposedByPrincipalId }));
  const answer = proposeOption(open, { key: option.key, proposer: ctx.principalId }, { mealDate: meal.date, today: ctx.today, inHouse: ctx.calendar.houseId !== null });
  if (answer.kind === "duplicate") {
    await voteAs(tx, ctx, ctx.principalId, answer.id);
    return { optionId: answer.id, created: false };
  }
  if (answer.kind === "refused") throw answer.why === "past" ? pastDay() : optionsFull(answer.why);
  const optionId = await insertOption(tx, ctx, meal.round, option, { proposer: ctx.principalId });
  await voteAs(tx, ctx, ctx.principalId, optionId);
  await noteVoteEvent(tx, ctx.calendar.houseId, ctx.mealId, ctx.principalId, { kind: "option_added", round: meal.round, optionId, title: option.title });
  return { optionId, created: true };
}

/** A withdrawn option back among the open ones, with the votes it had and the checks of a new proposal (A.3). */
export async function reopenWithdrawn(tx: Tx, ctx: OptionContext, meal: MealRow, option: OptionRow): Promise<{ optionId: string; created: boolean }> {
  const open = (await openOptions(tx, ctx.mealId)).map((o) => ({ id: o.id, key: o.dedupeKey, proposer: o.proposedByPrincipalId }));
  // The limit of four is the proposer's: who manages the house may be bringing back someone else's.
  const answer = proposeOption(open, { key: option.dedupeKey, proposer: option.proposedByPrincipalId ?? "" }, { mealDate: meal.date, today: ctx.today, inHouse: ctx.calendar.houseId !== null });
  if (answer.kind === "duplicate") return { optionId: answer.id, created: false };
  if (answer.kind === "refused") throw answer.why === "past" ? pastDay() : optionsFull(answer.why);
  await holdRecipes(tx, [option.recipeId]);
  if (option.kind === "recipe" && !(await recipeOrNull(tx, ctx, option.recipeId))) throw recipeUnavailable();
  await tx.update(s.mealOptions).set({ status: "open", closedAt: null, withdrawnByPrincipalId: null, keepInHistory: false }).where(eq(s.mealOptions.id, option.id));
  return { optionId: option.id, created: true };
}

/**
 * The first round of a meal just created `undecided` (also a copy): its line in the comments and
 * its options, each once. More than one person may open in a house is out of the limits, 422.
 * `voting`: whoever proposes them votes for them; a copy starts without votes (§7.3).
 */
export async function startVote(tx: Tx, ctx: OptionContext, options: readonly NewOption[], of: { field: string; deadline: Deadline | null; voting: boolean }): Promise<void> {
  const once = [...new Map(options.map((o) => [o.key, o])).values()];
  const max = optionsPerPerson(ctx.calendar.houseId !== null);
  if (once.length > max) {
    const message = `Al massimo ${max} opzioni a persona in un pasto di casa.`;
    throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [of.field]: [message] } });
  }
  await openRound(tx, ctx, 1, of.deadline);
  await noteVoteEvent(tx, ctx.calendar.houseId, ctx.mealId, ctx.principalId, { kind: "meal_undecided", round: 1 });
  for (const option of once) {
    const optionId = await insertOption(tx, ctx, 1, option, { proposer: ctx.principalId });
    if (of.voting) await voteAs(tx, ctx, ctx.principalId, optionId);
    await noteVoteEvent(tx, ctx.calendar.houseId, ctx.mealId, ctx.principalId, { kind: "option_added", round: 1, optionId, title: option.title });
  }
}

/** The options a copy takes along (§7.3): the ones asked for, or all of them; each must still be possible. */
export async function optionsToCopy(tx: Tx, ctx: OptionContext, optionIds: readonly string[] | undefined): Promise<NewOption[]> {
  const invalid = (message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { optionIds: [message] } });
  const open = await openOptions(tx, ctx.mealId);
  if (optionIds?.some((id) => !open.some((o) => o.id === id))) throw invalid("Un'opzione scelta non c'è più: ricontrolla quali copiare.");
  const max = optionsPerPerson(ctx.calendar.houseId !== null);
  const wanted = optionIds ? open.filter((o) => optionIds.includes(o.id)) : open;
  if (wanted.length > max) throw invalid(`In casa se ne copiano al massimo ${max}: scegli quali.`);
  const out: NewOption[] = [];
  for (const o of wanted) {
    // Never left out in silence: the page asks which ones to copy.
    out.push(
      await copyOfOption(tx, ctx, o, null).catch((err: unknown) => {
        if (err instanceof AppError && err.code === "RECIPE_UNAVAILABLE") throw invalid(`«${o.title}» non è più disponibile: scegli quali opzioni copiare.`);
        throw err;
      }),
    );
  }
  return out;
}

/**
 * «Proponi un'alternativa» (§3.4): the same meal goes back to be decided, with what it was as the
 * first option, proposed by who had put it, and the alternative. The people stay; a free text had
 * none, so in a house they start following the table. Two votes to start with (A.4): who proposes,
 * and who had put the meal, for what it was, if still in the house and not the same person. The
 * caller checked the version and the state.
 */
export async function openAlternative(tx: Tx, ctx: OptionContext, meal: MealRow, option: NewOption, rule: VoteCloseRule | undefined): Promise<void> {
  await keepLeftoversTitle(tx, ctx.principalId, meal);
  const round = meal.voteRound + 1;
  const isRecipe = meal.kind === "recipe";
  const current = isRecipe ? await recipeOrNull(tx, ctx, meal.recipeId) : null;
  const was: NewOption = {
    kind: isRecipe ? "recipe" : "free",
    recipeId: meal.recipeId,
    title: current?.title ?? meal.title,
    key: isRecipe ? recipeOptionKey(meal.recipeId) : textOptionKey(meal.title),
    fromOptionId: null,
  };
  if (was.key === option.key) {
    const message = "Il pasto è già questo: scegli qualcosa di diverso.";
    throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { option: [message] } });
  }
  const house = ctx.calendar.houseId !== null;
  const deadline = deadlineOfRound(ctx, meal, rule);
  await tx
    .update(s.meals)
    .set({
      kind: "undecided",
      recipeId: null,
      title: UNDECIDED_TITLE,
      voteRound: round,
      // 2 only holds the place: the caller recounts the table right after.
      ...(meal.servings === null && house ? { servings: 2, servingsFollowTable: true } : {}),
      ...CLEAR_DECISION,
      // «Saltato» was said of what the meal was (A.4).
      skippedAt: null,
      updatedByPrincipalId: ctx.principalId,
      version: sql`${s.meals.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(s.meals.id, meal.id));
  await openRound(tx, ctx, round, deadline);
  const wasId = await insertOption(tx, ctx, round, was, { proposer: meal.createdByPrincipalId, wasMeal: true });
  if (meal.createdByPrincipalId !== ctx.principalId) await voteAs(tx, ctx, meal.createdByPrincipalId, wasId);
  const optionId = await insertOption(tx, ctx, round, option, { proposer: ctx.principalId });
  await voteAs(tx, ctx, ctx.principalId, optionId);
  await noteVoteEvent(tx, ctx.calendar.houseId, meal.id, ctx.principalId, { kind: "vote_opened", round, optionId, title: option.title });
}

/** The meal no longer says how it was decided; its rounds do. */
export const CLEAR_DECISION = { decidedAt: null, decidedByPrincipalId: null, decidedHow: null, decidedVersion: null } as const;

/** What «Annulla» puts back (A.1), and the votes as they were then: later someone may leave the table. */
const Snapshot = z.object({
  servings: z.int().nullable(),
  servingsFollowTable: z.boolean(),
  tally: z.object({ votes: z.int().nonnegative(), members: z.int().nonnegative() }).optional(),
});

async function roundOptions(tx: Tx, meal: MealRow) {
  return tx
    .select({ id: s.mealOptions.id, round: s.mealOptions.round, status: s.mealOptions.status })
    .from(s.mealOptions)
    .where(and(eq(s.mealOptions.mealId, meal.id), eq(s.mealOptions.round, meal.voteRound)));
}

/**
 * «Scegli questa» (§3.3, A.4): the same meal becomes the option's recipe or text, the option is
 * chosen, the others of the round discarded. Without a person it is the deadline deciding. The
 * round keeps its rule and time. `servingsOf`: the people when the meal has none yet. `wheel`: the
 * option was drawn, among how many.
 */
export async function decide(tx: Tx, ctx: DecisionContext, meal: MealRow, option: OptionRow, servingsOf: (r: Awaited<ReturnType<typeof visibleRecipe>>) => number, wheel: { slices: number } | null = null): Promise<void> {
  await holdRecipes(tx, [option.recipeId]);
  const recipe = option.kind === "recipe" ? await recipeOrNull(tx, ctx, option.recipeId) : null;
  if (option.kind === "recipe" && !recipe) throw recipeUnavailable();
  const changes = closeRound(await roundOptions(tx, meal), meal.voteRound, option.id);
  if (!changes) throw new Error("The chosen option is not open in this round");
  const vote = ctx.calendar.houseId ? await standings(tx, ctx.calendar.houseId, meal) : null;
  const winner = vote?.ranked.find((r) => r.id === option.id);
  const tally = vote && winner ? { votes: winner.votes, members: vote.tableMembers } : undefined;
  const how: DecidedHow = wheel ? (ctx.principalId === null ? "deadline_wheel" : "wheel") : ctx.principalId === null ? "deadline" : winner?.standing === "leading" ? "vote" : "chosen";
  const decidedBy = { decidedHow: how, decidedByPrincipalId: ctx.principalId };
  const title = recipe?.title ?? option.title;
  await tx
    .update(s.meals)
    .set({
      kind: option.kind,
      recipeId: recipe?.id ?? null,
      title,
      servings: recipe ? (meal.servings ?? servingsOf(recipe)) : null,
      servingsFollowTable: recipe ? meal.servingsFollowTable : false,
      ...decidedBy,
      decidedAt: ctx.now,
      decidedVersion: meal.version + 1,
      updatedByPrincipalId: ctx.principalId,
      version: meal.version + 1,
      updatedAt: sql`now()`,
    })
    .where(eq(s.meals.id, meal.id));
  for (const c of changes) await tx.update(s.mealOptions).set({ status: c.status, closedAt: ctx.now }).where(eq(s.mealOptions.id, c.id));
  await tx
    .update(s.mealOptionRounds)
    .set({
      ...decidedBy,
      closedAt: ctx.now,
      chosenOptionId: option.id,
      decisionSnapshot: { servings: meal.servings, servingsFollowTable: meal.servingsFollowTable, tally } satisfies z.infer<typeof Snapshot>,
    })
    .where(roundIs(meal));
  await noteVoteEvent(tx, ctx.calendar.houseId, meal.id, ctx.principalId, { kind: "decided", round: meal.voteRound, optionId: option.id, title, how, votes: tally?.votes ?? null, tableMembers: tally?.members ?? null, slices: wheel?.slices ?? null });
}

const roundIs = (meal: MealRow) => and(eq(s.mealOptionRounds.mealId, meal.id), eq(s.mealOptionRounds.round, meal.voteRound));

export async function currentRound(tx: Tx, meal: MealRow): Promise<RoundRow | null> {
  const [row] = await tx.select().from(s.mealOptionRounds).where(roundIs(meal));
  return row ?? null;
}

/**
 * «Annulla» of a decision (§3.3, A.4), already checked: the options open again, the people are the
 * ones of before, and so is the deadline when it is still ahead; past, one decides by hand. A spin
 * of the wheel stays in the history as undone (§6.4).
 */
export async function undoDecision(tx: Tx, ctx: OptionContext, meal: MealRow): Promise<void> {
  // The meal and the chosen option have the same recipe: deleting it writes on both, in another order.
  await holdRecipes(tx, [meal.recipeId]);
  const round = await currentRound(tx, meal);
  const { servings, servingsFollowTable } = Snapshot.parse(round?.decisionSnapshot);
  const changes = reopenRound(await roundOptions(tx, meal), meal.voteRound);
  await tx
    .update(s.meals)
    .set({ kind: "undecided", recipeId: null, title: UNDECIDED_TITLE, servings, servingsFollowTable, ...CLEAR_DECISION, updatedByPrincipalId: ctx.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.meals.id, meal.id));
  for (const c of changes) await tx.update(s.mealOptions).set({ status: c.status, closedAt: null }).where(eq(s.mealOptions.id, c.id));
  await tx
    .update(s.mealOptionRounds)
    .set({ closedAt: null, decidedHow: null, decidedByPrincipalId: null, chosenOptionId: null, decisionSnapshot: null, undoneAt: ctx.now })
    .where(roundIs(meal));
  await undoDraws(tx, meal, ctx.now);
  if (round?.closesAt) await setDeadline(tx, meal, round.closesAt > ctx.now ? { closeRule: round.closeRule!, closesAt: round.closesAt } : { closeRule: "manual", closesAt: null });
  await noteVoteEvent(tx, ctx.calendar.houseId, meal.id, ctx.principalId, { kind: "decision_undone", round: meal.voteRound });
}

// ---------------------------------------------------------------------------
// «Scarica i tuoi dati» (§11)
// ---------------------------------------------------------------------------

/**
 * Every option of the personal calendar, or the ones this person proposed in a house. Titles are
 * the saved ones: nothing is read from recipes that stopped being visible. `includeMeal` false
 * (someone no longer in the house): neither the day and place nor what became of the option.
 */
export async function exportOptions(db: Db, of: { ownerPrincipalId: string } | { houseId: string; proposedBy: string }, includeMeal = true) {
  const where = "houseId" in of ? and(eq(s.calendars.houseId, of.houseId), eq(s.mealOptions.proposedByPrincipalId, of.proposedBy)) : eq(s.calendars.ownerPrincipalId, of.ownerPrincipalId);
  const rows = await db
    .select({ date: s.meals.date, slot: s.meals.slot, round: s.mealOptions.round, kind: s.mealOptions.kind, title: s.mealOptions.title, status: s.mealOptions.status, createdAt: s.mealOptions.createdAt })
    .from(s.mealOptions)
    .innerJoin(s.meals, eq(s.meals.id, s.mealOptions.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(where, isNull(s.meals.deletedAt)))
    .orderBy(asc(s.meals.date), asc(s.mealOptions.createdAt), asc(s.mealOptions.position));
  return rows.map(({ date, slot, status, createdAt, ...r }) => ({ ...r, date: includeMeal ? date : null, slot: includeMeal ? slot : null, status: includeMeal ? status : null, createdAt: createdAt.toISOString() }));
}

/** The votes this person gave in a house (§11): the option's saved title, and when. `includeMeal` as above. */
export async function exportVotes(db: Db, houseId: string, memberId: string, includeMeal: boolean) {
  const rows = await db
    .select({ date: s.meals.date, slot: s.meals.slot, title: s.mealOptions.title, createdAt: s.mealOptionVotes.createdAt })
    .from(s.mealOptionVotes)
    .innerJoin(s.mealOptions, eq(s.mealOptions.id, s.mealOptionVotes.optionId))
    .innerJoin(s.meals, eq(s.meals.id, s.mealOptions.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(eq(s.calendars.houseId, houseId), eq(s.mealOptionVotes.houseMemberId, memberId), isNull(s.meals.deletedAt)))
    .orderBy(asc(s.meals.date), asc(s.mealOptionVotes.createdAt), asc(s.mealOptions.position));
  return rows.map((r) => ({ title: r.title, date: includeMeal ? r.date : null, slot: includeMeal ? r.slot : null, createdAt: r.createdAt.toISOString() }));
}
