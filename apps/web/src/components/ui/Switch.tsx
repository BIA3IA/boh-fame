import type { ReactNode } from "react";
import styles from "./Switch.module.css";

/**
 * On or off, on a row of its own (docs/design.md, «Interruttori»): what it is about on the left,
 * the state in a word and the track on the right, so colour never says it alone. The whole row
 * is the target. `label` is what a screen reader hears («Giulia a tavola»): the state comes from
 * the role. `pending` ignores presses without `disabled`, which would drop the focus.
 */
export function Switch({
  label,
  lead,
  children,
  word,
  checked,
  pending = false,
  describedBy,
  onChange,
}: {
  label: string;
  /** What sits before the name: a person's initial. */
  lead?: ReactNode;
  children: ReactNode;
  /** The state in words: «A tavola», «Non c'è», «Sì», «No». */
  word: string;
  checked: boolean;
  pending?: boolean;
  /** The id of the sentence that says what it changes. */
  describedBy?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className={styles.row}>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        aria-describedby={describedBy}
        aria-disabled={pending || undefined}
        checked={checked}
        onChange={() => {
          if (!pending) onChange(!checked);
        }}
      />
      {lead}
      <span className={styles.name}>{children}</span>
      <span className={styles.word} aria-hidden="true">
        {word}
      </span>
      <span className={styles.track} aria-hidden="true" />
    </label>
  );
}
