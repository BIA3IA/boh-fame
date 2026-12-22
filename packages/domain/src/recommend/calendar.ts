import type { CalendarRule, CalendarSuggestionReason, MealSlot, Occasion, RuleFood } from "@boh/contracts";
import { daysBetween, weekdayIndex } from "../calendar/calendar.ts";
import type { CompatibilityStatus } from "../rooms/constraints.ts";
import { type SurpriseCandidate } from "./draw.ts";
import { tasteReason, tasteStrength } from "./explain.ts";
import { isWorkday, mealFactor, occasionsOn, parseDay, recipeSeason, TODAY_WEIGHTS, type Meal, type MealCandidate } from "./factors.ts";
import { gate, readyOnly, type Readiness } from "./gate.ts";
import { groupWeight, hasTasteData, justCookedByAnyone, neverCookedByAnyone, vetoed } from "./group.ts";
import { pickSurprise } from "./surprise.ts";
import type { TasteProfile } from "./taste.ts";

/**
 * Calendar suggestions for one place of a day (docs/algoritmi/calendario.md §4.1, §4.2, §14 step 5;
 * docs/algoritmi/consigli.md §3–§8, A.3). Pure: the caller loads candidates, table profiles,
 * dietary compatibility against the table's union, already-present/planned-soon recipe ids and
 * optional pantry lots with confirmed expiry dates.
 *
 * Nothing outside the calendar changes: Sorprendimi, Home, Wheel and Rooms keep their exact code.
 */

export const CALENDAR_SUGGESTIONS_COUNT = 3;

/** Weight clamp (consigli.md §5, decision 9) and pantry expiry signal (§5.5). */
export const CALENDAR_WEIGHTS = {
  minWeight: 0.01,
  maxWeight: 25,
  /** Confirmed expiry 0–1 days from the meal's day (consigli §5.5). */
  expiryUrgentSignal: 1,
  /** Confirmed expiry 2–3 days from the meal's day (consigli §5.5). */
  expirySoonSignal: 0.6,
  /** Factor = 1 + expiryBoost × signal → up to ×1.8. */
  expiryBoost: 0.8,
} as const;

const SLOT_TO_MEAL: Readonly<Record<MealSlot, Meal>> = {
  breakfast: "colazione",
  lunch: "pranzo",
  snack: "merenda",
  dinner: "cena",
  dessert: "dolce",
};

export function slotToMeal(slot: MealSlot): Meal {
  return SLOT_TO_MEAL[slot];
}

/** Stable seed for one owner + day + place + draw step (consigli.md A.4, calendario §4.2). */
export function calendarSlotSeed(ownerId: string, day: string, slot: MealSlot, step: number): string {
  return `plan:${ownerId}:${day}:${slot}:${step}`;
}

export interface PantryExpiry {
  ingredientId: string;
  name: string;
  /** Confirmed expiry date YYYY-MM-DD (never an estimated shelf life: consigli §5.5, decision 7). */
  expiresOn: string;
  /**
   * The ingredient of the lot itself, when `ingredientId` is a family it also counts as («latte»
   * for «latte intero»): «Riempi i giorni vuoti» lets a lot push one meal only. Default: `ingredientId`.
   */
  lotIngredientId?: string;
}

export interface CalendarCandidate extends SurpriseCandidate, Readiness, MealCandidate {
  occasions: readonly Occasion[];
  /** Season months (1–12) of each required ingredient that has one. */
  produce: ReadonlyArray<{ months: readonly number[] }>;
  /** Against the union of everyone at the table; null means no constraints. */
  dietary: CompatibilityStatus | null;
  /** Required ingredient ids (and accepted family parents) for pantry expiry matching. */
  requiredIngredientIds?: readonly string[];
  /** A fish dish for sure, by `isFishDish`: only a rule asking for «pesce» reads it. */
  fish?: boolean;
}

/** A rule of the calendar as the engine reads it (calendario §14 step 10). */
export type PlaceRule = Pick<CalendarRule, "slot" | "weekday" | "foods">;

