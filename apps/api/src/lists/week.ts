import {
  LIST_HAND_RECIPES,
  LIST_PLAN_DAYS,
  QuoteRecipeInput,
  type CalendarShoppingPreview,
  type ProposedItem,
  type Recalculation,
} from "@boh/contracts";
import { recipeReadableBy, schema as s, type Database, type Tx } from "@boh/db";
import { calendarChanges, chooseMeals, daysFrom, eatenBy, freeEntriesOf, fromMeal, isPast, mealRef, mergeDays, missedMeals, type MealTag, type Need, type NextRecipe, type ShoppingChoice, updatedFromCalendar, weekdayIndex, zonedDate } from "@boh/domain";
import { and, asc, between, desc, eq, exists, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";
import type { Config } from "../config.ts";
import { AppError } from "../http/errors.ts";
import { loadVisibleContext } from "../pricing/visibility.ts";
import { computeNeed, computeProposal, planFor, type ListInputs, type ListRow, type Proposal, type StoredSelection } from "./service.ts";
import { earlierInputs, type Ahead } from "./reserved.ts";
import { calendarNow, freeEntriesNow, listedElsewhere, loadShoppingMeals, ownedBy, storedRecipes, type StoredRecipe, type StoredRecipes, withCalendar } from "./week-meals.ts";

/**
 * «La spesa della settimana» (docs/algoritmi/calendario.md §8): the recipes of a list from the
 * meals of a calendar, when it is made, when days are added and when the calendar changed.
 */

type Db = Database | Tx;
type RecipeInput = z.output<typeof QuoteRecipeInput>;
type CalendarRow = typeof s.calendars.$inferSelect;

/** Recalculation previews expire after 15 minutes (spec §15.3). */
const RECALC_TTL_MS = 15 * 60_000;

const invalid = (field: string, message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

const WEEKDAYS = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
/** «Spesa di sabato»: the day it is made, as people call it. */
export const weekListName = (now: Date): string => `Spesa di ${WEEKDAYS[weekdayIndex(zonedDate(now))]}`;

/** A recipe of the list to compute, with its meal; `gone` for one that was deleted, kept as it was. */
export interface PlannedRecipe {
  input: RecipeInput;
  meal: MealTag | null;
  gone: { title: string } | null;
  /** Its meal is not known, and nobody said it was added by hand (`relink`). */
  lost?: boolean;
}

export const asStored = (row: StoredRecipe): PlannedRecipe => ({ input: row.input, meal: row.meal, gone: row.recipeVersionId === null ? { title: row.title } : null, lost: row.lost ?? false });

const asPlanned = (next: NextRecipe<RecipeInput>): PlannedRecipe => {
  if (next.from === "list") return asStored(next.row as StoredRecipe);
  // The roundings were for the amounts of before.
  if (next.from === "servings") return { input: { ...next.row.input, targetYield: next.targetYield, quantityOverrides: [] }, meal: next.meal, gone: null };
  return { input: { ...next.input, selectedAlternativeIds: [], selectedOptionalIngredientIds: [], quantityOverrides: [] }, meal: next.meal, gone: null };
};

/** An open list being computed again, with its calendar: `withCalendar`. */
export interface ListBefore {
  list: ListRow;
  calendar: CalendarRow | null;
  unclear: ReadonlySet<string>;
}

/** The recipes that still ask for shopping: not deleted, their meal neither cooked nor of a day gone by. */
export function stillToCook(recipes: readonly PlannedRecipe[], stored: readonly StoredRecipe[], today: string) {
  const eaten = new Map(stored.flatMap((r) => (r.meal?.id && r.recipeVersionId && r.place && (r.cooked || isPast(r.place.date, today)) ? [[r.meal.id, r] as const] : [])));
  const pastOf = (r: PlannedRecipe) => (r.meal?.id ? eaten.get(r.meal.id) : undefined);
  return { live: recipes.filter((r) => !r.gone && !pastOf(r)), pastOf };
}

/**
 * Run the engine on the recipes that still exist and are still to cook, and put the others back in
 * their places: the meals of days gone by, and those already cooked, stay as history, as the list
 * had them, and need nothing from the pantry (docs/decisions.md, «Calendario, passo 6»). What was bought and never went in it
 * is compared with the meals gone by too, since they ate it: `withPast` (docs/algoritmi/spesa.md §8.1).
 */
export async function proposeRecipes(
  db: Database,
  config: Config,
  principalId: string,
  recipes: readonly PlannedRecipe[],
  stored: readonly StoredRecipe[],
  context: Omit<ListInputs, "recipes" | "allowedVersionIds">,
  before: ListBefore | null,
  now: Date,
  /** Whose days they are, for the meals before them that use the same pantry (spesa.md §4.4). */
  ahead: Ahead | null = before?.calendar ? { calendar: before.calendar, planDays: before.list.planDays, released: before.list.releasedMealIds, listId: before.list.id } : null,
): Promise<Proposal> {
  const allowedVersionIds = new Set(stored.flatMap((r) => (r.recipeVersionId ? [r.recipeVersionId] : [])));
  const today = zonedDate(now);
  const { live, pastOf } = stillToCook(recipes, stored, today);
  const inList = [...stored, ...recipes].flatMap((r) => (r.meal?.id ? [r.meal.id] : []));
  const earlier = ahead ? await earlierInputs(db, principalId, { ...ahead, pantryId: context.pantryId, inList }, today) : undefined;
  const { proposal } = await computeProposal(db, config, principalId, { ...context, earlier, recipes: live.map((r) => r.input), allowedVersionIds }, now);
  let next = 0;
  const selections = recipes.map((r, position): StoredSelection => {
    if (r.gone) return { position, recipeId: null, recipeVersionId: null, title: r.gone.title, input: r.input, meal: r.meal, lost: r.lost ?? false };
    const past = pastOf(r);
    if (past) return { position, recipeId: past.recipeId, recipeVersionId: past.recipeVersionId, title: past.title, input: past.input, meal: r.meal };
    return { ...proposal.selections[next++]!, position, meal: r.meal, lost: r.lost ?? false };
  });
  if (before && !before.calendar) return { ...proposal, selections };
  const items = proposal.items.map((i) => ({ ...i, countedFrom: today }));
  if (!before?.calendar) return { ...proposal, items, selections };

  const { list, calendar, unclear } = before;
  const mine = stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : []));
  const state = { ...(await calendarNow(db, calendar, list, mine, today)), unclear };
  const meals = new Map(state.meals.map((m) => [m.id, m]));
  const past = [
    // A skipped one ate nothing: what was bought for it is still there.
    ...recipes.flatMap((r) => pastOf(r) ?? []).filter((r) => !meals.get(r.meal!.id!)?.skipped).map((r) => ({ date: r.place!.date, input: asPlanned(eatenBy(r, meals.get(r.meal!.id!))).input })),
    ...missedMeals(stored, { days: list.planDays, excludedMealIds: list.excludedMealIds }, state).map((m) => ({ date: m.date, input: asPlanned(fromMeal(m)).input })),
  ];
  const withPast: Record<string, Need> = {};
  if (past.length) {
    const rows = await db.select({ content: s.shoppingItems.content }).from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, list.id), eq(s.shoppingItems.origin, "recipe")));
    const runs = new Map<number, Need>();
    for (const day of new Set(rows.map((r) => (r.content as ProposedItem | null)?.countedFrom ?? ""))) {
      const since = past.filter((m) => m.date >= day);
      if (since.length === 0) continue;
      // Days with the same meals after them have the same need.
      const need = runs.get(since.length) ?? (await computeNeed(db, config, principalId, { ...context, earlier, recipes: [...live.map((r) => r.input), ...since.map((m) => m.input)], allowedVersionIds }, now));
      runs.set(since.length, need);
      withPast[day] = need;
    }
  }
  return { ...proposal, items, selections, withPast };
}

