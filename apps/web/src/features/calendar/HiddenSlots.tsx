import type { MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { SLOT_LABEL } from "./data.ts";
import styles from "./calendar.module.css";

/**
 * «Mostra colazione, merenda e dolce»: the places left out because empty, by name. It stays, to
 * put them away again, so the focus has where to be. `slots`: those shown anyway.
 */
export function HiddenSlotsToggle({ slots, open, onToggle }: { slots: readonly MealSlot[]; open: boolean; onToggle: (open: boolean) => void }) {
  const hidden = MEAL_SLOTS.filter((s) => !slots.includes(s)).map((s) => SLOT_LABEL[s].toLowerCase());
  if (hidden.length === 0) return null;
  return (
    <button type="button" className={`${styles.linkButton} ${styles.hiddenSlots}`} onClick={() => onToggle(!open)}>
      {open ? "Nascondi" : "Mostra"} {new Intl.ListFormat("it").format(hidden)}
    </button>
  );
}
