import type { CalendarDays, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { useCallback, useState } from "react";
import { visibleSlots } from "./data.ts";

/**
 * Which places of the week are open (owner's choice, 24/12/2026, docs/decisions.md): each one closes
 * and opens by its name, and the device remembers it. A place never touched is open when the week
 * would have shown it before (lunch, dinner, the pinned ones, those with a meal), closed otherwise.
 */
export const OPEN_SLOTS_KEY = "boh:settimana-pasti";

type Chosen = Partial<Record<MealSlot, boolean>>;

function readChosen(): Chosen {
  try {
    const raw = window.localStorage.getItem(OPEN_SLOTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(MEAL_SLOTS.flatMap((s) => (typeof (parsed as Chosen)[s] === "boolean" ? [[s, (parsed as Chosen)[s]]] : [])));
  } catch {
    // Storage off (private window) or a broken value: the defaults.
    return {};
  }
}

export function useOpenSlots(days: CalendarDays["days"], pinned: readonly MealSlot[]) {
  const [chosen, setChosen] = useState<Chosen>(readChosen);
  const shown = visibleSlots(days, pinned, false);
  const isOpen = (slot: MealSlot) => chosen[slot] ?? shown.includes(slot);
  const toggle = useCallback(
    (slot: MealSlot, open: boolean) =>
      setChosen((prev) => {
        const next = { ...prev, [slot]: open };
        try {
          window.localStorage.setItem(OPEN_SLOTS_KEY, JSON.stringify(next));
        } catch {
          // Not remembered, still open or closed for now.
        }
        return next;
      }),
    [],
  );
  return { isOpen, toggle };
}
