import { Fragment, type ReactNode } from "react";
import styles from "./Pieces.module.css";

/**
 * Short facts on one muted line, with a dot between two on the same line and none where the line
 * wraps, neither before nor after (docs/design.md, «Uno stato non sembra un pulsante»). A piece
 * stays whole when it fits.
 */
export function Pieces({ id, className, parts }: { id?: string; className?: string; parts: readonly ReactNode[] }) {
  return (
    <span id={id} className={[styles.pieces, className ?? ""].filter(Boolean).join(" ")}>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {/* Not seen, but it keeps the words apart when the line is read or copied. */}
          {i > 0 ? " " : null}
          <span className={styles.piece}>{part}</span>
        </Fragment>
      ))}
    </span>
  );
}
