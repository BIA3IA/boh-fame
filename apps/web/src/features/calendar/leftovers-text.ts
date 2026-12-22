import type { LeftoversProblem, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { dayLong, SLOT_IN_SENTENCE } from "./data.ts";

/** «lunedì 21 dicembre, a cena» */
export const mealWhenLong = (m: { date: string; slot: MealSlot }) => `${dayLong(m.date)}, ${SLOT_IN_SENTENCE[m.slot]}`;

const WHY: Record<Exclude<LeftoversProblem, "gone">, string> = {
  after: "è dopo gli avanzi",
  too_far: `è più di ${CALENDAR_LIMITS.leftoversDays} giorni prima`,
  undecided: "è da decidere",
  skipped: "è saltato",
};

/** Why the shopping no longer counts some leftovers (§5), or null while it does. */
export function originProblemText(meal: Pick<Meal, "leftoversProblem" | "leftoversOf">): string | null {
  const p = meal.leftoversProblem;
  if (!p) return null;
  if (p === "gone") return "Il pasto d'origine non c'è più: la spesa non conta questi avanzi.";
  return `Il pasto d'origine${meal.leftoversOf ? `, ${mealWhenLong(meal.leftoversOf)},` : ""} ${WHY[p]}: la spesa non conta questi avanzi.`;
}

/** The same on a tile. */
export function originSign(meal: Pick<Meal, "leftoversProblem">): string | null {
  const p = meal.leftoversProblem;
  if (!p) return null;
  return p === "gone" ? "Senza pasto d'origine" : `Il pasto d'origine ${WHY[p]}`;
}

/** «2 + 2 per martedì»: the people of a meal bought with its leftovers. */
export function splitText(split: { own: number; leftovers: ReadonlyArray<{ date: string; servings: number }> }, dayName: (iso: string) => string): string {
  return [String(split.own), ...split.leftovers.map((l) => `${l.servings} per ${dayName(l.date)}`)].join(" + ");
}

/** «1 pasto», in the summary of «Cucina anche per un altro pasto»: where and when are inside, there is no room here. */
export const leftoversSummary = (meal: Pick<Meal, "leftovers">): string => {
  const n = meal.leftovers?.length ?? 0;
  return n === 0 ? "avanzi" : n === 1 ? "1 pasto" : `${n} pasti`;
};
