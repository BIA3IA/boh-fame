import { useEffect } from "react";

/**
 * Tells the row a form is in that something in it is not saved yet, so that the row, closed, says
 * «da salvare». Taken back when it is saved, and when the form goes. `report` must stay the same.
 */
export function useDraft(dirty: boolean, report: (dirty: boolean) => void) {
  useEffect(() => {
    if (!dirty) return;
    report(true);
    return () => report(false);
  }, [dirty, report]);
}
