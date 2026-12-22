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

/** Under the title of leftovers that count: where they come from, and what that means for the shopping. */
export function originText(origin: NonNullable<Meal["leftoversOf"]>): string {
  const from = `Dal pasto di ${mealWhenLong(origin)}`;
  if (origin.cooked) return `${from}, già cucinato: la spesa e la dispensa non cambiano.`;
  if (!origin.available) return `${from}. La sua ricetta non è più disponibile: la spesa non conta né quel pasto né questi avanzi.`;
  return `${from}: la spesa si fa lì, anche per questi.`;
}

/** «si cucina per 4», when it isn't just for who is at that meal. */
export const cookForText = (meal: Pick<Meal, "kind" | "cookFor" | "servings" | "cooked">): string | null =>
  meal.kind === "recipe" && meal.cookFor && meal.cookFor !== meal.servings ? `${meal.cooked ? "cucinato" : "si cucina"} per ${meal.cookFor}` : null;

/** What a meal moved in the calendar leaves behind: leftovers that no longer count. */
export const leftoversLost = (before: Pick<Meal, "leftovers">, after: Pick<Meal, "leftovers">): boolean => (after.leftovers?.length ?? 0) < (before.leftovers?.length ?? 0);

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
