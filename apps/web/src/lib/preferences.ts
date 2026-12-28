import { useCallback, useSyncExternalStore } from "react";

/**
 * Per-browser conveniences (current store, pantry, loyalty card). Not private
 * data: ids are opaque and the server still checks ownership on every use.
 * Storage may be unavailable (private mode): everything works without it.
 */
const PREFIX = "bohfame.";
const EVENT = "bohfame:preference";

export function readPreference(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return memory.get(key) ?? null;
  }
}

const memory = new Map<string, string | null>();

export function writePreference(key: string, value: string | null): void {
  memory.set(key, value);
  try {
    if (value === null) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, value);
  } catch {
    /* storage blocked: the in-memory value is enough for this tab */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
}

function subscribe(onChange: () => void): () => void {
  const handler = () => onChange();
  window.addEventListener(EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

/**
 * `owner.<principalId>`: «Mie» or a house in Liste and Calendario, remembered per person (condivisione.md §3.3).
 * `salesContextId`: the store in use; "" when the person picked none, null when they never chose.
 * `pantryId`: the pantry proposals, costs and new lists start from. `lastPantryId`: only the one
 * looked at last, which «Boh, dispensa» opens again: looking at a pantry never changes the other.
 * `loyalty`: a visitor's «ho la carta», one for every store; an account keeps its cards on the server.
 * `listView`: «recipe» when shopping lists are seen by recipe; by aisle otherwise.
 * `cookVoice`, `cookAwake`: «Leggi i passi» and «Schermo acceso» in cook mode, "1" when on.
 */
export type PreferenceKey = "cookVoice" | "cookAwake" | "listView" | "salesContextId" | "pantryId" | "lastPantryId" | "loyalty" | `owner.${string}`;

export function usePreference(key: PreferenceKey): [string | null, (v: string | null) => void] {
  const value = useSyncExternalStore(subscribe, () => readPreference(key), () => null);
  const set = useCallback((v: string | null) => writePreference(key, v), [key]);
  return [value, set];
}
