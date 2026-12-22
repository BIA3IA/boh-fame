import type { Department, ExpirySuggestionAction, LotExpirySource, LotQuantityState, LotStorage, ShelfLife } from "@boh/contracts";
import { addDays, daysBetween } from "../calendar/calendar.ts";

/**
 * Proposed expiry dates, expiry status and «da usare presto» signal (docs/algoritmi/frigo.md
 * §6.2, §6.3, §8.1, A.3, A.6).
 *
 * Pure: no database, no network, no wall clock (the caller passes `today` as an ISO date in
 * Europe/Rome from `zonedDate(now)`). Always uses the most conservative (minimum) number of days
 * from the catalogue, never overwrites a user-written date on `add`, and returns `null` when the
 * catalogue has no duration for that place and state.
 */

const DEPARTMENT_STORAGE: Partial<Record<Department, LotStorage>> = {
  surgelati: "freezer",
  carne_pesce: "fridge",
  latticini_uova: "fridge",
  ortofrutta: "fridge",
  dispensa: "pantry",
  pane_forno: "pantry",
  bevande: "pantry",
  spezie_condimenti: "pantry",
};

/**
 * Default storage place proposed for an ingredient (frigo.md §4.1, §6.1):
 * explicit `shelfLife.defaultStorage`, else the department's usual place, else the first place
 * with a closed duration in `shelfLife`, else `null` (unknown).
 */
export function defaultStorageFor(shelfLife: ShelfLife | null | undefined, department: Department | null | undefined): LotStorage | null {
  if (shelfLife?.defaultStorage) return shelfLife.defaultStorage;
  if (department && DEPARTMENT_STORAGE[department]) return DEPARTMENT_STORAGE[department];
  if (shelfLife?.fridge?.closed) return "fridge";
  if (shelfLife?.pantry?.closed) return "pantry";
  if (shelfLife?.freezer?.closed) return "freezer";
  return null;
}

export interface SuggestExpiryInput {
  shelfLife: ShelfLife | null | undefined;
  action: ExpirySuggestionAction;
  storage: LotStorage | null;
  /** Today's ISO date (YYYY-MM-DD) in Europe/Rome (`zonedDate`). */
  today: string;
  /** Purchase date for `add`; defaults to `today`. */
  purchasedOn?: string | null;
  /** Current expiry date on the lot, if any. */
  currentExpiresOn?: string | null;
  /** Source of `currentExpiresOn`; null with a date counts as "user" (frigo.md A.1). */
  currentSource?: LotExpirySource | null;
}

export function suggestExpiry(input: SuggestExpiryInput): string | null {
  const { shelfLife, action, storage, today, purchasedOn, currentExpiresOn, currentSource } = input;

  if (action === "add") {
    // A user-written date (e.g. printed on the package) always wins while closed (frigo.md §6.2, A.3).
    if (currentExpiresOn && (currentSource === "user" || currentSource == null)) {
      return currentExpiresOn;
    }
    if (!shelfLife || !storage) return null;
    const min = shelfLife[storage]?.closed?.min;
    if (min === undefined) return null;
    return addDays(purchasedOn ?? today, min);
  }

  if (action === "open") {
    if (!shelfLife || !storage) return null;
    const min = shelfLife[storage]?.open?.min;
    if (min === undefined) return null;
    const candidate = addDays(today, min);
    // Closest between the existing date and today + open duration (frigo.md §6.2, A.3).
    if (currentExpiresOn && currentExpiresOn < candidate) return currentExpiresOn;
    return candidate;
  }

  if (action === "to_freezer") {
    const min = shelfLife?.freezer?.closed?.min;
    if (min === undefined) return null;
    return addDays(today, min);
  }

  // from_freezer: today + open duration in fridge (frigo.md §6.2, A.3).
  const min = shelfLife?.fridge?.open?.min;
  if (min === undefined) return null;
  return addDays(today, min);
}

/**
 * Whether a lot with no date is older than its food usually lasts there (the longest time of the
 * catalogue, not the prudent one of the proposals). A date someone confirmed always wins, and with
 * no time in the catalogue nobody can say: false. It only raises a question, never a verdict.
 * `touchedOn`: the last day someone changed the lot. A purchase may refill an old one, so the day it
 * was created would call fresh food old.
 */
export function isPastUsualLife(
  lot: { expiresOn: string | null; storage: LotStorage | null; openedOn: string | null; touchedOn: string },
  food: { shelfLife: ShelfLife | null | undefined; department: Department | null | undefined },
  today: string,
): boolean {
  if (lot.expiresOn !== null) return false;
  const storage = lot.storage ?? defaultStorageFor(food.shelfLife, food.department);
  const range = storage ? food.shelfLife?.[storage]?.[lot.openedOn ? "open" : "closed"] : undefined;
  return !!range && addDays(lot.openedOn ?? lot.touchedOn, range.max ?? range.min) < today;
}

export type ExpiryStatus = "none" | "ok" | "expiring" | "expired";

export interface ExpiryClassification {
  status: ExpiryStatus;
  /** 0 = today, 1..3 = expiring, >3 = ok, <0 = expired; null when `expiresOn` is null. */
  daysLeft: number | null;
}

/** Classify a confirmed expiry date relative to `today` in Europe/Rome (frigo.md §6.3, A.3). */
export function classifyExpiry(expiresOn: string | null, today: string): ExpiryClassification {
  if (!expiresOn) return { status: "none", daysLeft: null };
  const daysLeft = daysBetween(today, expiresOn);
  if (daysLeft < 0) return { status: "expired", daysLeft };
  if (daysLeft <= 3) return { status: "expiring", daysLeft };
  return { status: "ok", daysLeft };
}

export interface UseSoonLot {
  ingredientId: string;
  quantityState: LotQuantityState;
  expiresOn: string | null;
}

/**
 * «Da usare presto» signal for recommendations (frigo.md §8.1, A.6):
 * 1 if a confirmed non-absent lot expires today or tomorrow (0–1 days),
 * 0.6 if in 2–3 days, 0 otherwise (including undated, expired or absent lots).
 */
export function useSoonSignal(lots: readonly UseSoonLot[], today: string): Map<string, 0 | 0.6 | 1> {
  const out = new Map<string, 0 | 0.6 | 1>();
  for (const lot of lots) {
    const prev = out.get(lot.ingredientId) ?? 0;
    let score: 0 | 0.6 | 1 = 0;
    if (lot.quantityState !== "absent" && lot.expiresOn) {
      const { status, daysLeft } = classifyExpiry(lot.expiresOn, today);
      if (status === "expiring" && daysLeft !== null) {
        score = daysLeft <= 1 ? 1 : 0.6;
      }
    }
    if (!out.has(lot.ingredientId) || score > prev) {
      out.set(lot.ingredientId, score);
    }
  }
  return out;
}

/** A persisted date has been confirmed, including suggested dates accepted by the user. */
export function isLotExpired(lot: { expiresOn: string | null }, today: string): boolean {
  return lot.expiresOn !== null && lot.expiresOn < today;
}
