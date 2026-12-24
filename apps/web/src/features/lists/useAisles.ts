import { useState } from "react";

const keyOf = (listId: string) => `boh:list-aisles:${listId}`;

function read(listId: string): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(keyOf(listId)) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter((e): e is [string, boolean] => typeof e[1] === "boolean"));
  } catch {
    return {};
  }
}

/**
 * Which aisles of a list are open, on this device (docs/decisions.md, «Reparti che si chiudono»).
 * What was pressed is remembered per list; the rest is open, except an aisle that was already all in
 * the cart when the page opened. One that gets finished while the list is in use stays open: closing
 * it then would pull the rows under the finger.
 */
export function useAisles(listId: string) {
  const [chosen, setChosen] = useState(() => read(listId));
  // Filled once, from the first rows the page has: later ticks and refreshes don't change it.
  const [doneAtStart, setDoneAtStart] = useState<Set<string> | null>(null);
  /** Called while rendering the rows, with the aisles all in the cart now: only the first call counts. */
  const view = (doneNow: string[]) => {
    const done = doneAtStart ?? new Set(doneNow);
    if (doneAtStart === null) setDoneAtStart(done);
    return { isOpen: (aisle: string) => chosen[aisle] ?? !done.has(aisle), set };
  };
  const set = (aisles: string[], open: boolean) =>
    setChosen((now) => {
      const next = { ...now, ...Object.fromEntries(aisles.map((a) => [a, open])) };
      try {
        window.localStorage.setItem(keyOf(listId), JSON.stringify(next));
      } catch {
        // Full or refused: it is remembered until the page closes.
      }
      return next;
    });
  return view;
}
