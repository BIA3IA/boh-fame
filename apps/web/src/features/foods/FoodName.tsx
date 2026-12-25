import type { Department, OwnFood } from "@boh/contracts";
import { CupSoda, Croissant, Drumstick, Carrot, Leaf, type LucideIcon, Milk, Snowflake, Utensils, Wheat } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { cap } from "../../lib/text.ts";
import { whereUsed } from "./copy.ts";
import styles from "./foods.module.css";

const DEPARTMENT_ICONS: Record<Department, LucideIcon> = {
  ortofrutta: Carrot,
  pane_forno: Croissant,
  carne_pesce: Drumstick,
  latticini_uova: Milk,
  dispensa: Wheat,
  spezie_condimenti: Leaf,
  bevande: CupSoda,
  surgelati: Snowflake,
  altro: Utensils,
};

/** A food at a glance: the drawing of its department, its name and where it is used. */
export function FoodName({ food }: { food: OwnFood }) {
  return (
    <span className={styles.food}>
      <span className={styles.tile}>
        <Icon as={DEPARTMENT_ICONS[food.department ?? "altro"]} size={22} />
      </span>
      <span className={styles.foodText}>
        <span className={styles.name}>{cap(food.name)}</span>
        <span className={styles.meta}>{whereUsed(food)}</span>
      </span>
    </span>
  );
}
