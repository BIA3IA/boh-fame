import type { FreeEntry, MealSlot, RecipeYield as Yield, ShoppingCalendarChange, ShoppingMealRef } from "@boh/contracts";
import { LIST_PLAN_DAYS, WEEK_SHOPPING_DAYS } from "@boh/contracts";
import { compareMeals, daysBetween, writeWindow } from "../calendar/calendar.ts";
import { D } from "../decimal.ts";

/**
 * From the meals of a calendar to the recipes of a shopping list, and back: what changed in the
 * calendar since (docs/algoritmi/calendario.md §8, docs/algoritmi/spesa.md §3 and A.2). Pure.
 */

/** How much the original amounts are for. */
export type MealYield = Pick<Yield, "kind" | "value">;

/** A live meal as the shopping sees it. `kind` is open: one this version does not know is not bought for. */
export interface ShoppingMeal {
  id: string;
  date: string;
  slot: MealSlot;
  position: number;
  kind: string;
  title: string;
  /** Who it buys for: its people and those of its leftovers (calendario.md §5), or those it was cooked for. */
  servings: number | null;
  version: number;
  /** null when the recipe cannot be read where the meal is, or there is none. */
  recipe: { id: string; versionId: string; title: string; yield: MealYield } | null;
  /** Why a recipe meal has no recipe to read. */
  unavailable: "gone" | "not_shared" | null;
  /** «Ho cucinato» (calendario.md §9.1): eaten from what there was, whatever its day. */
  cooked: boolean;
  /** «Saltato» (§9.3): nobody ate it, and nobody is going to. */
  skipped: boolean;
  /** The part of `servings` that is for leftovers, by place; none when missing. */
  leftovers?: ReadonlyArray<{ date: string; slot: MealSlot; servings: number }>;
  /** Leftovers their meal cooks for: which one it is. Where it is bought, they are not «Non nella spesa». */
  cookedWith?: string | null;
}

type RecipeMeal = ShoppingMeal & { recipe: NonNullable<ShoppingMeal["recipe"]>; servings: number };

/** A meal to shop for: a recipe one can read, with its people. */
export const isToBuy = (m: ShoppingMeal): m is RecipeMeal => m.kind === "recipe" && m.recipe !== null && m.servings !== null;

export const mealRef = (m: ShoppingMeal): ShoppingMealRef => ({ id: m.id, date: m.date, slot: m.slot, title: m.recipe?.title ?? m.title });

/**
 * «Non nella spesa»: everything in those days that nothing is bought for (spesa.md §3.1). Leftovers are
 * bought for only with their meal: one of these, with a recipe to read, or one the list already has.
 */
export function freeEntriesOf(meals: readonly ShoppingMeal[], listed: ReadonlySet<string> = new Set()): FreeEntry[] {
  const bought = new Set([...listed, ...meals.filter(isToBuy).map((m) => m.id)]);
  return meals
    .filter((m) => !bought.has(m.id) && !(m.cookedWith && bought.has(m.cookedWith)))
    .sort(compareMeals)
    .map((m) => ({ ...mealRef(m), reason: m.kind === "free" ? "free" : m.kind === "recipe" ? (m.unavailable ?? "gone") : "other" }));
}

/**
 * The people of a meal as the yield asked of its recipe (spesa.md §3.2): null, the original
 * amounts, when they are the same or when the yield is not in people («1 teglia»), which cannot
 * be scaled to a number of people without guessing.
 */
export function mealTarget(servings: number | null, original: MealYield): { kind: "servings"; value: string } | null {
  if (servings === null || original.kind !== "servings" || original.value === null) return null;
  return new D(original.value).eq(servings) ? null : { kind: "servings", value: String(servings) };
}

/** A calendar meal as the list took it. `id` is null once the meal is deleted for good. */
export interface MealTag {
  id: string | null;
  version: number;
  servings: number | null;
}

/** A recipe of the list; `meal` is null when it was added by hand. */
export interface ListedRecipe<I extends { recipeVersionId: string }> {
  title: string;
  /** null when the recipe was deleted. */
  recipeId: string | null;
  /** Of the version in the list, which may be older than the current one; null when deleted. */
  yield: MealYield | null;
  input: I;
  meal: MealTag | null;
  /** In a calendar list, a recipe without a meal that nobody said was added by hand: see `relink`. */
  lost?: boolean;
  /** Lost, and no meal of the calendar can be the one it was for. */
  alone?: boolean;
}

export interface ListPlan {
  days: readonly string[];
  excludedMealIds: readonly string[];
}

