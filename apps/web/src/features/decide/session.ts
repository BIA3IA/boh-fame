import { useCallback, useSyncExternalStore } from "react";

/**
 * What this tab has already proposed in this round (spec §13.5, adapted: endless rounds) and
 * whether Sorprendimi is on. Kept in sessionStorage so that going to a recipe and back shows
 * the same proposals instead of new ones.
 */
export interface DecideState {
  /** Ids proposed in this round, oldest first: the next page skips them. */
  history: string[];
  /** Ids that were on screen when the page was asked: a new round skips them too. */
  onScreen: string[];
  surprise: boolean;
  /** Changes on every Sorprendimi press: a fresh draw with the same seed rules. */
  draw: number;
  /** The filters the history belongs to: other filters, other proposals, start again. */
  filters: string | null;
}

const KEY = "bohfame.decide";
const EVENT = "bohfame:decide";
const EMPTY: DecideState = { history: [], onScreen: [], surprise: false, draw: 0, filters: null };
/** The API takes up to 60 ids: rounds of up to 60 recipes before anything comes back. */
/** At most this many ids on screen, as the API accepts (`onScreen` in the search contract). */
export const ON_SCREEN_SIZE = 48;
export const HISTORY_SIZE = 60;

let cacheRaw: string | null | undefined;
let cacheValue: DecideState = EMPTY;
let memory: string | null = null;

function raw(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return memory;
  }
}

function snapshot(): DecideState {
  const r = raw();
  if (r !== cacheRaw) {
    cacheRaw = r;
    try {
      const v = r ? (JSON.parse(r) as Partial<DecideState>) : {};
      cacheValue = {
        history: Array.isArray(v.history) ? v.history.filter((x) => typeof x === "string").slice(-HISTORY_SIZE) : [],
        onScreen: Array.isArray(v.onScreen) ? v.onScreen.filter((x) => typeof x === "string").slice(-ON_SCREEN_SIZE) : [],
        surprise: v.surprise === true,
        draw: Number.isInteger(v.draw) ? v.draw! : 0,
        filters: typeof v.filters === "string" ? v.filters : null,
      };
    } catch {
      cacheValue = EMPTY;
    }
  }
  return cacheValue;
}

function write(next: DecideState) {
  const r = JSON.stringify(next);
  memory = r;
  try {
    window.sessionStorage.setItem(KEY, r);
  } catch {
    /* memory only */
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

export function useDecideState(): [DecideState, (fn: (s: DecideState) => DecideState) => void] {
  const state = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const set = useCallback((fn: (s: DecideState) => DecideState) => write(fn(snapshot())), []);
  return [state, set];
}

/**
 * The state for the next page, from the ones on screen: they join the round's history, so the
 * next page skips them. When the page on screen started a new round (`newRound` from the API),
 * the old round is forgotten and the history is only this page.
 */
export function nextPage(s: DecideState, shown: string[], newRound: boolean, patch: Partial<DecideState> = {}): DecideState {
  const kept = newRound ? [] : s.history.filter((h) => !shown.includes(h));
  return { ...s, ...patch, history: [...kept, ...shown].slice(-HISTORY_SIZE), onScreen: shown };
}
