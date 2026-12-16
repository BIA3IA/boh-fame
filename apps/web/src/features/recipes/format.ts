import type { RecipeTimes, RecipeYield } from "@boh/contracts";
import { formatNumberIt } from "@boh/domain";

export function formatMinutes(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Total time label: unknown stays unknown, derived is said (spec §7.5). */
export function totalTimeLabel(times: RecipeTimes): string {
  if (times.totalMinutes === null) return "Tempo da verificare";
  return `${formatMinutes(times.totalMinutes)}${times.totalIsDerived ? " (stimato)" : ""}`;
}

export function yieldLabel(y: RecipeYield): string {
  if (y.raw) return y.raw;
  if (y.value === null) return "Resa non indicata";
  const n = formatNumberIt(y.value, null).text;
  if (y.kind === "servings") return `${n} ${y.value === "1" ? "persona" : "persone"}`;
  if (y.kind === "weight") return `${n} g`;
  return `${n} pezzi`;
}
