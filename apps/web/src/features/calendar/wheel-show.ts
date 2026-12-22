import type { Meal, MealWheelDraw } from "@boh/contracts";
import { useCallback, useState } from "react";

/** A spin on screen. Until the wheel stops, `settled` is false and the page keeps saying what it said before. */
export type WheelShow = { draw: MealWheelDraw; settled: boolean };

type State = { at: Meal; seen: string | null; held: Meal | null; show: WheelShow | null };

const byWheel = (meal: Meal) => meal.decided?.how === "wheel" || meal.decided?.how === "deadline_wheel";

function next(s: State, now: Meal): State {
  const last = now.wheel?.last ?? null;
  const seen = last?.id ?? s.seen;
  const current = last !== null && !last.undone && byWheel(now) ? last : null;
  if (!current) return { at: now, seen, held: null, show: null };
  if (current.id === s.seen) return { ...s, at: now };
  // Turned under the reader's eyes: from the options they had in front, and only then.
  const held = s.held ?? (s.at.kind === "undecided" ? s.at : null);
  return { at: now, seen, held, show: held && { draw: current, settled: false } };
}

/**
 * A meal whose wheel turns while its panel is open (docs/algoritmi/calendario-proposte.md §6.3): by
 * the reader, by someone else or by the deadline, the page finds out the same way, from the meal's
 * last draw. Each draw is shown once: reading the meal again never turns the wheel again, and one
 * from before the panel opened is only told. `meal` is what the panel shows: the one still to be
 * decided until the wheel stops, or its title would say the result first.
 */
export function useWheelShow(current: Meal): { meal: Meal; held: Meal | null; show: WheelShow | null; settle: () => void; dismiss: () => void } {
  const [state, setState] = useState<State>(() => ({ at: current, seen: current.wheel?.last.id ?? null, held: null, show: null }));
  let s = state;
  if (s.at !== current) {
    s = next(s, current);
    setState(s);
  }
  const settle = useCallback(() => setState((now) => (now.show ? { ...now, held: null, show: { ...now.show, settled: true } } : now)), []);
  const dismiss = useCallback(() => setState((now) => ({ ...now, held: null, show: null })), []);
  return { meal: s.held ?? current, held: s.held, show: s.show, settle, dismiss };
}
