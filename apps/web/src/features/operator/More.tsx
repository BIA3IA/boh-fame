import { Button } from "../../components/ui/Button.tsx";
import styles from "./OperatorCatalog.module.css";

/** «Mostra altri» under a list that shows only its first rows, with how many are on screen. */
export function More({ shown, total, what, loading, onMore }: { shown: number; total: number; what: string; loading: boolean; onMore: () => void }) {
  if (shown >= total) return null;
  return (
    <div className={styles.more}>
      <p className={styles.itemMeta}>
        Ne vedi <span className="num">{shown}</span> su <span className="num">{total}</span>.
      </p>
      <Button variant="secondary" disabled={loading} onClick={onMore} aria-label={`Mostra altri ${what}`}>
        {loading ? "Carico…" : "Mostra altri"}
      </Button>
    </div>
  );
}
