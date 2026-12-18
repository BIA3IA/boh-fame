import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import styles from "./FilterSection.module.css";

/**
 * A group of choices behind its name, with how many are chosen: the catalogue's filters and
 * the recipe's tag picker (the owner, 18/12/2026: «come i filtri del catalogo»). A native
 * `<details>`: it starts open when something is chosen (or `defaultOpen`), then stays as the
 * user leaves it.
 */
export function FilterSection({
  legend,
  chosen,
  defaultOpen,
  groupClassName,
  children,
}: {
  legend: string;
  chosen: number;
  defaultOpen?: boolean;
  /** The layout of the choices inside (a grid of checkboxes, a row of chips…). */
  groupClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen ?? chosen > 0);
  return (
    <details className={styles.section} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className={styles.summary}>
        <span>{legend}</span>
        {chosen > 0 ? (
          <span className={styles.count}>
            {chosen}
            <span className="visually-hidden"> {chosen === 1 ? "scelto" : "scelti"}</span>
          </span>
        ) : null}
        <Icon as={ChevronDown} size={18} className={styles.chevron} />
      </summary>
      <fieldset className={`${styles.group} ${groupClassName ?? ""}`}>
        <legend className="visually-hidden">{legend}</legend>
        {children}
      </fieldset>
    </details>
  );
}
