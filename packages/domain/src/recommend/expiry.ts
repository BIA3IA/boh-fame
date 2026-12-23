import { daysBetween } from "../calendar/calendar.ts";

/**
 * «Da usare presto» (docs/algoritmi/consigli.md §5.5, docs/algoritmi/frigo.md §8.1): the food of a
 * pantry close to its date, as one factor and one sentence for every page that proposes recipes
 * (home, Sorprendimi, the wheel, the calendar). Only a written date counts, never the catalogue's
 * usual life; what is past its date pushes nothing. It multiplies the other factors, so it never
 * brings back what a hard filter left out, nor a weight of 0 («non rifarei»).
 */
export const EXPIRY_WEIGHTS = {
  /** 0–1 days left. */
  urgentSignal: 1,
  /** 2–3 days left. */
  soonSignal: 0.6,
  /** Factor = 1 + boost × signal: ×1.8 at most, like a favourite. */
  boost: 0.8,
  /** Days from the meal beyond which a date says nothing. */
  withinDays: 3,
} as const;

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

/** What a recipe can use soon: the food, how close, and until when. */
export interface ExpiryHit {
  name: string;
  signal: number;
  daysUntil: number;
  expiresOn: string;
}

/** The food to use soon by ingredient, relative to one day. */
export type ExpiryIndex = ReadonlyMap<string, ExpiryHit>;

export interface UsesIngredients {
  /** Required ingredient ids, for the match with the pantry; missing: nothing to use up. */
  requiredIngredientIds?: readonly string[];
}

/**
 * Signal for a lot expiring on `expiresOn` relative to the meal's `day` (calendario §4.2,
 * consigli §5.5): 1 for 0–1 days, 0.6 for 2–3 days, 0 if already expired before `day` or further away.
 */
export function expirySignalOn(day: string, expiresOn: string): { signal: number; daysUntil: number } {
  const daysUntil = daysBetween(day, expiresOn);
  if (daysUntil < 0 || daysUntil > EXPIRY_WEIGHTS.withinDays) return { signal: 0, daysUntil };
  return { signal: daysUntil <= 1 ? EXPIRY_WEIGHTS.urgentSignal : EXPIRY_WEIGHTS.soonSignal, daysUntil };
}

/** Of two dates of the same food the closest speaks. */
export function expiryIndex(expiring: readonly PantryExpiry[] | undefined, day: string): ExpiryIndex {
  const index = new Map<string, ExpiryHit>();
  for (const lot of expiring ?? []) {
    const { signal, daysUntil } = expirySignalOn(day, lot.expiresOn);
    if (signal <= 0) continue;
    const prev = index.get(lot.ingredientId);
    if (!prev || daysUntil < prev.daysUntil) index.set(lot.ingredientId, { name: lot.name, signal, daysUntil, expiresOn: lot.expiresOn });
  }
  return index;
}

/** The one food of the recipe to use first: the closest date, then by name. */
export function bestExpiry(c: UsesIngredients, index: ExpiryIndex | undefined): ExpiryHit | null {
  if (!index?.size || !c.requiredIngredientIds?.length) return null;
  let best: ExpiryHit | null = null;
  for (const id of c.requiredIngredientIds) {
    const hit = index.get(id);
    if (!hit) continue;
    if (!best || hit.daysUntil < best.daysUntil || (hit.daysUntil === best.daysUntil && hit.name.localeCompare(best.name, "it") < 0)) best = hit;
  }
  return best;
}

/** 1 (neutral) without a pantry or without anything to use soon. */
export const expiryFactor = (hit: ExpiryHit | null): number => (hit ? 1 + EXPIRY_WEIGHTS.boost * hit.signal : 1);

const WEEKDAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

/**
 * «Usa spinaci, da finire entro giovedì»: by the date, read from `today`, so it is the same on the
 * home and on a meal of next week. No article: the catalogue's names don't carry one.
 */
export function expiryPhrase(hit: Pick<ExpiryHit, "name" | "expiresOn">, today: string): string {
  const left = daysBetween(today, hit.expiresOn);
  if (left === 0) return `Usa ${hit.name}, da finire oggi`;
  if (left === 1) return `Usa ${hit.name}, da finire entro domani`;
  const date = new Date(`${hit.expiresOn}T00:00:00Z`);
  const weekday = WEEKDAYS[date.getUTCDay()]!;
  // From a week on the name of the day alone would be the wrong one.
  return `Usa ${hit.name}, da finire entro ${weekday}${left > 6 ? ` ${date.getUTCDate()}` : ""}`;
}