/**
 * The recipes sent by the editor, matched with those of the list: the browser says which meal each
 * is for, never its version or people. Pages of before the calendar send no `mealId`: they are
 * matched by recipe. A meal of the list that is no longer there was taken out by hand, on purpose.
 */
export function matchRecipes(sent: ReadonlyArray<RecipeInput & { mealId?: string | null | undefined }>, stored: readonly StoredRecipe[], list: ListRow): { recipes: PlannedRecipe[]; excludedMealIds: string[] } {
  const free = new Set(stored);
  const matched = new Map<number, StoredRecipe>();
  const claim = (i: number, find: (r: StoredRecipe) => boolean) => {
    const row = [...free].find(find);
    if (row) {
      free.delete(row);
      matched.set(i, row);
    }
    return row;
  };
  sent.forEach((r, i) => {
    if (!r.mealId) return;
    if (!claim(i, (x) => x.meal?.id === r.mealId)) throw new AppError(409, "VERSION_CONFLICT", "La lista è cambiata nel frattempo. Ricarica la pagina e riprova.", { retryable: true, currentVersion: list.version });
  });
  sent.forEach((r, i) => {
    if (r.mealId) return;
    const same = (x: StoredRecipe) => x.input.recipeVersionId === r.recipeVersionId;
    if (r.mealId === null) claim(i, (x) => same(x) && !x.meal?.id);
    else claim(i, same);
  });
  const recipes = sent.map(({ mealId: _mealId, ...input }, i): PlannedRecipe => {
    const row = matched.get(i);
    if (row && row.recipeVersionId === null) return asStored(row);
    return { input, meal: row?.meal ?? null, gone: null, lost: row?.lost ?? false };
  });
  // A list may be left with no recipe: its rows written by hand and «Da ricomprare» stay (spesa.md §3.6).
  // The ones already in the list stay, however many: the limit is on those being added.
  const byHand = recipes.filter((r) => !r.meal).length;
  if (byHand > Math.max(LIST_HAND_RECIPES, stored.filter((r) => !r.meal).length)) throw invalid("recipes", `Al massimo ${LIST_HAND_RECIPES} ricette aggiunte a mano in una lista.`);
  const takenOut = [...free].flatMap((r) => (r.meal?.id ? [r.meal.id] : []));
  return { recipes, excludedMealIds: [...new Set([...list.excludedMealIds, ...takenOut])] };
}

