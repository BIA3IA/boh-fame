import { House, UserRound } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import type { HouseSummary } from "@boh/contracts";
import type { Scope } from "./data.ts";
import styles from "./houses.module.css";

/**
 * «Mie · Casa Milano · Casa di mamma» on top of Dispensa, Liste and Calendario (§3.3): only the
 * choice, alone on its row. The house itself is managed in «Casa».
 * Nothing shows for a person without houses: their pages look as before.
 */
export function ScopePicker({ scope, houses, onChange, label }: { scope: Scope; houses: HouseSummary[]; onChange: (houseId: string | null) => void; label: string }) {
  if (houses.length === 0) return null;
  const current = scope.kind === "house" ? scope.house.id : null;
  return (
    <div className={styles.scope} role="group" aria-label={label}>
      <button type="button" className={styles.scopeButton} aria-pressed={current === null} onClick={() => onChange(null)}>
        <Icon as={UserRound} size={18} /> Mie
      </button>
      {houses.map((h) => (
        <button key={h.id} type="button" className={`${styles.scopeButton} ${styles.scopeHouse}`} aria-pressed={current === h.id} onClick={() => onChange(h.id)}>
          <Icon as={House} size={18} /> <span className={styles.scopeName}>{h.name}</span>
        </button>
      ))}
    </div>
  );
}
