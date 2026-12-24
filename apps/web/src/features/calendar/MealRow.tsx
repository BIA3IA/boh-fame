import { ChevronDown } from "lucide-react";
import { type ReactNode, type Ref, useId } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import styles from "./MealRow.module.css";

/**
 * A row of a meal that opens on what it is about (docs/design.md, «Le righe di un pasto»): the
 * title, a pill when there is something new, a short summary of what is inside, and the chevron of
 * everything that opens. A heading with a button and not a `<details>`: its name says the pill and
 * the summary too, and the focus can be sent to it. What is inside stays mounted when closed, so
 * nothing half written is lost.
 */
export function MealRow({
  title,
  pill,
  summary: words,
  unsaved = false,
  open,
  onToggle,
  level,
  toggleRef,
  line = false,
  children,
}: {
  title: string;
  pill?: string | null;
  summary?: string | null;
  /** Something inside is half done: the summary gives way to «da salvare», shown on any width. */
  unsaved?: boolean;
  open: boolean;
  onToggle: () => void;
  /** The heading it is, under the title of its card. */
  level: 4 | 5;
  toggleRef?: Ref<HTMLButtonElement>;
  /** In the week's panel: a label and what it says, in line with the labels of the other rows. */
  line?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const summary = unsaved ? "da salvare" : words;
  const Heading = `h${level}` as const;
  return (
    <div className={styles.row} data-line={line || undefined}>
      <Heading className={styles.heading}>
        <button ref={toggleRef} type="button" className={styles.toggle} aria-expanded={open} aria-controls={id} aria-label={[title, pill, summary].filter(Boolean).join(", ")} onClick={onToggle}>
          <span className={styles.title}>{title}</span>
          {pill ? <span className={styles.pill}>{pill}</span> : null}
          <span className={styles.summary} data-with-pill={(pill && !unsaved) || undefined}>
            {summary}
          </span>
          <Icon as={ChevronDown} size={20} className={`disclosure-chevron ${styles.chevron}`} />
        </button>
      </Heading>
      <div id={id} role="group" aria-label={title} hidden={!open} className={styles.content}>
        {children}
      </div>
    </div>
  );
}