/** The list's own pantry and store, for a computation the page did not choose them for. */
async function contextOf(db: Database, config: Config, principalId: string, list: ListRow) {
  if (list.salesContextId && !(await loadVisibleContext(db, config, list.salesContextId, principalId))) {
    throw invalid("salesContextId", "Questa lista usa un negozio che vede solo chi l'ha scelto. Scegline un altro in «Ricette e dosi», poi riprova.");
  }
  return { pantryId: list.pantryId, salesContextId: list.salesContextId, loyaltyEligibility: list.loyaltyEligibility, shoppingDate: list.shoppingDate, sufficiencyConfirmations: [], houseId: list.houseId };
}

export interface WeekRequest {
  from: string;
  to: string;
  /** Already in another open list, put in all the same. */
  include: readonly string[];
  /** Taken out by hand. */
  exclude?: readonly string[];
}

export interface WeekPlan {
  choice: ShoppingChoice;
  recipes: PlannedRecipe[];
  stored: StoredRecipe[];
  calendar: CalendarRow;
  plan: { calendarId: string; planDays: string[]; excludedMealIds: string[]; releasedMealIds: string[]; freeEntries: ShoppingChoice["freeEntries"] };
  /** The open list they go in, if it is already of a calendar. */
  before: ListBefore | null;
  /** Everything read from the calendar and the lists: the same again under the lock, or it changed. */
  fingerprint: string;
}