export interface CalendarNow {
  /** The live meals of the plan's days, and those of the list wherever they are now. */
  meals: readonly ShoppingMeal[];
  /** Meals in another open list of the same owner: already bought for, not new. */
  listedElsewhere: ReadonlySet<string>;
  /** Meals that may already be behind a recipe of the list (`relink`): asked about, never added alone. */
  unclear?: ReadonlySet<string>;
  today: string;
}

/** A meal of a day gone by (in Rome): history, it needs no shopping (calendario.md §8.3). */
export const isPast = (date: string, today: string): boolean => date < today;

/** Nothing more to buy for it: its day is gone, or it was cooked before that. */
const isEaten = (m: ShoppingMeal, today: string): boolean => m.cooked || isPast(m.date, today);

/** What to do with one recipe of the list after the calendar changed. */
type Verdict<I extends { recipeVersionId: string }> =
  | { kind: "same" }
  | { kind: "removed"; meal: ShoppingMeal | null }
  | { kind: "servings"; meal: RecipeMeal; before: number; row: ListedRecipe<I> }
  | { kind: "recipe"; meal: RecipeMeal };

function judge<I extends { recipeVersionId: string }>(row: ListedRecipe<I>, days: ReadonlySet<string>, byId: ReadonlyMap<string, ShoppingMeal>, now: CalendarNow): Verdict<I> {
  if (!row.meal) return { kind: "same" };
  const meal = row.meal.id === null ? undefined : byId.get(row.meal.id);
  if (!meal) return { kind: "removed", meal: null };
  // Cooking after the shopping is what it is for; a skipped one is taken off by hand (§8.3).
  if (meal.cooked || meal.skipped) return { kind: "same" };
  // Moved out of the days, or no longer a recipe meal (put back to decide): nothing to buy for it.
  if (!days.has(meal.date) || meal.kind !== "recipe") return { kind: "removed", meal };
  // The recipe is gone or no longer shared: the rows stay as they were (condivisione.md §6.2).
  if (!isToBuy(meal)) return { kind: "same" };
  // Eaten, whatever one writes about it now.
  if (isPast(meal.date, now.today)) return { kind: "same" };
  if (meal.recipe.id !== row.recipeId) return { kind: "recipe", meal };
  return otherPeople(row, meal) ? { kind: "servings", meal, before: row.meal.servings!, row } : { kind: "same" };
}

/** People only matter when the amounts follow them. */
const otherPeople = (row: ListedRecipe<{ recipeVersionId: string }>, meal: RecipeMeal): boolean =>
  !!row.meal && row.meal.servings !== null && meal.servings !== row.meal.servings && row.yield?.kind === "servings";

/**
 * What a meal gone by or cooked ate, for the sums only (spesa.md §8.1): the recipe and the people the calendar
 * says now, which may have changed after the list was made. `meal`: undefined when it can't be read.
 */
export function eatenBy<I extends { recipeVersionId: string }>(row: ListedRecipe<I>, meal: ShoppingMeal | undefined): NextRecipe<I> {
  if (!meal || !isToBuy(meal)) return { from: "list", row };
  if (meal.recipe.id !== row.recipeId) return fromMeal(meal);
  return otherPeople(row, meal) ? { from: "servings", row, targetYield: mealTarget(meal.servings, row.yield!), meal: tagOf(meal) } : { from: "list", row };
}

/** Recipe meals of the list's days that are not in it, though nobody left them out: those to come, or those eaten. Never a skipped one. */
function notListed(rows: readonly ListedRecipe<{ recipeVersionId: string }>[], plan: ListPlan, now: CalendarNow, eaten: boolean): RecipeMeal[] {
  const days = new Set(plan.days);
  const known = new Set([...plan.excludedMealIds, ...rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : []))]);
  return now.meals
    .filter(isToBuy)
    .filter((m) => days.has(m.date) && !m.skipped && isEaten(m, now.today) === eaten && !known.has(m.id) && !now.listedElsewhere.has(m.id) && !now.unclear?.has(m.id))
    .sort(compareMeals);
}

/** A meal written on a day already past is a note of what one ate, not something to buy. */
const newMeals = (rows: readonly ListedRecipe<{ recipeVersionId: string }>[], plan: ListPlan, now: CalendarNow) => notListed(rows, plan, now, false);

/** Meals that went by before the list took them: they may have eaten what it had bought (spesa.md §8.1). */
export const missedMeals = (rows: readonly ListedRecipe<{ recipeVersionId: string }>[], plan: ListPlan, now: CalendarNow) => notListed(rows, plan, now, true);

const changed = (m: ShoppingMeal) => ({ ...mealRef(m) });

/**
 * «Il calendario è cambiato» (calendario.md §8.3): new meals in the days, meals taken away or moved
 * out, other people, another recipe. Silent on what the table says nothing about: meals left out on
 * purpose, recipes no longer readable, moves inside the days, notes, comments, new recipe versions.
 */
