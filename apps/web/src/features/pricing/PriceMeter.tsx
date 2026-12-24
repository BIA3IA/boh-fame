import type { PriceLevel } from "./storeGroups.ts";
import styles from "./stores.module.css";

/** Three bars, filled as far as the prices we know: always beside the words that say it. */
export function PriceMeter({ level, large = false }: { level: PriceLevel; large?: boolean }) {
  return (
    <span className={styles.meter} data-large={large || undefined} aria-hidden="true">
      {[1, 2, 3].map((n) => (
        <span key={n} data-on={n <= level || undefined} />
      ))}
    </span>
  );
}
