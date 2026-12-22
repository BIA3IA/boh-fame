import type { CalendarFillPlace, CalendarFillResult, CalendarRule, CalendarSuggestion, MealSlot } from "@boh/contracts";
import { weekdayIndex } from "@boh/domain";
import { cap } from "../../lib/text.ts";
import { SLOT_FEMININE } from "./data.ts";
import { mealWhen } from "./shopping.ts";

/** What «Riempi i giorni vuoti» shows and says (docs/algoritmi/calendario.md §4.3, §13.5). */

/** A row of the preview: a place and its proposal, with what the page needs to ask for another. */
export interface FillRow {
  date: string;
  slot: MealSlot;
  suggestion: CalendarSuggestion | null;
  longerExist: boolean;
  /** Empty because of the rule of the place («Regole dei pasti»). */
  ruleExcludes: boolean;
  /** How many times it was asked again: the next one is another draw. */
  step: number;
  /** The recipes this place already showed, oldest first. */
  seen: string[];
  /** «Togli»: it stays in its row, to put back, and doesn't go in the calendar. */
  off: boolean;
  /** Once looked for among the longer ones, it stays without the limit of minutes. */
  anyTime: boolean;
  /** Filled by someone while the preview was open. */
  taken: boolean;
  /** Its rule changed but asking again didn't work, or stopped before it: «Riprova». */
  retry: boolean;
  /** What the last «Rigenera» had to say, when it changed nothing. */
  note: string | null;
}

export const fillRow = (p: CalendarFillPlace): FillRow => ({ ...p, ruleExcludes: p.ruleExcludes ?? false, step: 0, seen: p.suggestion ? [p.suggestion.recipe.id] : [], off: false, anyTime: false, taken: false, retry: false, note: null });

/** «Rigenera» can be asked 500 times for a place; past that the oldest ones seen are forgotten. */
const SEEN_MAX = 500;

/** The row after an answer to «Rigenera»: no place means it was filled, no recipe that there is nothing else. */
export function regenerated(before: FillRow, answer: CalendarFillPlace | undefined, anyTime: boolean): FillRow {
  const row = { ...before, retry: false };
  const step = Math.min(row.step + 1, SEEN_MAX);
  if (!answer) return { ...row, step, taken: true, note: null };
  if (!answer.suggestion) {
    // With a proposal on screen, the next «Rigenera» looks among the longer ones: the note says so.
    const nothingElse = answer.longerExist ? "Di veloce non c'è altro. «Rigenera» ora cerca anche tra quelle più lunghe." : "Non c'è altro da proporre qui.";
    const stillNothing = anyTime ? "Niente nemmeno tra quelle più lunghe." : "Ancora niente per questo posto.";
    return { ...row, step, longerExist: answer.longerExist, ruleExcludes: answer.ruleExcludes ?? false, note: row.suggestion ? nothingElse : stillNothing };
  }
  const id = answer.suggestion.recipe.id;
  return { ...row, step, anyTime, suggestion: answer.suggestion, longerExist: false, ruleExcludes: false, seen: [...row.seen.filter((x) => x !== id), id].slice(-SEEN_MAX), note: null };
}

/**
 * The places a change of rule may fill: those its rule had emptied. The rule of a day touches that
 * day of the week; the every-day one the days without their own. `rules`: as they are now.
 */
export const emptiedBy = (rows: readonly FillRow[], changed: Pick<CalendarRule, "slot" | "weekday">, rules: readonly CalendarRule[]) =>
  rows.filter((r) => {
    if (r.slot !== changed.slot || !r.ruleExcludes || r.suggestion || r.taken) return false;
    const day = weekdayIndex(r.date);
    return changed.weekday === null ? !rules.some((x) => x.slot === r.slot && x.weekday === day) : changed.weekday === day;
  });

/** The proposals that go in the calendar as things are now. */
export const chosenRows = (rows: readonly FillRow[]) => rows.flatMap((r) => (r.suggestion && !r.off && !r.taken ? [{ date: r.date, slot: r.slot, recipeId: r.suggestion.recipe.id }] : []));

export const mealsCount = (n: number) => (n === 1 ? "1 pasto" : `${n} pasti`);

type Skipped = CalendarFillResult["skipped"][number];
/** «Giovedì cena l'ha già messa Giulia», «Martedì cena: non va più bene per chi è a tavola». */
export function skippedLine(x: Skipped, numbered: boolean): string {
  const when = cap(mealWhen(x, numbered));
  const o = SLOT_FEMININE.has(x.slot) ? "a" : "o";
  if (x.reason === "not_for_table") return `${when}: non va più bene per chi è a tavola`;
  if (x.reason === "gone") return `${when}: la ricetta non c'è più`;
  return x.by ? `${when} l'ha già mess${o} ${x.by}` : `${when} era già occupat${o}`;
}

/** How many went in and how many didn't, with the first reasons: the week on screen shows the rest. */
export function fillDone({ created, skipped }: CalendarFillResult, numbered: boolean): string {
  const put = created.length === 0 ? "Nessun pasto messo nel calendario" : `Fatto: ${mealsCount(created.length)} nel calendario`;
  if (skipped.length === 0) return `${put}.`;
  const shown = skipped.slice(0, 3).map((x) => skippedLine(x, numbered));
  const rest = skipped.length - shown.length;
  return `${put}, ${skipped.length === 1 ? "1 saltato" : `${skipped.length} saltati`}. ${[...shown, ...(rest ? [rest === 1 ? "E un altro" : `E altri ${rest}`] : [])].join(". ")}.`;
}