/** The rule of one place: the one of that day of the week, otherwise the every-day one. */
export function ruleFor<R extends PlaceRule>(rules: readonly R[] | undefined, day: string, slot: MealSlot): R | null {
  const here = (rules ?? []).filter((r) => r.slot === slot);
  return here.find((r) => r.weekday === weekdayIndex(day)) ?? here.find((r) => r.weekday === null) ?? null;
}

/** Is `c` at least one of the foods asked? No categories or unknown ingredients: not a match. */
export function matchesFoods(c: Pick<CalendarCandidate, "categories" | "fish">, foods: readonly RuleFood[]): boolean {
  return foods.some((f) => (f === "pesce" ? c.fish === true : c.categories.includes(f)));
}

const FISH_ALLERGENS: ReadonlySet<string> = new Set(["pesce", "crostacei", "molluschi"]);
/** Tins eaten as the fish of the dish; anchovies, colatura, Worcester sauce and squid ink only season it. */
const TINNED_FISH: ReadonlySet<string> = new Set(["tonno-olio", "tonno-naturale", "sgombro-olio"]);
/** Sold with the fish, but it only seasons too. */
const FISH_SEASONING: ReadonlySet<string> = new Set(["bottarga"]);

/**
 * Is this a fish dish, from its required ingredients? Fish or seafood sold as such or frozen, or in the
 * tins above, and no meat. With tins only, a line nobody recognised (no `department`) may be the
 * meat, as in vitello tonnato: unknown, so no. Allergens never reviewed (`null`) prove nothing.
 */
export function isFishDish(ingredients: ReadonlyArray<{ key: string | null; department: string | null; allergens: readonly string[] | null }>): boolean {
  const hasFish = (i: (typeof ingredients)[number]) => i.allergens?.some((a) => FISH_ALLERGENS.has(a)) ?? false;
  if (ingredients.some((i) => i.department === "carne_pesce" && !hasFish(i))) return false;
  if (ingredients.some((i) => hasFish(i) && !FISH_SEASONING.has(i.key ?? "") && (i.department === "carne_pesce" || i.department === "surgelati"))) return true;
  return ingredients.some((i) => i.key !== null && TINNED_FISH.has(i.key)) && ingredients.every((i) => i.department !== null);
}

export interface CalendarSuggestionOptions {
  /** The day of the meal, YYYY-MM-DD in Rome. */
  day: string;
  /** Today in Rome, for phrasing «oggi»/«domani» when `day === today`; defaults to `day`. */
  today?: string;
  slot: MealSlot;
  /** Calendar owner id (principalId for personal, houseId for house), for the stable seed. */
  ownerId: string;
  /** 0 for the first three, 1 for «Altre tre», etc. */
  draw?: number;
  /**
   * What the reader saw since the first page of this round, oldest first. Without it the earlier
   * pages are drawn again, which gives the same ones only if nothing changed: once some of them
   * are options of the meal they are out of the pool, and the replay would skip others never seen.
   */
  seen?: readonly string[];
  /** How many proposals to return (default 3). */
  count?: number;
  /** Taste profiles of everyone at the table (1 for personal, present house members for house). */
  table: readonly TasteProfile[];
  /** Recipe ids already in the calendar on `day` (consigli §4 filter 8). */
  alreadyPresent?: Iterable<string>;
  /** Recipe ids already in the calendar for `day + 1` or `day + 2`: queued (consigli §5.1, A.3). */
  plannedSoon?: Iterable<string>;
  /**
   * «Nei giorni feriali, al massimo N minuti» (calendario §4.2): hard filter on total minutes for
   * lunch and dinner on Italian workdays (Mon–Fri excluding national holidays). Unknown time stays out.
   */
  weekdayMaxMinutes?: number | null;
  /** «Regole dei pasti» of the calendar: a hard filter, see `ruleFor`. */
  rules?: readonly PlaceRule[];
  /** Pantry lots with confirmed expiry dates for the calendar's pantry, evaluated relative to `day`. */
  expiring?: readonly PantryExpiry[];
}

export interface CalendarPick<T> {
  candidate: T;
  weight: number;
  reason: CalendarSuggestionReason | null;
}

