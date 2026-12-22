import { type RefObject, useEffect, useRef } from "react";
import { Button } from "./Button.tsx";
import styles from "./More.module.css";

/**
 * «Mostra altri» under a list that shows only its first rows, with how many are on screen.
 * `atLeast`: the total is where the server stops counting, there may be more.
 */
export function More({
  shown,
  total,
  what,
  loading = false,
  atLeast = false,
  onMore,
}: {
  shown: number;
  total: number;
  what: string;
  loading?: boolean;
  atLeast?: boolean;
  onMore: () => void;
}) {
  if (shown >= total) return null;
  return (
    <div className={styles.more}>
      <p className={styles.count}>
        Ne vedi <span className="num">{shown}</span> su {atLeast ? "almeno " : ""}
        <span className="num">{total}</span>.
      </p>
      <Button variant="secondary" disabled={loading} onClick={onMore} aria-label={`Mostra altri ${what}`}>
        {loading ? "Carico…" : "Mostra altri"}
      </Button>
    </div>
  );
}

/**
 * After «Mostra altri» the focus goes to the first new row (the rows need `tabIndex={-1}`), wherever
 * the button went. Call `mark` when more rows are asked for; another `list` forgets it.
 */
export function useFirstNewRow<T extends HTMLElement>(count: number, list: string): { ref: RefObject<T | null>; mark: () => void } {
  const ref = useRef<T>(null);
  const from = useRef<number | null>(null);
  useEffect(() => {
    from.current = null;
  }, [list]);
  useEffect(() => {
    if (from.current === null || count <= from.current) return;
    (ref.current?.children[from.current] as HTMLElement | undefined)?.focus();
    from.current = null;
  }, [count]);
  return { ref, mark: () => (from.current = count) };
}