const NOTHING: StoredRecipes = { rows: [], unclear: new Set() };

async function chooseFrom(db: Db, calendar: CalendarRow, list: ListRow | null, stored: StoredRecipes, req: WeekRequest) {
  const meals = await loadShoppingMeals(db, calendar, between(s.meals.date, req.from, req.to));
  const listed = await listedElsewhere(db, calendar, meals.map((m) => m.id), list?.id ?? null);
  // One the list may already have is not added either: the list asks about it (`relink`).
  const inThisList = new Set([...stored.unclear, ...stored.rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : []))]);
  return { meals, listed, choice: chooseMeals(meals, { inThisList, listedElsewhere: new Set([...listed.sure.keys(), ...listed.maybe.keys()]), include: new Set(req.include), exclude: new Set(req.exclude) }) };
}

/**
 * What «Fai la spesa» would put in a new list, or add to `list` (§8.1).
 * `nothingLeft`: what to say when no meal is left to buy, for a page where meals can't be chosen.
 */
export async function weekPlan(db: Db, calendar: CalendarRow, target: ListRow | null, req: WeekRequest, nothingLeft?: string): Promise<WeekPlan> {
  // A list still tied to another owner's calendar starts again from this one.
  const { list, calendar: own } = target ? await withCalendar(db, target) : { list: null, calendar: null };
  const stored = list ? await storedRecipes(db, list, own) : NOTHING;
  const { choice } = await chooseFrom(db, calendar, list, stored, req);
  if (choice.take.length === 0) {
    const why =
      nothingLeft ??
      (choice.leaveOut.some((m) => req.exclude?.includes(m.id))
        ? "Non hai scelto nessun pasto."
        : choice.already.length
          ? "I pasti di questi giorni sono già in questa lista."
          : choice.leaveOut.length
            ? "I pasti di questi giorni sono già in un'altra lista aperta: per ricomprarli sceglili in «Scegli i pasti»."
            : "In questi giorni non c'è nessuna ricetta da comprare.");
    throw invalid("from", why);
  }
  const days = daysFrom(req.from, req.to);
  const planDays = mergeDays(list?.planDays ?? [], days);
  if (!planDays) throw invalid("to", `Una lista tiene al massimo ${LIST_PLAN_DAYS} giorni: fanne una nuova.`);
  const taken = new Set(choice.take.map((m) => m.id));
  const excludedMealIds = [...new Set([...(list?.excludedMealIds ?? []).filter((id) => !taken.has(id)), ...choice.leaveOut.map((m) => m.id)])];
  const plan = { calendarId: calendar.id, planDays, excludedMealIds, releasedMealIds: list?.releasedMealIds ?? [], freeEntries: await freeEntriesNow(db, calendar, planDays) };
  return {
    choice,
    recipes: [...stored.rows.map(asStored), ...choice.take.map((m) => asPlanned(fromMeal(m)))],
    stored: stored.rows,
    calendar,
    plan,
    before: list && own ? { list, calendar: own, unclear: stored.unclear } : null,
    fingerprint: JSON.stringify([choice, plan]),
  };
}

export async function proposeWeek(db: Database, config: Config, principalId: string, week: WeekPlan, list: ListRow | null, context: Omit<ListInputs, "recipes" | "allowedVersionIds">, now: Date): Promise<Proposal> {
  const ahead = { calendar: week.calendar, planDays: week.plan.planDays, released: week.plan.releasedMealIds, listId: list?.id ?? null };
  const proposal = await proposeRecipes(db, config, principalId, week.recipes, week.stored, list ? await contextOf(db, config, principalId, list) : context, week.before, now, ahead);
  return { ...proposal, plan: week.plan };
}

