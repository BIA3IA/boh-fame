import type { Occasion } from "@boh/contracts";

/**
 * Factors of the time of year (docs/algoritmi/consigli.md §5.2, §5.3; docs/decisions.md «La
 * ricetta di oggi»): feasts and occasions near, produce in or out of season. Pure: the caller
 * passes the day in Rome.
 */

/** Starting weights, multiplied with the taste weights (docs/decisions.md). */
export const TODAY_WEIGHTS = {
  /** A feast near: Natale, Capodanno, Pasqua, Halloween, San Valentino. */
  feast: 3,
  /** April to September, a long window: a nudge, not a takeover. */
  picnic: 1.5,
  /** Some required produce is in season and none is clearly out. */
  inSeason: 1.5,
  /** Some required produce is clearly out of season (not even the month before or after). */
  outOfSeason: 0.35,
} as const;

/** Easter Sunday in the Gregorian calendar (anonymous algorithm, Meeus/Jones/Butcher). */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return { month: Math.floor(n / 31), day: (n % 31) + 1 };
}

export function parseDay(day: string): { year: number; month: number; date: number; ms: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`Giorno non valido: ${day}`);
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return { year, month, date, ms: Date.UTC(year, month - 1, date) };
}

export interface ActiveOccasion {
  occasion: Occasion;
  weight: number;
  reason: string;
}

/**
 * Occasions near on `day` (YYYY-MM-DD in Rome), the most specific first: on 28 December
 * Capodanno comes before Natale. Windows in docs/decisions.md.
 */
export function occasionsOn(day: string): ActiveOccasion[] {
  const { year, month, date, ms } = parseDay(day);
  const easter = easterSunday(year);
  const easterMs = Date.UTC(year, easter.month - 1, easter.day);
  const out: ActiveOccasion[] = [];
  if ((month === 12 && date >= 26) || (month === 1 && date === 1)) out.push({ occasion: "capodanno", weight: TODAY_WEIGHTS.feast, reason: "Per Capodanno" });
  if (month === 2 && date >= 7 && date <= 14) out.push({ occasion: "san_valentino", weight: TODAY_WEIGHTS.feast, reason: "Per San Valentino" });
  if (month === 10 && date >= 20) out.push({ occasion: "halloween", weight: TODAY_WEIGHTS.feast, reason: "Per Halloween" });
  // From two weeks before Easter Sunday to Easter Monday.
  if (ms >= easterMs - 14 * 86_400_000 && ms <= easterMs + 86_400_000) out.push({ occasion: "pasqua", weight: TODAY_WEIGHTS.feast, reason: "Per Pasqua" });
  if (month === 12 || (month === 1 && date <= 6)) out.push({ occasion: "natale", weight: TODAY_WEIGHTS.feast, reason: "Per Natale" });
  if (month >= 4 && month <= 9) out.push({ occasion: "picnic", weight: TODAY_WEIGHTS.picnic, reason: "Per un picnic" });
  return out;
}

export type SeasonVerdict = "in" | "near" | "out";

/** Where `month` falls for produce in season in `months`: in, the month before or after, or clearly out. */
export function seasonOf(months: readonly number[], month: number): SeasonVerdict {
  if (months.includes(month)) return "in";
  const before = month === 1 ? 12 : month - 1;
  const after = month === 12 ? 1 : month + 1;
  return months.includes(before) || months.includes(after) ? "near" : "out";
}

/**
 * A recipe's season on `month`: out if any required produce is clearly out of season, in if some
 * is in season, otherwise unknown (no data, or only the months around the season).
 */
export function recipeSeason(produce: ReadonlyArray<{ months: readonly number[] }>, month: number): "in" | "out" | "unknown" {
  const verdicts = produce.filter((p) => p.months.length > 0).map((p) => seasonOf(p.months, month));
  if (verdicts.includes("out")) return "out";
  return verdicts.includes("in") ? "in" : "unknown";
}
