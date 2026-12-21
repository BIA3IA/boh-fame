import type { Category, Occasion } from "@boh/contracts";
import { DEFAULT_TIME_ZONE, zonedDate } from "../cost/time.ts";

/**
 * Factors of the time of year and of the day (docs/algoritmi/consigli.md §5.2–§5.4; docs/
 * decisions.md «La ricetta di oggi», «Pasto e ora»): feasts and occasions near, produce in or out
 * of season, the meal. Pure: the caller passes the day in Rome, or the clock.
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

/**
 * Meal and time of day (docs/algoritmi/consigli.md §5.4, decision 5). Recipes have no meal, they
 * have categories: the factor says how well a category suits the meal asked for, and with more
 * than one category the best suited counts. Pure: the caller passes the meal, or `now` to
 * `nextMainMeal`.
 */

/** A meal of the day. Breakfast, snack and dessert only when chosen (the calendar, #29), never from the clock. */
export type Meal = "colazione" | "pranzo" | "cena" | "merenda" | "dolce";

/**
 * What a page proposes for (§5.4): the home always «principale» (lunch or dinner, without the
 * clock and without the time factor, so a guest's home is the same all day); Sorprendimi and the
 * wheel the next main meal from the clock (`nextMainMeal`). `day` (YYYY-MM-DD in Rome) says
 * whether a lunch is on a working day.
 */
export interface MealContext {
  meal: Meal | "principale";
  day: string;
}

/** Lunch and dinner share a column: «principale». */
type MealColumn = "principale" | "colazione" | "merenda";

/** How well each category suits a meal (§5.4); a category not in the table says nothing. */
export const MEAL_WEIGHTS: Readonly<Record<Category, Readonly<Record<MealColumn, number>>>> = {
  primi: { principale: 1, colazione: 0.2, merenda: 0.3 },
  secondi: { principale: 1, colazione: 0.2, merenda: 0.3 },
  piatti_unici: { principale: 1, colazione: 0.2, merenda: 0.3 },
  antipasti: { principale: 0.6, colazione: 0.2, merenda: 0.5 },
  contorni: { principale: 0.6, colazione: 0.2, merenda: 0.5 },
  aperitivi_snack: { principale: 0.6, colazione: 0.3, merenda: 1.2 },
  dolci: { principale: 0.5, colazione: 1.5, merenda: 1.5 },
  colazioni_merende: { principale: 0.2, colazione: 2, merenda: 2 },
};

/** The time, only for a lunch on a working day (§5.4). An unknown time is neutral. */
export const MEAL_TIME_WEIGHTS = {
  /** More than this many minutes in all… */
  slowOverMinutes: 60,
  slow: 0.6,
  /** …up to this many. */
  quickUpToMinutes: 30,
  quick: 1.2,
} as const;

/** Lunch until 15:00 in Rome, then dinner (decision 5): the next main meal. */
export const LUNCH_UNTIL_HOUR = 15;

export interface MealCandidate {
  /** Every category of the recipe: the best suited one counts. */
  categories: readonly string[];
  /** Total minutes; null when unknown (neutral). */
  totalMinutes: number | null;
}

/**
 * Italian national holidays that can fall on a weekday, as MM-DD (Easter Monday is computed). A
 * lunch on one of these is not «in settimana». Patron saints' days are local and left out.
 */
const NATIONAL_HOLIDAYS = new Set(["01-01", "01-06", "04-25", "05-01", "06-02", "08-15", "10-04", "11-01", "12-08", "12-25", "12-26"]);

/**
 * A working day (`giorno feriale` in §5.4, «in settimana» in §8): Monday to Friday, except the
 * national holidays and Easter Monday. San Francesco (4 October) counts from 2026, when it became
 * a national holiday again.
 */