/** Under the calendar's lock: what was computed is still what the calendar says. */
export async function assertWeekUnchanged(tx: Tx, calendar: CalendarRow, list: ListRow | null, req: WeekRequest, week: WeekPlan) {
  const again = await weekPlan(tx, calendar, list, req).catch((err: unknown) => {
    if (err instanceof AppError && err.status === 422) return null;
    throw err;
  });
  if (again?.fingerprint !== week.fingerprint) {
    throw new AppError(409, "VERSION_CONFLICT", "Il calendario o le liste sono appena cambiati. Riprova.", { retryable: true });
  }
}

/**
 * Open lists the meals can be added to: of the same owner, from this calendar or from none (§8.1).
 * An owner has one calendar, so a list tied to another one is tied to somebody else's: none.
 */
export const canTakeMeals = (calendar: CalendarRow) => and(ownedBy(calendar), eq(s.shoppingLists.status, "active"), isNull(s.shoppingLists.roomId));

/**
 * A list of this calendar that takes the new meals of its days when it is opened (`autoRecalc`):
 * nothing of it is in the pantry yet, and it knows for which meals its recipes are.
 */
const takesMealsItself = (db: Db, calendar: CalendarRow) => {
  const { shoppingLists: l, shoppingItems: i, listRecipeSelections: r } = s;
  const inPantry = db.select({ id: i.id }).from(i).where(and(eq(i.listId, l.id), or(isNotNull(i.addedToPantryAt), isNotNull(i.addedToPantryEventId))));
  const lost = db.select({ id: r.id }).from(r).where(and(eq(r.listId, l.id), isNull(r.mealVersion), isNull(r.byHand)));
  return sql<boolean>`(${l.calendarId} is not distinct from ${calendar.id}::uuid and not ${exists(inPantry)} and not ${exists(lost)})`;
};

export async function weekPreview(db: Db, calendar: CalendarRow, target: ListRow | null, req: WeekRequest): Promise<CalendarShoppingPreview> {
  const { list, calendar: own } = target ? await withCalendar(db, target) : { list: null, calendar: null };
  const { choice, listed } = await chooseFrom(db, calendar, list, list ? await storedRecipes(db, list, own) : NOTHING, req);
  const rows = await db
    .select({ id: s.shoppingLists.id, name: s.shoppingLists.name, version: s.shoppingLists.version, planDays: s.shoppingLists.planDays, excluded: s.shoppingLists.excludedMealIds, auto: takesMealsItself(db, calendar) })
    .from(s.shoppingLists)
    .where(canTakeMeals(calendar))
    .orderBy(desc(s.shoppingLists.updatedAt), asc(s.shoppingLists.id));
  const lists = rows.map(({ planDays, excluded, auto, ...l }) =>
    auto ? { ...l, auto: { days: planDays, mealIds: choice.take.filter((m) => planDays.includes(m.date) && !excluded.includes(m.id)).map((m) => m.id) } } : l,
  );
  return {
    mealCount: choice.take.length,
    meals: choice.take.map(mealRef),
    freeEntries: choice.freeEntries,
    alreadyListed: choice.listed.map((m) => {
      const sure = listed.sure.get(m.id);
      return sure ? { meal: mealRef(m), lists: sure } : { meal: mealRef(m), lists: listed.maybe.get(m.id) ?? [], unsure: true };
    }),
    inThisList: choice.already.length,
    lists,
  };
}

/**
 * «Aggiorna la lista» (§8.3): the list's recipes brought up to its calendar, to preview.
 * `listedMealIds`: which of the unclear meals the list already has; the others go in.
 */
