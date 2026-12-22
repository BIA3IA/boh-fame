import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./Disclosure.module.css";
import { Icon } from "./Icon.tsx";

/**
 * The one way to fold something away (docs/design.md, «Una tendina sola»): a native `<details>`
 * whose whole row is the button, with the same chevron at its end and the same space above and
 * below. `box` stands on its own like a panel; `plain` lies on the page or inside a panel,
 * between two thin lines.
 */
export function Disclosure({
  title,
  hint,
  look = "plain",
  open,
  onOpenChange,
  className,
  children,
}: {
  title: ReactNode;
  /** A quieter line under the title, such as what is chosen inside. */
  hint?: ReactNode;
  look?: "box" | "plain";
  /** With `onOpenChange`, the parent decides; without, it opens and closes on its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <details
      className={[styles.disclosure, styles[look], className ?? ""].filter(Boolean).join(" ")}
      open={open}
      // React hears the toggle of a disclosure nested in this one too: only its own counts.
      onToggle={onOpenChange ? (e) => (e.target === e.currentTarget ? onOpenChange(e.currentTarget.open) : undefined) : undefined}
    >
      <summary className={styles.summary}>
        <span className={styles.text}>
          <span className={styles.title}>{title}</span>
          {hint ? <span className={styles.hint}>{hint}</span> : null}
        </span>
        <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
      </summary>
      <div className={styles.body}>{children}</div>
    </details>
  );
}
