import type { MealSlot } from "@boh/contracts";
import { addDays, compareMeals, daysBetween, mondayOf } from "../calendar/calendar.ts";
import type { CompatibilityStatus } from "../rooms/constraints.ts";
import { expirySignalOn, matchesFoods, ruleFor, scoreForPlace, type CalendarCandidate, type CalendarPick, type PantryExpiry, type PlaceRule } from "./calendar.ts";
import { seededDraw, untriedQuota } from "./draw.ts";
import { neverCookedByAnyone } from "./group.ts";
import type { TasteProfile } from "./taste.ts";

/**
 * «Riempi i giorni vuoti» (docs/algoritmi/calendario.md §4.3; consigli.md §7, A.3 step 7): the
 * places of several days drawn one after the other, each knowing what the others hold. Every
 * place is scored by `scoreForPlace`, like its suggestions; here is only what a week adds:
 *
 * - a recipe comes out at most once in a calendar week (Monday to Sunday), the meals already
 *   there included, and one placed within two days, across a Sunday, waits in the queue;
 * - two main meals in a row don't share a category while something else is left;
 * - at least one proposal in three was never cooked by anyone at the table, week by week;
 * - an expiring lot pushes one meal only;
 * - lunch and dinner never get a recipe that is only a dessert, a breakfast, a starter, a snack or
 *   a side, unless the rule of the place names it: among three suggestions one can be skipped,
 *   here it would be the meal.
 *
 * Pure and deterministic: same data, same week, same proposals.
 */

export interface FillPlace {
  /** YYYY-MM-DD in Rome. */
  day: string;
  slot: MealSlot;
}

/** A meal that holds its place: already in the calendar, or a proposal kept while another is redrawn. */
export interface FilledMeal extends FillPlace {
  recipeId: string;
  /** A proposal of this preview, not yet saved: it counts for the quota of its week. */
  proposed?: boolean;
  /** Will it be cooked from this pantry? Not if skipped, already cooked, or a house meal in one's own calendar. */
  usesPantry?: boolean;
}

export interface CalendarFillOptions<T> {
  /** The empty places to fill, in any order. */
  places: readonly FillPlace[];
  /** Every recipe already placed in the weeks of `places` and in the two days around them. */
  placed: readonly FilledMeal[];
  ownerId: string;
  today: string;
  /** Who is at the table that day: in a house it changes as people join and leave. */
  tableOn: (day: string) => readonly TasteProfile[];
  /** Against the union of who is at the table that day. */
  dietaryOn: (day: string, c: T) => CompatibilityStatus | null;
  weekdayMaxMinutes?: number | null;
  /** «Regole dei pasti» of the calendar. */
  rules?: readonly PlaceRule[];
  expiring?: readonly PantryExpiry[];
  /** «Rigenera»: which redraw of the place this is (0 the preview), and what it already showed, oldest first. */
  step?: number;
  seen?: readonly string[];
}

export interface CalendarFillPick<T> extends FillPlace {
  /** Null: nothing fits here with these rules. */
  pick: CalendarPick<T> | null;
  /** Nothing fits, but something would without the limit of minutes of weekdays. */
  longerExist: boolean;
  /** Nothing fits, but something would without the rule of this place (whatever its time, if it's not `longerExist`). */
  ruleExcludes: boolean;
}

/**
 * One seed per owner and week (consigli.md A.4); each place draws from its own branch of it, so
 * the same place keeps its numbers when the days asked for change.
 */
export function calendarFillSeed(ownerId: string, place: FillPlace, step: number): string {
  return `plan:${ownerId}:${mondayOf(place.day)}:${place.day}:${place.slot}:${step}`;
}

/** Lunches and dinners in a row: 0, 1, 2… from any fixed day; null for the other places. */
function mainMealIndex({ day, slot }: FillPlace): number | null {
  if (slot !== "lunch" && slot !== "dinner") return null;
  return daysBetween("2020-01-01", day) * 2 + (slot === "dinner" ? 1 : 0);
}

const NOT_A_MEAL: ReadonlySet<string> = new Set(["dolci", "colazioni_merende", "antipasti", "aperitivi_snack", "contorni"]);

/** Can this recipe be the whole of this place? Only lunch and dinner ask; without categories, yes. */
function standsAsMeal(c: CalendarCandidate, slot: MealSlot, rule: PlaceRule | null): boolean {
  if (slot !== "lunch" && slot !== "dinner") return true;
  // «A cena: contorni» asks for a side as the meal; «pesce» doesn't ask for a fish starter.
  if (rule && matchesFoods({ categories: c.categories }, rule.foods)) return true;
  return c.categories.length === 0 || c.categories.some((category) => !NOT_A_MEAL.has(category));
}

const lotOf = (lot: PantryExpiry) => lot.lotIngredientId ?? lot.ingredientId;