export async function proposeFromCalendar(db: Database, config: Config, principalId: string, row: ListRow, listedMealIds: readonly string[] | undefined, now: Date): Promise<Proposal> {
  const { list, calendar } = await withCalendar(db, row);
  if (!calendar) throw invalid("listId", "Questa lista non viene da un calendario.");
  let stored = await storedRecipes(db, list, calendar);
  const asked = stored.unclear.size > 0;
  if (asked) {
    if (!listedMealIds) throw invalid("listedMealIds", "Prima dicci quali di questi pasti sono già in lista.");
    const answered = await storedRecipes(db, list, calendar, new Set(listedMealIds));
    if (!answered) throw invalid("listedMealIds", "Hai segnato più pasti di quante volte la ricetta è in lista: togline qualcuno.");
    // The recipes still without a meal are now known to be on their own.
    stored = { ...answered, rows: answered.rows.map((r) => ({ ...r, lost: false })) };
  }
  const { rows } = stored;
  const plan = { days: list.planDays, excludedMealIds: list.excludedMealIds };
  const state = await calendarNow(db, calendar, list, rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), zonedDate(now));
  if (!asked && calendarChanges(rows, plan, state).length === 0) throw new AppError(409, "VERSION_CONFLICT", "La lista è già aggiornata con il calendario.", { retryable: false, currentVersion: list.version });
  // Said once that they are on their own: from now on they are like those added by hand.
  const known = rows.map((r) => (r.alone ? { ...r, lost: false } : r));
  const recipes = updatedFromCalendar(known, plan, state).map(asPlanned);
  const proposal = await proposeRecipes(db, config, principalId, recipes, rows, await contextOf(db, config, principalId, list), { list, calendar, unclear: stored.unclear }, now);
  return { ...proposal, confirmedMealIds: asked ? [...listedMealIds!] : [], plan: { freeEntries: freeEntriesOf(state.meals.filter((m) => list.planDays.includes(m.date))) } };
}

/**
 * Applying a preview that brings in meals: one that another open list took meanwhile would be
 * bought twice. The calendar is locked by the caller, like by every «Fai la spesa».
 */
export async function assertNotTakenMeanwhile(tx: Tx, list: ListRow, calendar: CalendarRow, proposal: Proposal) {
  // As the preview read them: a meal the list found again (`relink`) was in it already.
  const had = new Set([...(proposal.confirmedMealIds ?? []), ...(await storedRecipes(tx, list, calendar)).rows.map((r) => r.meal?.id)]);
  const added = proposal.selections.flatMap((x) => (x.meal?.id && !had.has(x.meal.id) ? [x.meal.id] : []));
  if (added.length === 0) return;
  if ((await listedElsewhere(tx, calendar, added, list.id)).sure.size > 0) {
    throw new AppError(409, "VERSION_CONFLICT", "Intanto un pasto è finito in un'altra lista. Rifai l'anteprima.", { retryable: true, currentVersion: list.version });
  }
}

/** Keep a proposal as the immutable preview of a recalculation (spec §15.3). */
export async function storeRecalculation(db: Database, list: ListRow, proposal: Proposal, inputSnapshot: unknown, now: Date): Promise<Recalculation> {
  const items = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
  const plan = await planFor(db, list.id, items, proposal);
  const expiresAt = new Date(now.getTime() + RECALC_TTL_MS);
  const [row] = await db
    .insert(s.listRecalculations)
    .values({
      listId: list.id,
      baseListVersion: list.version,
      pantryVersion: proposal.pantryVersion,
      inputSnapshot,
      proposedQuoteId: proposal.quoteId,
      proposal,
      proposedDiff: { changes: plan.changes, manualKept: plan.manualKept },
      expiresAt,
      createdAt: now,
    })
    .returning({ id: s.listRecalculations.id });
  return {
    recalculationId: row!.id,
    listId: list.id,
    baseListVersion: list.version,
    expiresAt: expiresAt.toISOString(),
    quoteId: proposal.quoteId,
    changes: plan.changes,
    manualKept: plan.manualKept,
    selections: proposal.selections.map((sel) => ({ title: sel.title, targetYield: sel.input.targetYield?.value ?? null })),
  };
}


/**
 * What the list would be now, computed with nothing asked (`autoRecalc`, owner's decision of
 * 24/12/2026): the recipes it has, each at its current version when it still reads the same way,
 * and the meals of its calendar as they are now. Meals the list can't tell are its own are not
 * guessed: the calendar part waits for the answer (`CalendarChanged`), the rest is computed.
 */
