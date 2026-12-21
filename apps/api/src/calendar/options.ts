import type { HistoricalOption, MealDecision, MealOption, MealVote, MealWarning, MemberRef, OptionHistory, OptionInput } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { closeRound, optionsPerPerson, proposalsOpenOn, proposeOption, recipeOptionKey, reopenRound, textOptionKey } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import { recipeAllowedIn, visibleRecipe, type CalendarRow } from "./access.ts";
import { noteVoteEvent } from "./comments.ts";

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

const ref = (principalId: string | null, name: string | null, state: string | null): MemberRef => ({ name: principalId ? name : null, inHouse: principalId !== null && state === "active" });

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
    proposedBy: r.houseId ? ref(o.proposedByPrincipalId, r.proposerName, r.proposerState) : null,
    mine: r.houseId === null || o.proposedByPrincipalId === principalId,
    selectable: o.kind === "free" || available,
  };
}

/** What a meal carries about its options: the open round, how it was decided, how many were discarded. */
export interface MealChoice {
  vote: MealVote | null;
  decided: MealDecision | null;
  discardedCount: number;
}

/** Kept in «Opzioni scartate»: the discarded ones, and the withdrawn ones someone else had voted for (§4.3). */
const inHistory = or(eq(s.mealOptions.status, "discarded"), and(eq(s.mealOptions.status, "withdrawn"), s.mealOptions.keepInHistory));

/**
 * The options, the decision and the count of the discarded ones for the meals on screen.
 * `versionsOf`: the recipe versions of a meal's open options, for the table's warnings, which come
 * back in `choiceOf`. Meals that were never to be decided cost no query.
 */
export async function loadMealChoices(db: Db, principalId: string, rows: readonly { meal: MealRow; houseId: string | null }[], today: string) {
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
  const discardedOf = new Map(counts.map((r) => [r.mealId, r.n]));

  const decidedIds = touched.filter((r) => r.meal.decidedAt !== null).map((r) => r.meal.id);
  const decisions = decidedIds.length
    ? await db
        .select({ mealId: s.meals.id, chosenKind: s.mealOptions.kind, chosenRecipeId: s.mealOptions.recipeId, chosenTitle: s.mealOptions.title, name: decider.displayName, state: decider.state })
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
    choiceOf(meal: MealRow, houseId: string | null, warnings: ReadonlyMap<string, MealWarning | null>): MealChoice {
      if (meal.voteRound === 0) return { vote: null, decided: null, discardedCount: 0 };
      const stillOpen = proposalsOpenOn(meal.date, today);
      const vote: MealVote | null =
        meal.kind === "undecided"
          ? {
              round: meal.voteRound,
              open: stillOpen,
              options: (openOf.get(meal.id) ?? []).map((r): MealOption => {
                const base = optionBase(r, principalId);
                return {
                  ...base,
                  warning: (r.currentVersionId && warnings.get(r.currentVersionId)) || null,
                  canWithdraw: stillOpen && base.mine,
                  canRemove: stillOpen && !base.mine && houseId !== null && managed.get(houseId) === true,
                };
              }),
            }
          : null;
      const d = decisionOf.get(meal.id);
      // Compared with the chosen option too: a version of before that changes the recipe after an
      // automatic rollback doesn't know it should clear the decision (A.9).
      const same = d !== undefined && d.chosenKind === meal.kind && (d.chosenKind === "recipe" ? d.chosenRecipeId === meal.recipeId : d.chosenTitle === meal.title);
      const decided: MealDecision | null =
        same && meal.decidedAt && meal.decidedHow && meal.decidedVersion !== null
          ? {
              round: meal.voteRound,
              how: meal.decidedHow,
              at: meal.decidedAt.toISOString(),
              by: houseId ? ref(meal.decidedByPrincipalId, d.name, d.state) : null,
              undoUntil: meal.version === meal.decidedVersion ? new Date(meal.decidedAt.getTime() + CALENDAR_LIMITS.decisionUndoMinutes * 60_000).toISOString() : null,
              decidedVersion: meal.decidedVersion,
            }
          : null;
      return { vote, decided, discardedCount: discardedOf.get(meal.id) ?? 0 };
    },
  };
}

