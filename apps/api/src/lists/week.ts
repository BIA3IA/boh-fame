import {
  LIST_HAND_RECIPES,
  LIST_PLAN_DAYS,
  QuoteRecipeInput,
  type CalendarShoppingPreview,
  type Recalculation,
} from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { calendarChanges, chooseMeals, daysFrom, fromMeal, mealRef, mergeDays, type ListedRecipe, type MealTag, type NextRecipe, type ShoppingChoice, updatedFromCalendar, weekdayIndex, zonedDate } from "@boh/domain";
import { and, asc, between, desc, eq, isNull, or } from "drizzle-orm";
import type { z } from "zod";
import type { Config } from "../config.ts";
import { AppError } from "../http/errors.ts";
import { dec, loadVisibleContext } from "../pricing/visibility.ts";
import { computeProposal, mealTagOf, planFor, type ListInputs, type ListRow, type Proposal, type StoredSelection } from "./service.ts";
import { calendarNow, listedElsewhere, loadShoppingMeals, ownedBy } from "./week-meals.ts";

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
}

export interface StoredRecipe extends ListedRecipe<RecipeInput> {
  recipeVersionId: string | null;
}

/** The recipes of a list as stored, in order. */
export async function storedRecipes(db: Db, listId: string): Promise<StoredRecipe[]> {
  const rows = await db
    .select({ sel: s.listRecipeSelections, yieldKind: s.recipeVersions.yieldKind, yieldValue: s.recipeVersions.yieldValue })
    .from(s.listRecipeSelections)
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.listRecipeSelections.recipeVersionId))
    .where(eq(s.listRecipeSelections.listId, listId))
    .orderBy(asc(s.listRecipeSelections.position));
  return rows.map(({ sel, yieldKind, yieldValue }) => ({
    title: sel.title,
    recipeId: sel.recipeId,
    recipeVersionId: sel.recipeVersionId,
    yield: yieldKind ? { kind: yieldKind, value: dec(yieldValue) } : null,
    input: QuoteRecipeInput.parse(sel.input),
    meal: mealTagOf(sel),
  }));
}

const asStored = (row: StoredRecipe): PlannedRecipe => ({ input: row.input, meal: row.meal, gone: row.recipeVersionId === null ? { title: row.title } : null });

const asPlanned = (next: NextRecipe<RecipeInput>): PlannedRecipe => {
  if (next.from === "list") return asStored(next.row as StoredRecipe);
  // The roundings were for the amounts of before.
  if (next.from === "servings") return { input: { ...next.row.input, targetYield: next.targetYield, quantityOverrides: [] }, meal: next.meal, gone: null };
  return { input: { ...next.input, selectedAlternativeIds: [], selectedOptionalIngredientIds: [], quantityOverrides: [] }, meal: next.meal, gone: null };
};

/** Run the engine on the recipes that still exist and put the others back in their places. */
export async function proposeRecipes(
  db: Database,
  config: Config,
  principalId: string,
  recipes: readonly PlannedRecipe[],
  stored: readonly StoredRecipe[],
  context: Omit<ListInputs, "recipes" | "allowedVersionIds">,
  now: Date,
): Promise<Proposal> {
  const allowedVersionIds = new Set(stored.flatMap((r) => (r.recipeVersionId ? [r.recipeVersionId] : [])));
  const live = recipes.filter((r) => !r.gone);
  const { proposal } = await computeProposal(db, config, principalId, { ...context, recipes: live.map((r) => r.input), allowedVersionIds }, now);
  let next = 0;
  const selections = recipes.map(
    (r, position): StoredSelection =>
      r.gone ? { position, recipeId: null, recipeVersionId: null, title: r.gone.title, input: r.input, meal: r.meal } : { ...proposal.selections[next++]!, position, meal: r.meal },
  );
  return { ...proposal, selections };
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
    return { input, meal: row?.meal ?? null, gone: null };
  });
  if (recipes.length === 0 && !list.calendarId) throw invalid("recipes", "Una lista ha almeno una ricetta: per togliere tutto elimina la lista.");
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
  return { pantryId: list.pantryId, salesContextId: list.salesContextId, loyaltyEligibility: list.loyaltyEligibility, sufficiencyConfirmations: [] };
}

export interface WeekRequest {
  from: string;
  to: string;
  include: readonly string[];
}

export interface WeekPlan {
  choice: ShoppingChoice;
  recipes: PlannedRecipe[];
  stored: StoredRecipe[];
  plan: { calendarId: string; planDays: string[]; excludedMealIds: string[]; freeEntries: ShoppingChoice["freeEntries"] };
  /** Everything read from the calendar and the lists: the same again under the lock, or it changed. */
  fingerprint: string;
}

async function chooseFrom(db: Db, calendar: CalendarRow, list: ListRow | null, stored: readonly StoredRecipe[], req: WeekRequest) {
  const meals = await loadShoppingMeals(db, calendar, between(s.meals.date, req.from, req.to));
  const listed = await listedElsewhere(db, calendar, meals.map((m) => m.id), list?.id ?? null);
  const inThisList = new Set(stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])));
  return { meals, listed, choice: chooseMeals(meals, { inThisList, listedElsewhere: new Set(listed.keys()), include: new Set(req.include) }) };
}