export async function proposeAuto(db: Database, config: Config, principalId: string, row: ListRow, now: Date): Promise<Proposal> {
  const { list, calendar } = await withCalendar(db, row);
  const stored = await storedRecipes(db, list, calendar);
  const { rows } = stored;
  let recipes = rows.map(asStored);
  let plan: Proposal["plan"];
  if (calendar && stored.unclear.size === 0) {
    const days = { days: list.planDays, excludedMealIds: list.excludedMealIds };
    const state = await calendarNow(db, calendar, list, rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), zonedDate(now));
    if (calendarChanges(rows, days, state).length > 0) {
      const known = rows.map((r) => (r.alone ? { ...r, lost: false } : r));
      recipes = updatedFromCalendar(known, days, state).map(asPlanned);
      plan = { freeEntries: freeEntriesOf(state.meals.filter((m) => list.planDays.includes(m.date))) };
    }
  }
  recipes = await atCurrentVersions(db, principalId, recipes);
  const proposal = await proposeRecipes(db, config, principalId, recipes, rows, await contextOf(db, config, principalId, list), { list, calendar, unclear: stored.unclear }, now);
  return { ...proposal, confirmedMealIds: [], ...(plan ? { plan } : {}) };
}

/**
 * A recipe edited after the list was made is computed at its new version, if the one computing can
 * read it and its yield is of the same kind (or unknown): people stay, and the choices of lines
 * (alternatives, optionals, roundings) follow the lines found again at the same place with the same
 * name; the others go, as when the recipe is replaced.
 */
async function atCurrentVersions(db: Database, principalId: string, recipes: PlannedRecipe[]): Promise<PlannedRecipe[]> {
  const ids = [...new Set(recipes.flatMap((r) => (r.gone ? [] : [r.input.recipeVersionId])))];
  if (ids.length === 0) return recipes;
  const old = alias(s.recipeVersions, "old_version");
  const found = await db
    .select({ from: old.id, fromKind: old.yieldKind, to: s.recipeVersions.id, toKind: s.recipeVersions.yieldKind })
    .from(old)
    .innerJoin(s.recipes, eq(s.recipes.id, old.recipeId))
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(inArray(old.id, ids), ne(s.recipes.currentVersionId, old.id), recipeReadableBy(principalId)));
  const moves = new Map(found.filter((f) => f.toKind === f.fromKind || f.toKind === "unknown").map((f) => [f.from, f.to]));
  if (moves.size === 0) return recipes;
  const lines = await db
    .select({ id: s.recipeIngredients.id, version: s.recipeIngredients.recipeVersionId, position: s.recipeIngredients.position, name: s.recipeIngredients.name })
    .from(s.recipeIngredients)
    .where(inArray(s.recipeIngredients.recipeVersionId, [...moves.keys(), ...moves.values()]));
  const at = new Map(lines.map((l) => [`${l.version}|${l.position}|${l.name}`, l.id]));
  const lineMap = new Map(lines.flatMap((l) => {
    const to = moves.get(l.version);
    const again = to ? at.get(`${to}|${l.position}|${l.name}`) : undefined;
    return again ? [[l.id, again] as const] : [];
  }));
  const keep = (ids: readonly string[]) => ids.flatMap((id) => (lineMap.has(id) ? [lineMap.get(id)!] : []));
  return recipes.map((r) => {
    const to = r.gone ? undefined : moves.get(r.input.recipeVersionId);
    if (!to) return r;
    const { input } = r;
    return {
      ...r,
      input: {
        ...input,
        recipeVersionId: to,
        selectedAlternativeIds: keep(input.selectedAlternativeIds),
        selectedOptionalIngredientIds: keep(input.selectedOptionalIngredientIds),
        quantityOverrides: input.quantityOverrides.flatMap((o) => (lineMap.has(o.lineId) ? [{ ...o, lineId: lineMap.get(o.lineId)! }] : [])),
      },
    };
  });
}
