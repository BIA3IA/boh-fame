import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

/** Words half written, and the ones they started from: someone else may change those meanwhile. */
export type Draft = { text: string; from: string };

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
  /** By comment. */
  edits?: Readonly<Record<string, Draft>>;
  note?: Draft;
  freeText?: Draft;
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
export const editUnsaved = (edit: Draft | undefined) => !!edit && edit.text !== edit.from;

/** A field of the meal written over what it says `now`; back to the words it started from, it is no draft. */
export function written(draft: Draft | undefined, now: string, text: string): Draft | undefined {
  const from = draft?.from ?? now;
  return text === from ? undefined : { text, from };
}

/** Whether there is something to save: not the words it started from, nor what the meal says by now. */
export const draftUnsaved = (draft: Draft | undefined, now: string) => !!draft && ![draft.from.trim(), now].includes(draft.text.trim());

export function withoutEdit(now: MealDrafts, id: string): MealDrafts {
  if (!now.edits?.[id]) return now;
  const { [id]: _gone, ...edits } = now.edits;
  return { ...now, edits };
}
