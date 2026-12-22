import { Segmented } from "../../components/ui/Segmented.tsx";
import type { HouseSummary } from "@boh/contracts";
import { houseLabel, type Scope } from "./data.ts";
import styles from "./houses.module.css";

/** Not the id of a house: ids are UUIDs. */
const ME = "me";

/**
 * «Le mie | Casa Milano | Casa di mamma» on top of Liste and Calendario (§3.3): only the choice,
 * alone on its row. `mine` agrees with what the page holds («Le mie» liste, «Il mio» calendario).
 * The house itself is managed in «Casa».
 * Nothing shows for a person without houses: their pages look as before.
 */
export function ScopePicker({
  scope,
  houses,
  onChange,
  label,
  mine,
}: {
  scope: Scope;
  houses: HouseSummary[];
  onChange: (houseId: string | null) => void;
  label: string;
  mine: string;
}) {
  if (houses.length === 0) return null;
  return (
    <div className={styles.scope}>
      <Segmented
        flow
        label={label}
        value={scope.kind === "house" ? scope.house.id : ME}
        onChange={(v) => onChange(v === ME ? null : v)}
        options={[{ value: ME, label: mine }, ...houses.map((h) => ({ value: h.id, label: houseLabel(h.name) }))]}
      />
    </div>
  );
}
