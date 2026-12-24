import type { RecipeTimes, RecipeYield } from "@boh/contracts";
import { bareYield, formatNumberIt } from "@boh/domain";

export function formatMinutes(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Total time label: unknown stays unknown, derived is said (spec §7.5). Some sites write «PT0M» for unknown. */
export function totalTimeLabel(times: RecipeTimes): string {
  if (!times.totalMinutes) return "Tempo da verificare";
  return `${formatMinutes(times.totalMinutes)}${times.totalIsDerived ? " (stimato)" : ""}`;
}

/**
 * The total on the recipe page. Many sources leave the rest out of it («35 min» with 30 of rest):
 * when the total is less than its own phases the page says so, and how. `restSaid`: the rest is
 * already in the words.
 */
export function totalTime(times: RecipeTimes): { text: string; restSaid: boolean } {
  const { totalMinutes: total, prepMinutes: prep, cookMinutes: cook, restMinutes: rest } = times;
  if (!total) return { text: "da verificare", restSaid: false };
  const work = (prep ?? 0) + (cook ?? 0);
  const known = work + (rest ?? 0);
  if (total >= known) return { text: `${formatMinutes(total)}${times.totalIsDerived ? " (stimato)" : ""}`, restSaid: false };
  const allPhases = prep !== null && cook !== null;
  // Surely left out: the total is shorter than the rest alone, or it is exactly the other phases.
  const restLeftOut = !!rest && total >= work && (total < rest || (allPhases && total === work));
  if (restLeftOut) return { text: `${formatMinutes(total)}, più ${formatMinutes(rest)} di riposo`, restSaid: true };
  return { text: `${formatMinutes(total)}, ma le fasi insieme fanno ${allPhases ? "" : "almeno "}${formatMinutes(known)}`, restSaid: false };
}

/** «32», when the source never says of what and it can't be people: never shown as a number alone. */
export const unitlessYield = (y: RecipeYield): string | null => (y.kind === "unknown" ? (bareYield(y.raw)?.text ?? null) : null);

/** «Dosi per 4 persone», «per 4»: said by the label already. Only before a number: «per il ripieno» stays. */
const YIELD_LEAD = /^(?:dosi\s+)?(?:per(?:\s*:\s*|\s+)|dosi\s*:?\s*)?(?=(?:circa\s+)?\d)/i;
/** «6», «2,5», «4-6», «4 o 6»: the source forgot to say of what. */
const BARE = /^\d+(?:[.,]\d+)?(?:\s*(?:-|–|a|o)\s*\d+(?:[.,]\d+)?)?$/;

/**
 * What the recipe is written for, in the source's own words when they say it: «6 persone»,
 * «12 biscotti», «500 g». A bare number («6», «4-6») gets its unit.
 */
export function yieldLabel(y: RecipeYield): string {
  const unitless = unitlessYield(y);
  if (unitless) return `${unitless}, senza unità`;
  const said = y.raw?.trim().replace(YIELD_LEAD, "");
  if (said && !BARE.test(said)) return said;
  const n = said || (y.value === null ? null : formatNumberIt(y.value, null).text);
  if (!n) return "Non indicate";
  if (y.kind === "servings") return `${n} ${n === "1" ? "persona" : "persone"}`;
  if (y.kind === "weight") return `${n} g`;
  if (y.kind === "pieces") return `${n} ${n === "1" ? "pezzo" : "pezzi"}`;
  return n;
}

/** The same with its label: «Ricetta per: 6 persone», but «Dosi: non indicate» or «Dosi: per una teglia». */
export function yieldFact(y: RecipeYield): { label: "Ricetta per" | "Dosi"; text: string } {
  const text = yieldLabel(y);
  return { label: /\d/.test(text) && !unitlessYield(y) ? "Ricetta per" : "Dosi", text };
}

/** The same where there is no label: «6 persone», «dosi non indicate». */
export function yieldPhrase(y: RecipeYield): string {
  return y.raw?.trim() || y.value !== null ? yieldLabel(y) : "dosi non indicate";
}
