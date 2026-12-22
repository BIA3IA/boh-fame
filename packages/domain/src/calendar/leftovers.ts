import { CALENDAR_LIMITS, type LeftoversProblem, type MealSlot } from "@boh/contracts";
import { addDays, compareMeals, daysBetween, slotIndex } from "./calendar.ts";

/**
 * «Avanzi: cucinare per domani» (docs/algoritmi/calendario.md §5): which leftovers their meal still
 * cooks for, and for how many people that makes. Pure.
 */

/** The live meal some leftovers come from. */
export interface LeftoversOrigin {
  date: string;
  slot: MealSlot;
  /** Open: only a recipe is cooked for later. */
  kind: string;
  skipped: boolean;
}

/** After its meal: the same day in a later place, or a following day. The order inside a place says nothing. */
const comesAfter = (left: { date: string; slot: MealSlot }, origin: { date: string; slot: MealSlot }) =>
  left.date > origin.date || (left.date === origin.date && slotIndex(left.slot) > slotIndex(origin.slot));

/** Where leftovers may be written: after their meal, at most seven days later. */
export function leftoversPlaceProblem(left: { date: string; slot: MealSlot }, origin: { date: string; slot: MealSlot }): "after" | "too_far" | null {
  if (!comesAfter(left, origin)) return "after";
  return daysBetween(origin.date, left.date) > CALENDAR_LIMITS.leftoversDays ? "too_far" : null;
}

/**
 * Why leftovers no longer count in the shopping and the cooking of their meal; null while they do.
 * They stay in the calendar all the same (§5), and count again when the reason goes.
 */
export function leftoversProblem(left: { date: string; slot: MealSlot }, origin: LeftoversOrigin | null): LeftoversProblem | null {
  if (!origin) return "gone";
  if (origin.kind === "undecided") return "undecided";
  if (origin.kind !== "recipe") return "gone";
  if (origin.skipped) return "skipped";
  return leftoversPlaceProblem(left, origin);
}

/** The leftovers a meal is cooked for too, in the calendar's order. */
export function countedLeftovers<L extends { date: string; slot: MealSlot; position: number }>(origin: LeftoversOrigin, leftovers: readonly L[]): L[] {
  return leftovers.filter((l) => leftoversProblem(l, origin) === null).sort(compareMeals);
}

/**
 * The people a meal buys and cooks for: its own and those of its leftovers (2 + 2 is 4). Once it is
 * cooked, those it was cooked for. null when its own are not known.
 */
export function peopleToCookFor(meal: { servings: number | null; cookedServings: number | null }, counted: ReadonlyArray<{ servings: number | null }>): number | null {
  if (meal.cookedServings !== null) return meal.cookedServings;
  if (meal.servings === null) return null;
  return counted.reduce((sum, l) => sum + (l.servings ?? 0), meal.servings);
}

/** «Avanzi di Carbonara», cut to what a title may be. */
export const leftoversTitle = (title: string): string => {
  const full = `Avanzi di ${title}`;
  return full.length <= 200 ? full : `${full.slice(0, 199).trimEnd()}…`;
};

/** The first proposal of «Cucina anche per un altro pasto»: the lunch of the day after. */
export const defaultLeftoversPlace = (origin: { date: string }): { date: string; slot: MealSlot } => ({ date: addDays(origin.date, 1), slot: "lunch" });