export function calendarChanges<I extends { recipeVersionId: string }>(rows: readonly ListedRecipe<I>[], plan: ListPlan, now: CalendarNow): ShoppingCalendarChange[] {
  const days = new Set(plan.days);
  const byId = new Map(now.meals.map((m) => [m.id, m]));
  const out: ShoppingCalendarChange[] = newMeals(rows, plan, now).map((m) => ({ kind: "added", meal: changed(m) }));
  for (const row of rows) {
    const v = judge(row, days, byId, now);
    if (v.kind === "removed") out.push({ kind: "removed", meal: v.meal ? { ...changed(v.meal), title: row.title } : { id: null, date: null, slot: null, title: row.title } });
    else if (v.kind === "servings") out.push({ kind: "servings", meal: changed(v.meal), before: v.before, after: v.meal.servings });
    else if (v.kind === "recipe") out.push({ kind: "recipe", meal: changed(v.meal), before: row.title });
  }
  for (const row of rows) if (row.alone) out.push({ kind: "alone", meal: { id: null, date: null, slot: null, title: row.title } });
  for (const m of now.meals) if (now.unclear?.has(m.id)) out.push({ kind: "unclear", meal: changed(m) });
  return out;
}

/** A calendar can still change while its last day is in the window of the writes; after that there is nothing to compare. */
export const comparesWithCalendar = (days: readonly string[], today: string): boolean => days.some((d) => d >= writeWindow(today).from);

export interface NewInput {
  recipeVersionId: string;
  targetYield: ReturnType<typeof mealTarget>;
}

export type NextRecipe<I extends { recipeVersionId: string }> =
  /** As it is in the list. */
  | { from: "list"; row: ListedRecipe<I> }
  /** The same recipe and choices, for other people. */
  | { from: "servings"; row: ListedRecipe<I>; targetYield: ReturnType<typeof mealTarget>; meal: MealTag }
  /** A meal's recipe, with its first choices. */
  | { from: "calendar"; input: NewInput; meal: MealTag };

const tagOf = (m: RecipeMeal): MealTag => ({ id: m.id, version: m.version, servings: m.servings });

/** A meal as a new recipe of the list. */
export const fromMeal = (m: RecipeMeal): Extract<NextRecipe<never>, { from: "calendar" }> => ({
  from: "calendar",
  input: { recipeVersionId: m.recipe.versionId, targetYield: mealTarget(m.servings, m.recipe.yield) },
  meal: tagOf(m),
});

/**
 * The recipes of the list brought up to the calendar («Aggiorna la lista»): exactly the changes
 * `calendarChanges` tells, nothing else. Recipes added by hand stay.
 */
export function updatedFromCalendar<I extends { recipeVersionId: string }>(rows: readonly ListedRecipe<I>[], plan: ListPlan, now: CalendarNow): NextRecipe<I>[] {
  const days = new Set(plan.days);
  const byId = new Map(now.meals.map((m) => [m.id, m]));
  const out: NextRecipe<I>[] = [];
  for (const row of rows) {
    const v = judge(row, days, byId, now);
    if (v.kind === "same") out.push({ from: "list", row });
    else if (v.kind === "recipe") out.push(fromMeal(v.meal));
    else if (v.kind === "servings") out.push({ from: "servings", row, targetYield: mealTarget(v.meal.servings, row.yield!), meal: tagOf(v.meal) });
  }
  return [...out, ...newMeals(rows, plan, now).map((m) => fromMeal(m))];
}

/** The people the list computes a recipe for; null when its yield is not in people. */
function peopleOf(row: { yield: MealYield | null; input: { targetYield?: { kind: string; value: string } | null | undefined } }): number | null {
  const value = row.input.targetYield?.kind === "servings" ? row.input.targetYield.value : row.yield?.kind === "servings" && !row.input.targetYield ? row.yield.value : null;
  return value === null ? null : new D(value).toNumber();
}

type Relinkable = ListedRecipe<{ recipeVersionId: string; targetYield?: { kind: string; value: string } | null | undefined }>;

/**
 * Recipes that lost their meal: a version of before the calendar rewrote the list without the
 * columns it doesn't know (calendario.md §8.3, docs/deploy.md). They get their meal back only when
 * there is one way to do it: the same recipe for the same people, with no more meals than recipes;
 * or one recipe left and one meal left. Otherwise the meals are `unclear`, to ask about: added,
 * they could be bought twice; left out, not at all.
 *
 * `listed`: the answer, meals said to be already in the list. Null when they are more than the
 * recipes they could be. With an answer nothing is unclear any more.
 */