export function planCalendarFill<T extends CalendarCandidate>(candidates: readonly T[], options: CalendarFillOptions<T>): Array<CalendarFillPick<T>> {
  const { ownerId, today, tableOn, dietaryOn } = options;
  const step = options.step ?? 0;
  const seen = options.seen ?? [];
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const placed: FilledMeal[] = [...options.placed];
  const spent = new Set<string>();

  const spend = (c: T | undefined, day: string) => {
    if (!c?.requiredIngredientIds?.length) return;
    for (const lot of options.expiring ?? []) {
      if (expirySignalOn(day, lot.expiresOn).signal > 0 && c.requiredIngredientIds.includes(lot.ingredientId)) spent.add(lotOf(lot));
    }
  };
  const untriedOn = (day: string, id: string) => {
    const table = tableOn(day);
    return table.length > 0 && neverCookedByAnyone(table, id);
  };

  // The quota of each week, over its proposals: the ones kept and the ones to draw.
  const weeks = new Map<string, { total: number; done: number; untried: number }>();
  const weekOf = (day: string) => {
    const key = mondayOf(day);
    const week = weeks.get(key) ?? { total: 0, done: 0, untried: 0 };
    weeks.set(key, week);
    return week;
  };
  for (const m of placed) {
    if (m.usesPantry !== false) spend(byId.get(m.recipeId), m.day);
    if (!m.proposed) continue;
    const week = weekOf(m.day);
    week.total++;
    week.done++;
    if (untriedOn(m.day, m.recipeId)) week.untried++;
  }
  const places = [...options.places].sort((a, b) => compareMeals({ date: a.day, slot: a.slot, position: 0 }, { date: b.day, slot: b.slot, position: 0 }));
  for (const p of places) weekOf(p.day).total++;

  return places.map(({ day, slot }) => {
    const table = tableOn(day);
    const monday = mondayOf(day);
    const score = (weekdayMaxMinutes: number | null | undefined, rules = options.rules) =>
      scoreForPlace(
        candidates.filter((c) => standsAsMeal(c, slot, ruleFor(rules, day, slot))).map((c) => ({ ...c, dietary: dietaryOn(day, c) })),
        {
          day,
          today,
          slot,
          table,
          alreadyPresent: placed.filter((m) => mondayOf(m.day) === monday).map((m) => m.recipeId),
          plannedSoon: placed.filter((m) => m.day >= addDays(day, -2) && m.day <= addDays(day, 2)).map((m) => m.recipeId),
          weekdayMaxMinutes,
          rules,
          expiring: (options.expiring ?? []).filter((lot) => !spent.has(lotOf(lot))),
        },
      );
    const { propose, queued, scored } = score(options.weekdayMaxMinutes);
    const weight = (c: { id: string }) => scored.get(c.id)?.weight ?? 0;

    // «Rigenera» goes on to what this place has not shown yet, then starts again from the ones not
    // seen for longer; never the one on screen.
    const last = seen.at(-1);
    const usable = (pool: typeof propose) => pool.filter((c) => c.id !== last && weight(c) > 0);
    const fresh = usable(propose).filter((c) => !seen.includes(c.id));
    const seenAgain = usable(propose);
    const recent = new Set(seen.slice(-Math.ceil(seenAgain.length / 2)));
    const pool = [fresh, seenAgain.filter((c) => !recent.has(c.id)), seenAgain, usable(queued)].find((p) => p.length > 0) ?? [];

    const index = mainMealIndex({ day, slot });
    const near = index === null ? [] : placed.filter((m) => Math.abs((mainMealIndex(m) ?? Infinity) - index) <= 1);
    const before = near.flatMap((m) => byId.get(m.recipeId) ?? []);
    const nearby = new Set(before.map((c) => c.category));

    // The quota is spread along the week, not left to its last days: after a third of the
    // places, a third of the never cooked ones. Variety comes first: if the only ones left
    // repeat the category of the meal next to it, the next place makes up for it.
    const week = weekOf(day);
    week.done++;
    const due = week.untried < Math.floor((week.done * untriedQuota(week.total)) / week.total);
    const neverCooked = due && !queued.includes(pool[0]!) ? pool.filter((c) => untriedOn(day, c.id) && (c.category === null || !nearby.has(c.category))) : [];

    const drawn = seededDraw(neverCooked.length > 0 ? neverCooked : pool, 1, calendarFillSeed(ownerId, { day, slot }, step), weight, before)[0];
    if (!drawn) {
      const limited = options.weekdayMaxMinutes !== null && options.weekdayMaxMinutes !== undefined;
      const some = ({ scored: found }: ReturnType<typeof score>) => [...found.keys()].some((id) => id !== last);
      const longerExist = limited && some(score(null));
      const ruled = ruleFor(options.rules, day, slot) !== null;
      const ruleExcludes = ruled && (some(score(options.weekdayMaxMinutes, [])) || (limited && !longerExist && some(score(null, []))));
      return { day, slot, pick: null, longerExist, ruleExcludes };
    }
    const candidate = byId.get(drawn.id)!;
    placed.push({ day, slot, recipeId: drawn.id, proposed: true });
    spend(candidate, day);
    if (untriedOn(day, drawn.id)) week.untried++;
    return { day, slot, pick: { candidate, ...scored.get(drawn.id)! }, longerExist: false, ruleExcludes: false };
  });
}
