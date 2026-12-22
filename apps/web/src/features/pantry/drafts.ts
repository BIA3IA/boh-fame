import { createContext, use, useEffect, useRef, useState } from "react";

/**
 * What is being typed in the forms of the rows, by food and by form. The page keeps it, so opening
 * another row or another choice loses nothing; it goes away when it is saved or cancelled.
 */
export type Drafts = Map<string, Map<string, object>>;

export const DraftsContext = createContext<Drafts>(new Map());

export function useDraft<T extends object>(lotId: string, form: string, start: () => T) {
  const drafts = use(DraftsContext);
  const [value, setValue] = useState<T>(() => (drafts.get(lotId)?.get(form) as T | undefined) ?? start());
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) return;
    if (!drafts.has(lotId)) drafts.set(lotId, new Map());
    drafts.get(lotId)!.set(form, value);
  }, [drafts, lotId, form, value]);
  return {
    value,
    set: (patch: Partial<T>) => {
      typed.current = true;
      setValue((cur) => ({ ...cur, ...patch }));
    },
    /** Forget what was typed and start from the food as it is now. */
    restart: () => {
      typed.current = false;
      const forms = drafts.get(lotId);
      forms?.delete(form);
      if (forms?.size === 0) drafts.delete(lotId);
      setValue(start());
    },
  };
}