export function relink<R extends Relinkable>(rows: readonly R[], plan: ListPlan, now: Pick<CalendarNow, "meals" | "listedElsewhere">, listed?: ReadonlySet<string>): { rows: R[]; unclear: Set<string> } | null {
  const out = [...rows];
  const lost = new Set(out.flatMap((r, i) => (r.lost && !r.meal && r.recipeId ? [i] : [])));
  const unclear = new Set<string>();
  if (lost.size === 0) return { rows: out, unclear };
  const days = new Set(plan.days);
  const known = new Set([...plan.excludedMealIds, ...rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : []))]);
  // Past meals too: one that is not found again would count as a recipe added by hand.
  const free = new Set(now.meals.filter(isToBuy).filter((m) => days.has(m.date) && !known.has(m.id) && !now.listedElsewhere.has(m.id)).sort(compareMeals));
  const attach = (i: number, m: RecipeMeal) => {
    const row = out[i]!;
    // The people of the list, so that a different number in the calendar is still told.
    out[i] = { ...row, lost: false, meal: { id: m.id, version: m.version, servings: peopleOf(row) ?? m.servings } };
    lost.delete(i);
    free.delete(m);
  };
  const samePeople = (i: number, m: RecipeMeal) => (peopleOf(out[i]!) ?? m.servings) === m.servings;

  for (const recipeId of new Set([...lost].map((i) => out[i]!.recipeId!))) {
    const mine = () => [...lost].filter((i) => out[i]!.recipeId === recipeId);
    const meals = () => [...free].filter((m) => m.recipe.id === recipeId);
    for (const people of new Set(meals().map((m) => m.servings))) {
      const same = meals().filter((m) => m.servings === people);
      const at = mine().filter((i) => samePeople(i, same[0]!));
      if (at.length >= same.length) same.forEach((m, k) => attach(at[k]!, m));
    }
    if (mine().length === 1 && meals().length === 1) attach(mine()[0]!, meals()[0]!);
    if (listed) {
      // The answer is about the meals left unclear above: the others have found their recipe already.
      for (const m of meals().filter((x) => listed.has(x.id))) {
        const i = mine().find((x) => samePeople(x, m)) ?? mine()[0];
        if (i === undefined) return null;
        attach(i, m);
      }
      continue;
    }
    const left = meals();
    for (const i of mine()) if (left.length === 0) out[i] = { ...out[i]!, alone: true };
    if (mine().length > 0) for (const m of left) unclear.add(m.id);
  }
  return { rows: out, unclear };
}

export interface ShoppingChoice {
  /** Meals that go in, in the calendar's order. */
  take: RecipeMeal[];
  /** Out, on purpose: in another open list and not asked for, or taken out by hand. */
  leaveOut: RecipeMeal[];
  /** Every meal of the days in another open list, asked for or not. */
  listed: RecipeMeal[];
  /** Already in the list they would go in. */
  already: RecipeMeal[];
  freeEntries: FreeEntry[];
}

/** «Fai la spesa» (§8.1): which meals of the chosen days go in the list. */
export function chooseMeals(
  meals: readonly ShoppingMeal[],
  opts: { inThisList: ReadonlySet<string>; listedElsewhere: ReadonlySet<string>; include: ReadonlySet<string>; exclude?: ReadonlySet<string> },
): ShoppingChoice {
  // «Le voci ricetta non ancora cucinate» (§8.1).
  const toBuy = meals.filter(isToBuy).filter((m) => !m.cooked && !m.skipped).sort(compareMeals);
  const already = toBuy.filter((m) => opts.inThisList.has(m.id));
  const candidates = toBuy.filter((m) => !opts.inThisList.has(m.id));
  const listed = candidates.filter((m) => opts.listedElsewhere.has(m.id));
  const goesIn = (m: RecipeMeal) => !opts.exclude?.has(m.id) && (!opts.listedElsewhere.has(m.id) || opts.include.has(m.id));
  return {
    take: candidates.filter(goesIn),
    leaveOut: candidates.filter((m) => !goesIn(m)),
    listed,
    already,
    freeEntries: freeEntriesOf(meals),
  };
}

/** The days of one «Fai la spesa»: from today on, at most fourteen, in order. */
export function shoppingRangeProblem(from: string, to: string, today: string): "past" | "order" | "too_long" | null {
  if (from < today) return "past";
  if (to < from) return "order";
  return daysBetween(from, to) + 1 > WEEK_SHOPPING_DAYS ? "too_long" : null;
}

/** The days of a list after adding others to it; null when they are more than a list may hold. */
export function mergeDays(days: readonly string[], more: readonly string[]): string[] | null {
  const all = [...new Set([...days, ...more])].sort();
  return all.length > LIST_PLAN_DAYS ? null : all;
}