/** «Opzioni scartate» (§7.1): the closed rounds, the latest first, and what was withdrawn in the open one. */
export async function loadOptionHistory(db: Db, principalId: string, meal: MealRow, houseId: string | null): Promise<OptionHistory> {
  const rows = await selectOptions(db, principalId, and(eq(s.mealOptions.mealId, meal.id), or(eq(s.mealOptions.status, "chosen"), inHistory)));
  const rounds = await db
    .select({ round: s.mealOptionRounds, name: decider.displayName, state: decider.state })
    .from(s.mealOptionRounds)
    .leftJoin(decider, houseId ? and(eq(decider.houseId, houseId), eq(decider.principalId, s.mealOptionRounds.decidedByPrincipalId)) : sql`false`)
    .where(and(eq(s.mealOptionRounds.mealId, meal.id), isNotNull(s.mealOptionRounds.closedAt)))
    .orderBy(desc(s.mealOptionRounds.round));
  const historical = (r: OptionSelectRow): HistoricalOption => ({
    ...optionBase(r, principalId),
    status: r.option.status as HistoricalOption["status"],
    closedAt: r.option.closedAt!.toISOString(),
    withdrawnBy: houseId && r.option.status === "withdrawn" ? ref(r.option.withdrawnByPrincipalId, r.withdrawerName, r.withdrawerState) : null,
    removed: r.option.status === "withdrawn" && r.option.withdrawnByPrincipalId !== r.option.proposedByPrincipalId,
  });
  const of = (round: number) => rows.filter((r) => r.option.round === round).map(historical);
  return {
    rounds: rounds.map(({ round: r, name, state }) => ({
      round: r.round,
      closedAt: r.closedAt!.toISOString(),
      how: r.decidedHow!,
      decidedBy: houseId ? ref(r.decidedByPrincipalId, name, state) : null,
      chosenOptionId: r.chosenOptionId,
      options: of(r.round),
    })),
    currentWithdrawn: meal.kind === "undecided" ? of(meal.voteRound) : [],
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

/** The recipe of an option where the meal is, or null when it can't be there any more. */
async function recipeOrNull(tx: Tx, ctx: Pick<OptionContext, "principalId" | "calendar">, recipeId: string | null) {
  if (!recipeId) return null;
  return visibleRecipe(tx, ctx.principalId, recipeId, ctx.calendar).catch((err: unknown) => {
    if (err instanceof AppError && err.status === 404) return null;
    throw err;
  });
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

const openRound = (tx: Tx, ctx: OptionContext, round: number) => tx.insert(s.mealOptionRounds).values({ mealId: ctx.mealId, round, openedAt: ctx.now, openedByPrincipalId: ctx.principalId });

const pastDay = () => new AppError(409, "VOTE_CLOSED", "Il giorno è passato: non si propone più. Scegliete cosa avete mangiato.");

/** One more option (§4.1, §4.4): what is there already comes back as it is, `created: false`. */
export async function addOption(tx: Tx, ctx: OptionContext, meal: { date: string; round: number }, option: NewOption): Promise<{ optionId: string; created: boolean }> {
  const open = (await openOptions(tx, ctx.mealId)).map((o) => ({ id: o.id, key: o.dedupeKey, proposer: o.proposedByPrincipalId }));
  const answer = proposeOption(open, { key: option.key, proposer: ctx.principalId }, { mealDate: meal.date, today: ctx.today, inHouse: ctx.calendar.houseId !== null });
  if (answer.kind === "duplicate") return { optionId: answer.id, created: false };
  if (answer.kind === "refused") throw answer.why === "past" ? pastDay() : optionsFull(answer.why);
  const optionId = await insertOption(tx, ctx, meal.round, option, { proposer: ctx.principalId });
  await noteVoteEvent(tx, ctx.calendar.houseId, ctx.mealId, ctx.principalId, { kind: "option_added", round: meal.round, optionId, title: option.title });
  return { optionId, created: true };
}

/** A withdrawn option back among the open ones, with the checks of a new proposal (A.3). */
export async function reopenWithdrawn(tx: Tx, ctx: OptionContext, meal: MealRow, option: OptionRow): Promise<{ optionId: string; created: boolean }> {
  const open = (await openOptions(tx, ctx.mealId)).map((o) => ({ id: o.id, key: o.dedupeKey, proposer: o.proposedByPrincipalId }));
  // The limit of four is the proposer's: who manages the house may be bringing back someone else's.
  const answer = proposeOption(open, { key: option.dedupeKey, proposer: option.proposedByPrincipalId ?? "" }, { mealDate: meal.date, today: ctx.today, inHouse: ctx.calendar.houseId !== null });
  if (answer.kind === "duplicate") return { optionId: answer.id, created: false };
  if (answer.kind === "refused") throw answer.why === "past" ? pastDay() : optionsFull(answer.why);
  if (option.kind === "recipe" && !(await recipeOrNull(tx, ctx, option.recipeId))) throw recipeUnavailable();
  await tx.update(s.mealOptions).set({ status: "open", closedAt: null, withdrawnByPrincipalId: null, keepInHistory: false }).where(eq(s.mealOptions.id, option.id));
  return { optionId: option.id, created: true };
}

/**
 * The first round of a meal just created `undecided` (also a copy): its line in the comments and
 * its options, each once. More than one person may open in a house is out of the limits, 422.
 */
export async function startVote(tx: Tx, ctx: OptionContext, options: readonly NewOption[], field: string): Promise<void> {
  const once = [...new Map(options.map((o) => [o.key, o])).values()];
  const max = optionsPerPerson(ctx.calendar.houseId !== null);
  if (once.length > max) {
    const message = `Al massimo ${max} opzioni a persona in un pasto di casa.`;
    throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });
  }
  await openRound(tx, ctx, 1);
  await noteVoteEvent(tx, ctx.calendar.houseId, ctx.mealId, ctx.principalId, { kind: "meal_undecided", round: 1 });
  for (const option of once) {
    const optionId = await insertOption(tx, ctx, 1, option, { proposer: ctx.principalId });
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
 * none, so in a house they start following the table. The caller checked the version and the state.
 */
export async function openAlternative(tx: Tx, ctx: OptionContext, meal: MealRow, option: NewOption): Promise<void> {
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
      updatedByPrincipalId: ctx.principalId,
      version: sql`${s.meals.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(eq(s.meals.id, meal.id));
  await openRound(tx, ctx, round);
  await insertOption(tx, ctx, round, was, { proposer: meal.createdByPrincipalId, wasMeal: true });
  const optionId = await insertOption(tx, ctx, round, option, { proposer: ctx.principalId });
  await noteVoteEvent(tx, ctx.calendar.houseId, meal.id, ctx.principalId, { kind: "vote_opened", round, optionId, title: option.title });
}

/** The meal no longer says how it was decided; its rounds do. */
export const CLEAR_DECISION = { decidedAt: null, decidedByPrincipalId: null, decidedHow: null, decidedVersion: null } as const;

/** What «Annulla» puts back (A.1); the deadline joins with step 4b. */
const Snapshot = z.object({ servings: z.int().nullable(), servingsFollowTable: z.boolean() });

async function roundOptions(tx: Tx, meal: MealRow) {
  return tx
    .select({ id: s.mealOptions.id, round: s.mealOptions.round, status: s.mealOptions.status })
    .from(s.mealOptions)
    .where(and(eq(s.mealOptions.mealId, meal.id), eq(s.mealOptions.round, meal.voteRound)));
}

/**
 * «Scegli questa» (§3.3, A.4): the same meal becomes the option's recipe or text, the option is
 * chosen, the others of the round discarded. `servingsOf`: the people when the meal has none yet.
 */
export async function decide(tx: Tx, ctx: OptionContext, meal: MealRow, option: OptionRow, servingsOf: (r: Awaited<ReturnType<typeof visibleRecipe>>) => number): Promise<void> {
  const recipe = option.kind === "recipe" ? await recipeOrNull(tx, ctx, option.recipeId) : null;
  if (option.kind === "recipe" && !recipe) throw recipeUnavailable();
  const changes = closeRound(await roundOptions(tx, meal), meal.voteRound, option.id);
  if (!changes) throw new Error("The chosen option is not open in this round");
  const how = "chosen" as const;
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
      decisionSnapshot: { servings: meal.servings, servingsFollowTable: meal.servingsFollowTable } satisfies z.infer<typeof Snapshot>,
    })
    .where(roundIs(meal));
  await noteVoteEvent(tx, ctx.calendar.houseId, meal.id, ctx.principalId, { kind: "decided", round: meal.voteRound, optionId: option.id, title, how, votes: null, tableMembers: null });
}

const roundIs = (meal: MealRow) => and(eq(s.mealOptionRounds.mealId, meal.id), eq(s.mealOptionRounds.round, meal.voteRound));

export async function currentRound(tx: Tx, meal: MealRow): Promise<RoundRow | null> {
  const [row] = await tx.select().from(s.mealOptionRounds).where(roundIs(meal));
  return row ?? null;
}

/** «Annulla» of a decision (§3.3, A.4), already checked: the options open again and the people are the ones of before. */
export async function undoDecision(tx: Tx, ctx: OptionContext, meal: MealRow): Promise<void> {
  const round = await currentRound(tx, meal);
  const before = Snapshot.parse(round?.decisionSnapshot);
  const changes = reopenRound(await roundOptions(tx, meal), meal.voteRound);
  await tx
    .update(s.meals)
    .set({ kind: "undecided", recipeId: null, title: UNDECIDED_TITLE, ...before, ...CLEAR_DECISION, updatedByPrincipalId: ctx.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
    .where(eq(s.meals.id, meal.id));
  for (const c of changes) await tx.update(s.mealOptions).set({ status: c.status, closedAt: null }).where(eq(s.mealOptions.id, c.id));
  await tx
    .update(s.mealOptionRounds)
    .set({ closedAt: null, decidedHow: null, decidedByPrincipalId: null, chosenOptionId: null, decisionSnapshot: null, undoneAt: ctx.now })
    .where(roundIs(meal));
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
