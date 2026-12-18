import { useCallback, useSyncExternalStore } from "react";

/**
 * What this tab has already proposed (spec §13.5): the last 20 ids and
 * whether Sorprendimi is on. Kept in sessionStorage so that going to a recipe
 * and back shows the same proposals instead of new ones.
 */
export interface DecideState {
  history: string[];
  surprise: boolean;
  /** Changes on every Sorprendimi press: a fresh draw with the same seed rules. */
  draw: number;
  /** The filters the history belongs to: other filters, other proposals, start again. */
  filters: string | null;
}

const KEY = "bohfame.decide";
const EVENT = "bohfame:decide";
const EMPTY: DecideState = { history: [], surprise: false, draw: 0, filters: null };
export const HISTORY_SIZE = 20;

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
