import { ChevronDown } from "lucide-react";
import { type ReactNode, type Ref, useId } from "react";
import { Icon } from "./Icon.tsx";
import styles from "./Disclosure.module.css";

/**
 * A row that opens on what it is about (docs/design.md, «Righe richiudibili»): the title, a pill
 * when there is something new, a short summary of what is inside, and a chevron. What is inside
 * stays mounted when closed, so nothing half written is lost.
 */
export function Disclosure({
  title,
  pill,
  summary: words,
  unsaved = false,
  open,
  onToggle,
  level,
  toggleRef,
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
  children: ReactNode;
}) {
  const id = useId();
  const summary = unsaved ? "da salvare" : words;
  const Heading = `h${level}` as const;
  return (
    <div className={styles.disclosure}>
      <Heading className={styles.heading}>
        <button ref={toggleRef} type="button" className={styles.toggle} aria-expanded={open} aria-controls={id} aria-label={[title, pill, summary].filter(Boolean).join(", ")} onClick={onToggle}>
          <span className={styles.title}>{title}</span>
          {pill ? <span className={styles.pill}>{pill}</span> : null}
          <span className={styles.summary} data-with-pill={(pill && !unsaved) || undefined}>
            {summary}
          </span>
          <Icon as={ChevronDown} size={20} className={styles.chevron!} />
        </button>
      </Heading>
      <div id={id} role="group" aria-label={title} hidden={!open} className={styles.content}>
        {children}
      </div>
    </div>
  );
}
