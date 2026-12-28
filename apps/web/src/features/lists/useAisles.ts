import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** Long enough to see the last tick land, short enough to be its consequence. */
const CLOSE_AFTER_MS = 600;

/** Where an aisle is on the page: `ListDetailPage` puts it around each one. */
const boxOf = (aisle: string) => document.querySelector<HTMLElement>(`[data-aisle="${aisle}"]`);

/**
 * Which aisles of a list are open (docs/decisions.md, «La lista: prima il cibo»). The food is the page, so
 * they are all open, except the ones all in the cart: those close by themselves, also while the list is in
 * use, and open again when something in them is unticked or comes in. Pressing a header wins until the
 * aisle is finished, or unfinished, again. Nothing is remembered: closed aisles, days later, were a list
 * that showed no food.
 *
 * Seen by recipe, the cards are the recipes and do the same.
 *
 * `doneNow`: the aisles and recipes all in the cart; null until the list is here.
 */
export function useAisles(doneNow: string[] | null) {
  const [closed, setClosed] = useState<ReadonlySet<string> | null>(null);
  if (closed === null && doneNow) setClosed(new Set(doneNow));
  const before = useRef<Set<string> | null>(null);
  const timers = useRef(new Map<string, number>());
  const cancel = (aisle: string) => {
    window.clearTimeout(timers.current.get(aisle));
    timers.current.delete(aisle);
  };
  const put = (aisles: string[], open: boolean) =>
    setClosed((now) => {
      const next = new Set(now);
      for (const a of aisles) if (open) next.delete(a);
        else next.add(a);
      return next;
    });

  const close = (aisle: string) => {
    timers.current.delete(aisle);
    const box = boxOf(aisle);
    const was = box?.getBoundingClientRect();
    // Not on the page (the list is seen by recipe, or by aisle): nothing moves.
    if (!box || !was) return put([aisle], false);
    // Somebody is writing in it, or it is above what one is looking at: closing would lose the words, or move the page.
    if (box.querySelector("form") || was.bottom < 0) return;
    const header = box.querySelector("button");
    if (box.contains(document.activeElement)) header?.focus({ preventScroll: true });
    flushSync(() => put([aisle], false));
    // It began above the screen: its header comes back in sight, and the next aisle under it.
    if (was.top < 0) header?.scrollIntoView({ block: "start" });
  };

  const key = doneNow?.join(" ") ?? null;
  useEffect(() => {
    if (key === null) return;
    const now = new Set(key.split(" ").filter(Boolean));
    const was = before.current;
    before.current = now;
    if (!was) return;
    for (const a of now) if (!was.has(a)) timers.current.set(a, window.setTimeout(() => close(a), CLOSE_AFTER_MS));
    const undone = [...was].filter((a) => !now.has(a));
    undone.forEach(cancel);
    if (undone.length > 0) put(undone, true);
  }, [key]);
  useEffect(() => {
    const all = timers.current;
    return () => all.forEach((t) => window.clearTimeout(t));
  }, []);

  return {
    isOpen: (aisle: string) => !closed?.has(aisle),
    set: (aisles: string[], open: boolean) => {
      aisles.forEach(cancel);
      put(aisles, open);
    },
  };
}