/** What «Fai la spesa» would put in a new list, or add to `list` (§8.1). */
export async function weekPlan(db: Db, calendar: CalendarRow, list: ListRow | null, req: WeekRequest): Promise<WeekPlan> {
  const stored = list ? await storedRecipes(db, list.id) : [];
  const { choice } = await chooseFrom(db, calendar, list, stored, req);
  if (choice.take.length === 0) {
    const why = choice.already.length
      ? "I pasti di questi giorni sono già in questa lista."
      : choice.leaveOut.length
        ? "I pasti di questi giorni sono già in un'altra lista aperta: per ricomprarli scegli «Metti lo stesso»."
        : "In questi giorni non c'è nessuna ricetta da comprare.";
    throw invalid("from", why);
  }
  const days = daysFrom(req.from, req.to);
  const planDays = mergeDays(list?.planDays ?? [], days);
  if (!planDays) throw invalid("to", `Una lista tiene al massimo ${LIST_PLAN_DAYS} giorni: fanne una nuova.`);
  const taken = new Set(choice.take.map((m) => m.id));
  const excludedMealIds = [...new Set([...(list?.excludedMealIds ?? []).filter((id) => !taken.has(id)), ...choice.leaveOut.map((m) => m.id)])];
  // The free entries of the days added replace those of the same days; the other days keep theirs.
  const before = ((list?.freeEntries ?? []) as ShoppingChoice["freeEntries"]).filter((e) => !days.includes(e.date));
  const freeEntries = [...before, ...choice.freeEntries].sort((a, b) => a.date.localeCompare(b.date));
  const plan = { calendarId: calendar.id, planDays, excludedMealIds, freeEntries };
  return {
    choice,
    recipes: [...stored.map(asStored), ...choice.take.map((m) => asPlanned(fromMeal(m)))],
    stored,
    plan,
    fingerprint: JSON.stringify([choice, plan]),
  };
}

export async function proposeWeek(db: Database, config: Config, principalId: string, week: WeekPlan, list: ListRow | null, context: Omit<ListInputs, "recipes" | "allowedVersionIds">, now: Date): Promise<Proposal> {
  const proposal = await proposeRecipes(db, config, principalId, week.recipes, week.stored, list ? await contextOf(db, config, principalId, list) : context, now);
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

/** Open lists the meals can be added to: of the same owner, from this calendar or from none (§8.1). */
export const canTakeMeals = (calendar: CalendarRow) =>
  and(ownedBy(calendar), eq(s.shoppingLists.status, "active"), isNull(s.shoppingLists.roomId), or(isNull(s.shoppingLists.calendarId), eq(s.shoppingLists.calendarId, calendar.id)));

export async function weekPreview(db: Db, calendar: CalendarRow, list: ListRow | null, req: WeekRequest): Promise<CalendarShoppingPreview> {
  const stored = list ? await storedRecipes(db, list.id) : [];
  const { choice, listed } = await chooseFrom(db, calendar, list, stored, req);
  const lists = await db
    .select({ id: s.shoppingLists.id, name: s.shoppingLists.name, version: s.shoppingLists.version })
    .from(s.shoppingLists)
    .where(canTakeMeals(calendar))
    .orderBy(desc(s.shoppingLists.updatedAt), asc(s.shoppingLists.id));
  return {
    mealCount: choice.take.length,
    freeEntries: choice.freeEntries,
    alreadyListed: choice.listed.map((m) => ({ meal: mealRef(m), lists: listed.get(m.id) ?? [] })),
    inThisList: choice.already.length,
    lists,
  };
}

/** «Aggiorna la lista» (§8.3): the list's recipes brought up to its calendar, to preview. */
export async function proposeFromCalendar(db: Database, config: Config, principalId: string, list: ListRow, now: Date): Promise<Proposal> {
  const [calendar] = list.calendarId ? await db.select().from(s.calendars).where(eq(s.calendars.id, list.calendarId)) : [];
  if (!calendar) throw invalid("listId", "Questa lista non viene da un calendario.");
  const stored = await storedRecipes(db, list.id);
  const plan = { days: list.planDays, excludedMealIds: list.excludedMealIds };
  const state = await calendarNow(db, calendar, list, stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), zonedDate(now));
  if (calendarChanges(stored, plan, state).length === 0) throw new AppError(409, "VERSION_CONFLICT", "La lista è già aggiornata con il calendario.", { retryable: false, currentVersion: list.version });
  const recipes = updatedFromCalendar(stored, plan, state).map(asPlanned);
  const proposal = await proposeRecipes(db, config, principalId, recipes, stored, await contextOf(db, config, principalId, list), now);
  const days = new Set(list.planDays);
  const { freeEntries } = chooseMeals(state.meals.filter((m) => days.has(m.date)), { inThisList: new Set(), listedElsewhere: new Set(), include: new Set() });
  return { ...proposal, plan: { freeEntries } };
}

/**
 * Applying a preview that brings in meals: one that another open list took meanwhile would be
 * bought twice. The calendar is locked by the caller, like by every «Fai la spesa».
 */
export async function assertNotTakenMeanwhile(tx: Tx, list: ListRow, calendar: CalendarRow, proposal: Proposal) {
  const had = new Set((await tx.select({ mealId: s.listRecipeSelections.mealId }).from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, list.id))).map((r) => r.mealId));
  const added = proposal.selections.flatMap((x) => (x.meal?.id && !had.has(x.meal.id) ? [x.meal.id] : []));
  if (added.length === 0) return;
  if ((await listedElsewhere(tx, calendar, added, list.id)).size > 0) {
    throw new AppError(409, "VERSION_CONFLICT", "Intanto un pasto è finito in un'altra lista. Rifai l'anteprima.", { retryable: true, currentVersion: list.version });
  }
}

/** Keep a proposal as the immutable preview of a recalculation (spec §15.3). */
export async function storeRecalculation(db: Database, list: ListRow, proposal: Proposal, inputSnapshot: unknown, now: Date): Promise<Recalculation> {
  const items = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
  const plan = await planFor(db, items, proposal);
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

