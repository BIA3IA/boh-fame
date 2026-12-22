import type { DecidedHow, Meal, MealDecision, MealOption, OptionHistory } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { queryOptions } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { authorLabel, gone } from "../houses/data.ts";

/** What the pages say about a meal to be decided (docs/algoritmi/calendario-proposte.md §12), without votes (step 4a). */

/** Under `calendars`, so whatever refreshes the week refreshes an open «Opzioni scartate» too. */
export const optionHistoryQuery = (mealId: string) =>
  queryOptions({
    queryKey: ["calendars", "option-history", mealId] as const,
    queryFn: ({ signal }) => api<OptionHistory>(`/meals/${encodeURIComponent(mealId)}/options/history`, { signal }),
    retry: (count, err) => !gone(err) && count < 2,
  });

export const optionsOf = (meal: Meal): MealOption[] => meal.vote?.options ?? [];

/** «1 opzione», «4 opzioni». */
export const optionsLabel = (n: number) => (n === 1 ? "1 opzione" : `${n} opzioni`);
/** The same on its tile in the week: «Da decidere», «3 proposte». */
export const proposalsLabel = (n: number) => (n === 1 ? "1 proposta" : `${n} proposte`);

/** Why an option can't be chosen: taken back by who shared it, or gone for everyone. */
export const optionUnavailable = (o: Pick<MealOption, "recipe">) => (o.recipe?.unavailable === "not_shared" ? "Ricetta non più condivisa con la casa" : "Ricetta non più disponibile");

/** The row in the week, under «Da decidere» (§12.1): «Carbonara · Vellutata · Risotto +1». */
export function optionsPreview(meal: Meal): string {
  const options = optionsOf(meal);
  if (options.length === 0) return meal.vote?.open && !meal.readOnly ? "Nessuna opzione: proponi qualcosa" : "Nessuna opzione";
  const more = options.length > 3 ? ` +${options.length - 3}` : "";
  return options.slice(0, 3).map((o) => o.title).join(" · ") + more;
}

const HOW: Record<Exclude<DecidedHow, "chosen">, string> = { vote: "Deciso col voto.", wheel: "Ha deciso la ruota.", deadline: "Deciso alla scadenza.", deadline_wheel: "Pari alla scadenza: ha deciso la ruota." };

/** «Scelto da Bianca.» under a decided meal (§12.3); nobody to name in one's own calendar. */
export function decidedLabel(d: Pick<MealDecision, "how" | "by">): string {
  if (d.how !== "chosen") return HOW[d.how];
  return d.by ? `Scelto da ${authorLabel(d.by)}.` : "Scelto tra le tue opzioni.";
}

/** Why one can't add another option, or null (§4.1, §12.2). */
export function addingProblem(meal: Meal): string | null {
  const options = optionsOf(meal);
  if (options.length >= CALENDAR_LIMITS.openOptionsPerMeal) return `Ci sono già ${CALENDAR_LIMITS.openOptionsPerMeal} opzioni: ritirane una o ${meal.houseId ? "scegliete" : "scegli"}.`;
  if (meal.houseId && options.filter((o) => o.mine).length >= CALENDAR_LIMITS.openOptionsPerPerson) {
    return `Hai già proposto ${CALENDAR_LIMITS.openOptionsPerPerson} opzioni: ritirane una per aggiungerne un'altra.`;
  }
  return null;
}

/** How many more options the reader can add now. */
export function roomForOptions(meal: Meal): number {
  const options = optionsOf(meal);
  const all = CALENDAR_LIMITS.openOptionsPerMeal - options.length;
  return Math.max(0, meal.houseId ? Math.min(all, CALENDAR_LIMITS.openOptionsPerPerson - options.filter((o) => o.mine).length) : all);
}

/** «Proponi un'alternativa» (§3.4): on a recipe or a free text, until the end of its day. */
export const canProposeAlternative = (meal: Meal, today: string) => (meal.kind === "recipe" || meal.kind === "free") && meal.date >= today;

/**
 * What goes away with a meal, for the question before «Elimina» (§7.3); empty: nothing to ask.
 * Comments keep their own words (calendario.md §4.4).
 */
export function deleteLines(meal: Meal): string[] {
  const lines: string[] = [];
  const open = optionsOf(meal).length;
  const comments = meal.comments?.count ?? 0;
  if (open > 0) lines.push(`${open === 1 ? "C'è una scelta aperta con 1 opzione" : `C'è una scelta aperta con ${open} opzioni`}: sparisce con il pasto.`);
  if (meal.discardedCount > 0) lines.push("Le opzioni scartate spariscono con il pasto.");
  if (comments > 0) lines.push(comments === 1 ? "C'è 1 commento: sparisce con il pasto." : `Ci sono ${comments} commenti: spariscono con il pasto.`);
  if (lines.length) lines.push(open === 0 && !meal.discardedCount ? "Con «Annulla» tornano anche loro." : "Con «Annulla» torna tutto.");
  return lines;
}

/** Whether a copy must ask which options go along (§7.3): more than one may propose, or one that can't be chosen any more. */
export function copyNeedsChoice(meal: Meal): boolean {
  const options = optionsOf(meal);
  return options.length > copyMax(meal) || options.some((o) => !o.selectable);
}
/** What a copy takes until one says otherwise: the first ones that fit. */
export const copyDefault = (meal: Meal): string[] =>
  optionsOf(meal)
    .filter((o) => o.selectable)
    .slice(0, copyMax(meal))
    .map((o) => o.id);
/** Of the options ticked, the ones that can still go: one withdrawn meanwhile leaves the choice by itself. */
export const stillCopyable = (meal: Meal, ids: readonly string[]): string[] => ids.filter((id) => optionsOf(meal).some((o) => o.id === id && o.selectable));
export const copyMax = (meal: Meal) => (meal.houseId ? CALENDAR_LIMITS.openOptionsPerPerson : CALENDAR_LIMITS.openOptionsPerMeal);
