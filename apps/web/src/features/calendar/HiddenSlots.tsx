import type { MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { SLOT_LABEL } from "./data.ts";
import styles from "./calendar.module.css";

/**
 * «Mostra colazione, merenda e dolce»: the places left out because empty, by name. It stays, to
 * put them away again, so the focus has where to be. A secondary button with the chevron of what
 * opens, in muted words: never louder than the «Aggiungi» of the day. `slots`: those shown anyway.
 */
export function HiddenSlotsToggle({ slots, open, onToggle }: { slots: readonly MealSlot[]; open: boolean; onToggle: (open: boolean) => void }) {
  const hidden = MEAL_SLOTS.filter((s) => !slots.includes(s)).map((s) => SLOT_LABEL[s].toLowerCase());
  if (hidden.length === 0) return null;
  return (
    <Button variant="secondary" className={`${styles.hiddenSlots} fill-narrow`} onClick={() => onToggle(!open)}>
      {open ? "Nascondi" : "Mostra"} {new Intl.ListFormat("it").format(hidden)}
      <Icon as={open ? ChevronUp : ChevronDown} size={18} />
    </Button>
  );
}
