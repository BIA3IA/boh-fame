import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

/**
 * What one has written on the meals and not sent yet: the comment, a comment being edited, the
 * note, the free text. It lives in the page, not in the panel: a press outside, Escape, «Chiudi» or
 * another day close the panel, and the meal opened again finds it. Leaving the calendar drops it:
 * nothing is stored in the browser.
 */
export type MealDrafts = {
  comment?: string;
  /** The key of the last try to send, by its text: a retry of the same text is the same comment, also from a panel opened again. */
  commentKey?: { body: string; key: string };
  /** By comment: the text, and the one it started from. */
  edits?: Readonly<Record<string, { text: string; from: string }>>;
  note?: string;
  freeText?: string;
};

const NONE: MealDrafts = {};

export class DraftStore {
  #byMeal = new Map<string, MealDrafts>();
  #listeners = new Set<() => void>();

  get = (mealId: string): MealDrafts => this.#byMeal.get(mealId) ?? NONE;

  update = (mealId: string, change: (now: MealDrafts) => MealDrafts) => {
    const now = this.get(mealId);
    const next = change(now);
    if (next === now) return;
    this.#byMeal.set(mealId, next);
    for (const listener of this.#listeners) listener();
  };

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
}

export const DraftsContext = createContext<DraftStore | null>(null);

/** The drafts of a meal, and how to change them; it works after the panel closed too. */
export function useMealDrafts(mealId: string) {
  const store = useContext(DraftsContext);
  if (!store) throw new Error("useMealDrafts outside the calendar page");
  const drafts = useSyncExternalStore(store.subscribe, () => store.get(mealId));
  const update = useCallback((change: (now: MealDrafts) => MealDrafts) => store.update(mealId, change), [store, mealId]);
  return [drafts, update] as const;
}

/** An edit opened and left as it was is not half written. */
export const editUnsaved = (edit: { text: string; from: string } | undefined) => !!edit && edit.text !== edit.from;

export function withoutEdit(now: MealDrafts, id: string): MealDrafts {
  if (!now.edits?.[id]) return now;
  const { [id]: _gone, ...edits } = now.edits;
  return { ...now, edits };
}
