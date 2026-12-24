import type { ReactNode } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { cap } from "../../lib/text.ts";
import { type ListTotal, toCheckText, unpricedText } from "./text.ts";
import styles from "./lists.module.css";

/**
 * The list in one line and a bar: how much, and how much of it is in the cart. What the amount leaves out is
 * always right under it. With `onUnpriced` that is a button, which leaves only those rows on the page.
 */
export function ListSummary({
  total,
  priced,
  done,
  count,
  onlyUnpriced = false,
  onUnpriced,
  children,
}: {
  total: ListTotal;
  /** There is a store: without one there are no prices to talk about. */
  priced: boolean;
  done: number;
  count: number;
  onlyUnpriced?: boolean;
  onUnpriced?: () => void;
  children?: ReactNode;
}) {
  const missing = total.unpriced.length;
  return (
    <section className={styles.totals} aria-label="Riepilogo">
      <p className={styles.totalRow}>
        {total.amount ? (
          <span>
            <strong className={styles.totalValue}>{cap(total.amount)}</strong> <span className={styles.muted}>da spendere</span>
          </span>
        ) : null}
        <span className={styles.totalCount}>
          {done} di {count} nel carrello
        </span>
      </p>
      <span className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={count} aria-valuenow={done} aria-label="Righe prese">
        <span style={{ transform: `scaleX(${count ? done / count : 0})` }} />
      </span>
      {!priced ? <p className={styles.totalNote}>Scegli un negozio per vedere i prezzi.</p> : null}
      {missing > 0 || total.toCheck > 0 || onlyUnpriced || children ? (
        <div className={styles.totalNotes}>
          {onUnpriced && (missing > 0 || onlyUnpriced) ? (
            <>
              {onlyUnpriced ? <span className={styles.totalNote}>{missing > 0 ? unpricedText(missing) : "Tutti i prodotti hanno un prezzo"}</span> : null}
              <Button variant="quiet" onClick={onUnpriced}>
                {onlyUnpriced ? "Mostra tutta la lista" : unpricedText(missing)}
              </Button>
            </>
          ) : missing > 0 ? (
            <span className={styles.totalNote}>{unpricedText(missing)}</span>
          ) : null}
          {total.toCheck > 0 ? <span className={styles.totalNote}>{toCheckText(total.toCheck)}</span> : null}
          {children}
        </div>
      ) : null}
    </section>
  );
}
