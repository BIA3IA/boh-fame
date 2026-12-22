import { type ReactNode, useEffect, useState } from "react";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import styles from "./FilterSection.module.css";

/**
 * A group of choices behind its name, with how many are chosen: the catalogue's filters and
 * the recipe's tag picker (the owner, 18/12/2026: «come i filtri del catalogo»). A
 * `Disclosure`: it starts open when something is chosen (or `defaultOpen`), then stays as the
 * user leaves it.
 */
export function FilterSection({
  legend,
  chosen,
  defaultOpen,
  groupClassName,
  note,
  attention = 0,
  describedBy,
  name,
  children,
}: {
  legend: string;
  chosen: number;
  defaultOpen?: boolean;
  /** The layout of the choices inside (a grid of checkboxes, a row of chips…). */
  groupClassName?: string;
  /** A word next to the name, such as «obbligatoria». */
  note?: string;
  /** Opens the section again each time it grows (e.g. saving without a required choice). */
  attention?: number;
  /** Id of a message about the whole group (an error), read with it. */
  describedBy?: string;
  /** Marks the group, for a page that needs to reach it (e.g. to focus its first choice). */
  name?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen ?? chosen > 0);
  useEffect(() => {
    if (attention > 0) setOpen(true);
  }, [attention]);
  return (
    <Disclosure
      open={open}
      onOpenChange={setOpen}
      title={
        <span className={styles.head}>
          <span>{legend}</span>
          {note ? <span className={styles.note}>{note}</span> : null}
          {chosen > 0 ? (
            <span className={styles.count}>
              {chosen}
              <span className="visually-hidden"> {chosen === 1 ? "scelto" : "scelti"}</span>
            </span>
          ) : null}
        </span>
      }
    >
      <fieldset className={`${styles.group} ${groupClassName ?? ""}`} aria-describedby={describedBy} data-section={name}>
        <legend className="visually-hidden">
          {legend}
          {note ? `, ${note}` : ""}
        </legend>
        {children}
      </fieldset>
    </Disclosure>
  );
}