export function isWorkday(day: string): boolean {
  const { year, month, date, ms } = parseDay(day);
  const weekday = new Date(ms).getUTCDay();
  if (weekday === 0 || weekday === 6) return false;
  const mmdd = `${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
  if (NATIONAL_HOLIDAYS.has(mmdd) && (mmdd !== "10-04" || year >= 2026)) return false;
  const easter = easterSunday(year);
  return ms !== Date.UTC(year, easter.month - 1, easter.day) + 86_400_000;
}

/** The hour (0–23) of an instant in a time zone. */
function zonedHour(instant: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(instant);
  return Number(hour);
}

/**
 * Sorprendimi's and the wheel's meal (decision 5): the next main meal from the clock in Rome,
 * lunch until 15:00 (14:59 is still lunch), then dinner. Breakfast and snack never come from the
 * clock: whoever decides dinner at nine in the morning is not offered croissants.
 */
export function nextMainMeal(now: Date, timeZone = DEFAULT_TIME_ZONE): MealContext {
  return { meal: zonedHour(now, timeZone) < LUNCH_UNTIL_HOUR ? "pranzo" : "cena", day: zonedDate(now, timeZone) };
}

/** The home's meal: «principale» all day (decision 5). */
export function mainMealAllDay(day: string): MealContext {
  return { meal: "principale", day };
}

/**
 * The sentence when the meal pushed the recipe above 1 (§8). Lunch and dinner only speak through
 * the time: their column («principale») never goes above 1, so above 1 at lunch means the ×1.2 of a
 * quick working-day lunch, and at dinner it never happens.
 */
const MEAL_REASONS: Record<Meal | "principale", string | null> = {
  colazione: "Per colazione",
  merenda: "Per merenda",
  pranzo: "Veloce per un pranzo in settimana",
  cena: null,
  dolce: null,
  principale: null,
};

/**
 * The meal factor of a candidate (§5.4, appendix A.2): the best of its categories for the meal
 * (1 without a category in the table), times the time on a working-day lunch (more than 60
 * minutes ×0.6, up to 30 ×1.2, unknown ×1). For «dolce» (calendario.md §3.2, §4.2) only desserts
 * pass the slot's hard filter and the meal factor is ×1. `reason` only when the factor is above 1.
 */
export function mealFactor(c: MealCandidate, ctx: MealContext): { value: number; reason: string | null } {
  if (ctx.meal === "dolce") return { value: 1, reason: null };
  const column: MealColumn = ctx.meal === "pranzo" || ctx.meal === "cena" ? "principale" : ctx.meal;
  let category: number | null = null;
  for (const slug of c.categories) {
    if (!Object.hasOwn(MEAL_WEIGHTS, slug)) continue;
    const row = MEAL_WEIGHTS[slug as Category];
    if (category === null || row[column] > category) category = row[column];
  }
  let value = category ?? 1;
  if (ctx.meal === "pranzo" && c.totalMinutes !== null && isWorkday(ctx.day)) {
    if (c.totalMinutes > MEAL_TIME_WEIGHTS.slowOverMinutes) value *= MEAL_TIME_WEIGHTS.slow;
    else if (c.totalMinutes <= MEAL_TIME_WEIGHTS.quickUpToMinutes) value *= MEAL_TIME_WEIGHTS.quick;
  }
  return { value, reason: value > 1 ? MEAL_REASONS[ctx.meal] : null };
}

/**
 * The table's factors of the time of year and of the day (appendix A.2, `tavola`, without pantry,
 * cost and «nuova nel catalogo», which come later: §11 step 5): the feast (the most specific window,
 * once), the season, the main meal all day without the clock. The same for everybody at the table.
 * The home computes the same three in `scoreForToday`, together with its reasons; the rooms use this.
 */
export function tableFactor(c: MealCandidate & { occasions: readonly Occasion[]; produce: ReadonlyArray<{ months: readonly number[] }> }, day: string): number {
  const { month } = parseDay(day);
  let weight = 1;
  const feast = occasionsOn(day).find((o) => c.occasions.includes(o.occasion));
  if (feast) weight *= feast.weight;
  const season = recipeSeason(c.produce, month);
  if (season === "in") weight *= TODAY_WEIGHTS.inSeason;
  else if (season === "out") weight *= TODAY_WEIGHTS.outOfSeason;
  return weight * mealFactor(c, mainMealAllDay(day)).value;
}