export interface CalendarSuggestionsPlan<T> {
  picks: Array<CalendarPick<T>>;
  /** Total eligible candidates the draws cycle through (`propose`, plus `queued` if `propose.length < count`). */
  poolSize: number;
  /**
   * True when more eligible recipes exist than fit in one page (`poolSize > picks.length`).
   * «Altre tre» cycles endlessly in rounds (`pickSurprise`/`takeEndless`), so when `hasMore` is
   * true every next draw changes by at least one recipe.
   */
  hasMore: boolean;
  /** Nothing fits, but something would without the rule of this place. */
  ruleExcludes: boolean;
}

/**
 * Signal for a pantry lot expiring on `expiresOn` relative to the meal's `day` (calendario §4.2,
 * consigli §5.5): 1 for 0–1 days, 0.6 for 2–3 days, 0 if already expired before `day` or > 3 days away.
 */
export function expirySignalOn(day: string, expiresOn: string): { signal: number; daysUntil: number } {
  const daysUntil = daysBetween(day, expiresOn);
  if (daysUntil < 0 || daysUntil > 3) return { signal: 0, daysUntil };
  return {
    signal: daysUntil <= 1 ? CALENDAR_WEIGHTS.expiryUrgentSignal : CALENDAR_WEIGHTS.expirySoonSignal,
    daysUntil,
  };
}

function expiryPhrase(name: string, daysUntil: number, isToday: boolean): string {
  if (daysUntil === 0) return isToday ? `Usa ${name}, in scadenza oggi` : `Usa ${name}, in scadenza quel giorno`;
  if (daysUntil === 1) return isToday ? `Usa ${name}, in scadenza domani` : `Usa ${name}, in scadenza il giorno dopo`;
  return `Usa ${name}, in scadenza tra ${daysUntil} giorni`;
}

function bestExpiry(
  ingredientIds: readonly string[] | undefined,
  expiringByIngredient: ReadonlyMap<string, { name: string; signal: number; daysUntil: number }>,
): { name: string; signal: number; daysUntil: number } | null {
  if (!ingredientIds?.length || expiringByIngredient.size === 0) return null;
  let best: { name: string; signal: number; daysUntil: number } | null = null;
  for (const id of ingredientIds) {
    const hit = expiringByIngredient.get(id);
    if (!hit) continue;
    if (
      !best ||
      hit.signal > best.signal ||
      (hit.signal === best.signal && (hit.daysUntil < best.daysUntil || (hit.daysUntil === best.daysUntil && hit.name.localeCompare(best.name, "it") < 0)))
    ) {
      best = hit;
    }
  }
  return best;
}

/** Group taste reason (consigli §8): never names a person; speaks only when everyone with data likes it. */
function groupTasteReason(c: { id: string; category: string | null }, table: readonly TasteProfile[], queued: boolean): { strength: number; text: string } | null {
  if (queued || table.length === 0) return null;
  if (table.length === 1) {
    const r = tasteReason(c, table[0]!);
    return r ? { strength: tasteStrength(c, table[0]!), text: r.text } : null;
  }
  const withData = table.filter(hasTasteData);
  if (withData.length === 0) return null;
  const allPositive = withData.every((p) => {
    const fb = p.feedback.get(c.id);
    if (fb === "meh" || fb === "never") return false;
    return fb === "again" || p.favorites.has(c.id);
  });
  if (!allPositive) return null;
  const strength = groupWeight(c, table);
  if (!(strength > 1)) return null;
  const text = withData.length === 1 ? "Va bene a tutti" : table.length === 2 ? "Piace a tutti e due" : "Piace a tutti";
  return { strength, text };
}

function clampWeight(w: number): number {
  return Math.min(CALENDAR_WEIGHTS.maxWeight, Math.max(CALENDAR_WEIGHTS.minWeight, w));
}

/**
 * Does `c` pass the calendar's weekday max-minutes hard filter? Applies only to lunch and dinner
 * on Italian workdays (calendario §4.2). Unknown time (`null`) stays out.
 */
