import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui/Button.tsx";
import f from "../forms.module.css";
import styles from "./OperatorCatalog.module.css";

/** What an action just did, shown where it was done: `index` is the place of its row in the list. */
export interface RowOutcome {
  id: number;
  index: number;
  text: string;
  /** What one can do about it, beside «Chiudi». */
  action?: ReactNode;
}

/** The button of the row nearest to an outcome: the ones after it first, then the ones before. */
function buttonNear(outcome: HTMLElement | null): HTMLElement | null {
  const row = outcome?.closest("li");
  for (const step of ["nextElementSibling", "previousElementSibling"] as const) {
    for (let near = row?.[step]; near; near = near[step]) {
      const button = near.querySelector<HTMLElement>("button:not(:disabled)");
      if (button) return button;
    }
  }
  return null;
}

/** Closing an outcome: `near` is what may take the focus in its place, null when no row is left. */
export type OnCloseOutcome = (near: HTMLElement | null) => void;

/** The outcome takes the focus, which also scrolls it into view: the button pressed is gone by then. */
export function Outcome({ text, action, onClose }: { text: string; action?: ReactNode; onClose: OnCloseOutcome }) {
  const qc = useQueryClient();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  // While the list loads again, the row nearby may be the one that is about to leave it.
  const close = () => onClose(qc.isFetching() > 0 ? null : buttonNear(ref.current));
  return (
    <div ref={ref} tabIndex={-1} className={`${styles.notice} ${styles.outcome}`} role="status">
      <p className={styles.noticeText}>{text}</p>
      <div className={f.actions}>
        {action}
        <Button variant={action ? "quiet" : "secondary"} onClick={close}>
          Chiudi
        </Button>
      </div>
    </div>
  );
}

/**
 * A list with the outcome in the place of the row it is about. The row usually leaves the list
 * right after: the outcome stays, even when the list is left empty.
 */
export function OutcomeRows<T>({ items, outcome, onClose, empty, children }: {
  items: readonly T[];
  outcome: RowOutcome | null;
  onClose: OnCloseOutcome;
  empty?: string;
  /** A row, with its key. */
  children: (item: T, index: number) => ReactNode;
}) {
  const rows = items.map(children);
  if (outcome) {
    rows.splice(
      Math.min(outcome.index, rows.length),
      0,
      <li key={`outcome:${outcome.id}`} className={styles.outcomeRow}>
        <Outcome text={outcome.text} action={outcome.action} onClose={onClose} />
      </li>,
    );
  }
  return (
    <>
      {rows.length > 0 ? <ul className={styles.rows}>{rows}</ul> : null}
      {items.length === 0 && empty ? <p className={styles.sectionEmpty}>{empty}</p> : null}
    </>
  );
}

/**
 * A panel opened by a button that goes away while it is open. `cancel` closes it and gives the
 * focus back to the button; `done` only closes it, since the focus goes to the outcome.
 */
export function useOpener() {
  const button = useRef<HTMLButtonElement>(null);
  const back = useRef(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open || !back.current) return;
    back.current = false;
    button.current?.focus();
  }, [open]);
  const show = useCallback(() => setOpen(true), []);
  const done = useCallback(() => setOpen(false), []);
  const cancel = useCallback(() => {
    back.current = true;
    setOpen(false);
  }, []);
  return { button, open, show, cancel, done };
}
