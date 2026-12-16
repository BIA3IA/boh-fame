import type { BudgetMode } from "@boh/contracts";
import { useCallback, useSyncExternalStore } from "react";

/**
 * The "Scopri" context (spec §4.2): people, time, budget, extras. Generic
 * filters that may be restored (spec §4.2), kept in this browser and never in
 * a shareable URL; pantry and store live in their own preferences.
 */
export interface SearchContext {
  people: number;
  maxMinutes: number | null;
  budget: { cents: number; mode: BudgetMode } | null;
  maxExtras: number | null;
  avoidRecent: boolean;
}

export const DEFAULT_CONTEXT: SearchContext = { people: 2, maxMinutes: null, budget: null, maxExtras: null, avoidRecent: false };

const KEY = "bohfame.context";
const EVENT = "bohfame:context";
let memory: string | null = null;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return memory;
  }
}

let cacheRaw: string | null | undefined;
let cacheValue: SearchContext = DEFAULT_CONTEXT;

function parse(raw: string | null): SearchContext {
  if (!raw) return DEFAULT_CONTEXT;
  try {
    const v = JSON.parse(raw) as Partial<SearchContext>;
    const people = Number.isInteger(v.people) && v.people! >= 1 && v.people! <= 50 ? v.people! : DEFAULT_CONTEXT.people;
    const maxMinutes = Number.isInteger(v.maxMinutes) && v.maxMinutes! > 0 ? v.maxMinutes! : null;
    const budget =
      v.budget && Number.isInteger(v.budget.cents) && v.budget.cents >= 0 && (v.budget.mode === "total" || v.budget.mode === "per_person")
        ? { cents: v.budget.cents, mode: v.budget.mode }
        : null;
    const maxExtras = Number.isInteger(v.maxExtras) && v.maxExtras! >= 0 && v.maxExtras! <= 10 ? v.maxExtras! : null;
    return { people, maxMinutes, budget, maxExtras, avoidRecent: v.avoidRecent === true };
  } catch {
    return DEFAULT_CONTEXT;
  }
}

function snapshot(): SearchContext {
  const raw = readRaw();
  if (raw !== cacheRaw) {
    cacheRaw = raw;
    cacheValue = parse(raw);
  }
  return cacheValue;
}

export function writeContext(next: SearchContext): void {
  const raw = JSON.stringify(next);
  memory = raw;
  try {
    window.localStorage.setItem(KEY, raw);
  } catch {
    /* storage blocked: memory is enough for this tab */
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function useSearchContext(): [SearchContext, (patch: Partial<SearchContext>) => void] {
  const value = useSyncExternalStore(subscribe, snapshot, () => DEFAULT_CONTEXT);
  const update = useCallback((patch: Partial<SearchContext>) => writeContext({ ...snapshot(), ...patch }), []);
  return [value, update];
}