export function passesWeekdayMaxMinutes(
  c: Pick<MealCandidate, "totalMinutes">,
  day: string,
  slot: MealSlot,
  weekdayMaxMinutes: number | null | undefined,
): boolean {
  if (weekdayMaxMinutes === null || weekdayMaxMinutes === undefined) return true;
  if (slot !== "lunch" && slot !== "dinner") return true;
  if (!isWorkday(day)) return true;
  return c.totalMinutes !== null && c.totalMinutes <= weekdayMaxMinutes;
}

export interface ScoredCandidates<T> {
  /** Safe and not in the queue, in the order given. */
  propose: T[];
  /** Safe, but just cooked or planned close to `day`: only for the places `propose` leaves empty. */
  queued: T[];
  /** Weight and reason of each; whoever weighs nothing has no entry. */
  scored: Map<string, { weight: number; reason: CalendarSuggestionReason | null }>;
}

/**
 * What can go in one place and how much it weighs there: the hard filters, then the factors.
 * Shared by the suggestions of a place and by «Riempi i giorni vuoti», so the two can't disagree.
 */
export function scoreForPlace<T extends CalendarCandidate>(candidates: readonly T[], options: Omit<CalendarSuggestionOptions, "ownerId" | "draw" | "seen" | "count">): ScoredCandidates<T> {
  const { day, slot, table } = options;
  const today = options.today ?? day;
  const presentSet = new Set(options.alreadyPresent ?? []);
  const plannedSoonSet = new Set(options.plannedSoon ?? []);

  // Hard filters (consigli §4, calendario §4.2):
  // 2. Ready only
  // 3. Dietary: incompatible AND unverified («Da controllare» never auto-proposed in calendar)
  // 4. Veto («non rifarei» of anyone at the table)
  // 5. Weekday max minutes (workday lunch/dinner only; unknown time stays out)
  // 7. Place rules: dessert accepts only «dolci», then the calendar's own rule
  // 8. Already present on the same day
  const rule = ruleFor(options.rules, day, slot);
  const eligible = readyOnly(candidates).filter((c) => {
    if (presentSet.has(c.id)) return false;
    if (vetoed(table, c.id)) return false;
    if (slot === "dessert" && !c.categories.includes("dolci")) return false;
    if (rule && !matchesFoods(c, rule.foods)) return false;
    if (!passesWeekdayMaxMinutes(c, day, slot, options.weekdayMaxMinutes)) return false;
    return true;
  });

  const isQueued = (c: T) => justCookedByAnyone(table, c.id) || plannedSoonSet.has(c.id);
  const groups = gate(eligible, (c) => c.dietary, isQueued);
  // «Da controllare» (`groups.toCheck`) is never proposed automatically in the calendar (decision 4).
  const propose = groups.propose;
  const queued = groups.queued;

  // Index pantry expiries relative to `day` (calendario §4.2: never relative to today).
  const expiringByIngredient = new Map<string, { name: string; signal: number; daysUntil: number }>();
  for (const lot of options.expiring ?? []) {
    const { signal, daysUntil } = expirySignalOn(day, lot.expiresOn);
    if (signal <= 0) continue;
    const prev = expiringByIngredient.get(lot.ingredientId);
    if (!prev || signal > prev.signal || (signal === prev.signal && daysUntil < prev.daysUntil)) {
      expiringByIngredient.set(lot.ingredientId, { name: lot.name, signal, daysUntil });
    }
  }

  const { month } = parseDay(day);
  const activeOccasions = occasionsOn(day);
  const mealCtx = { meal: slotToMeal(slot), day };
  const isToday = day === today;
  const queuedIds = new Set(queued.map((c) => c.id));

  const scored = new Map<string, { weight: number; reason: CalendarSuggestionReason | null }>();
  for (const c of [...propose, ...queued]) {
    const personal = groupWeight(c, table);
    if (!(personal > 0)) continue;

    let weight = personal;
    const reasons: Array<{ strength: number; reason: CalendarSuggestionReason }> = [];

    const expiry = bestExpiry(c.requiredIngredientIds, expiringByIngredient);
    if (expiry) {
      weight *= 1 + CALENDAR_WEIGHTS.expiryBoost * expiry.signal;
    }

    const feast = activeOccasions.find((o) => c.occasions.includes(o.occasion));
    if (feast) {
      weight *= feast.weight;
      reasons.push({ strength: feast.weight, reason: { kind: "occasion", text: feast.reason } });
    }

    const taste = groupTasteReason(c, table, queuedIds.has(c.id));
    if (taste) {
      reasons.push({ strength: taste.strength, reason: { kind: "taste", text: taste.text } });
    }

    const meal = mealFactor(c, mealCtx);
    weight *= meal.value;
    if (meal.reason && meal.value > 1) {
      reasons.push({ strength: meal.value, reason: { kind: "meal", text: meal.reason } });
    }

    const season = recipeSeason(c.produce, month);
    if (season === "in") {
      weight *= TODAY_WEIGHTS.inSeason;
      reasons.push({ strength: TODAY_WEIGHTS.inSeason, reason: { kind: "season", text: "Di stagione" } });
    } else if (season === "out") {
      weight *= TODAY_WEIGHTS.outOfSeason;
    }

    // Expiry always speaks first (consigli §8); otherwise strongest factor above 1, tie-breaking by table order
    // (occasion -> taste -> meal -> season), then variety (strength 1) when nothing else spoke.
    let reason: CalendarSuggestionReason | null = null;
    if (expiry) {
      reason = { kind: "expiry", text: expiryPhrase(expiry.name, expiry.daysUntil, isToday) };
    } else {
      let best: { strength: number; reason: CalendarSuggestionReason } | null = null;
      for (const r of reasons) if (!best || r.strength > best.strength) best = r;
      reason = best?.reason ?? null;
    }

    scored.set(c.id, { weight: clampWeight(weight), reason });
  }

  return { propose, queued, scored };
}

