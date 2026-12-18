import { House, UserRound } from "lucide-react";
import { Link } from "react-router";
import { Icon } from "../../components/ui/Icon.tsx";
import type { HouseSummary } from "@boh/contracts";
import type { Scope } from "./data.ts";
import styles from "./houses.module.css";

/**
 * «Mie · Casa Milano · Casa di mamma» on top of Dispensa and Liste (§3.3).
 * Nothing shows for a person without houses: their pages look as before.
 */
export function ScopePicker({ scope, houses, onChange, label }: { scope: Scope; houses: HouseSummary[]; onChange: (houseId: string | null) => void; label: string }) {
  if (houses.length === 0) return null;
  const current = scope.kind === "house" ? scope.house.id : null;
  return (
    <div className={styles.scopeBar}>
      <div className={styles.scope} role="group" aria-label={label}>
        <button type="button" className={styles.scopeButton} aria-pressed={current === null} onClick={() => onChange(null)}>
          <Icon as={UserRound} size={18} /> Mie
        </button>
        {houses.map((h) => (
          <button key={h.id} type="button" className={styles.scopeButton} aria-pressed={current === h.id} onClick={() => onChange(h.id)}>
            <Icon as={House} size={18} /> {h.name}
          </button>
        ))}
      </div>
      {scope.kind === "house" ? (
        <Link to={`/casa/${scope.house.id}`} className={styles.scopeManage}>
          Gestisci la casa
        </Link>
      ) : null}
    </div>
  );
}