export function planCalendarSuggestions<T extends CalendarCandidate>(candidates: readonly T[], options: CalendarSuggestionOptions): CalendarSuggestionsPlan<T> {
  const { day, slot, ownerId, table } = options;
  const count = options.count ?? CALENDAR_SUGGESTIONS_COUNT;
  const draw = Math.max(0, Math.floor(options.draw ?? 0));
  if (count <= 0) return { picks: [], poolSize: 0, hasMore: false, ruleExcludes: false };

  const { propose, queued, scored } = scoreForPlace(candidates, options);
  if (scored.size === 0) {
    const ruleExcludes = ruleFor(options.rules, day, slot) !== null && scoreForPlace(candidates, { ...options, rules: [] }).scored.size > 0;
    return { picks: [], poolSize: 0, hasMore: false, ruleExcludes };
  }

  const weightOf = (c: T) => scored.get(c.id)?.weight ?? 0;
  const untried = table.length > 0 ? (c: T) => neverCookedByAnyone(table, c.id) : undefined;

  // Step through draws 0..draw deterministically via `pickSurprise`, so «Altre tre» avoids
  // repeating earlier pages in the round and wraps smoothly when the pool runs through.
  // With `seen` there is nothing to replay: the history is the real one.
  const seen = options.seen ?? [];
  const first = seen.length > 0 ? draw : 0;
  let exclude: string[] = seen.slice(0, -count);
  let onScreen: string[] = seen.slice(-count);
  let result = pickSurprise(propose, calendarSlotSeed(ownerId, day, slot, first), { exclude, onScreen }, count, weightOf, queued, untried);
  for (let step = first + 1; step <= draw; step++) {
    if (result.newRound) {
      exclude = [];
      onScreen = result.picked.map((c) => c.id);
    } else {
      exclude = [...exclude, ...onScreen];
      onScreen = result.picked.map((c) => c.id);
    }
    result = pickSurprise(propose, calendarSlotSeed(ownerId, day, slot, step), { exclude, onScreen }, count, weightOf, queued, untried);
  }

  return {
    picks: result.picked.map((c) => {
      const s = scored.get(c.id)!;
      return { candidate: c, weight: s.weight, reason: s.reason };
    }),
    poolSize: result.poolSize,
    hasMore: result.poolSize > result.picked.length,
    ruleExcludes: false,
  };
}
