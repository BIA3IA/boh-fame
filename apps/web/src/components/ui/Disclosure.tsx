import { ChevronDown, type LucideIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import styles from "./Disclosure.module.css";
import { Icon } from "./Icon.tsx";

/**
 * The one way to fold something away (docs/design.md, «Una tendina sola»): a native `<details>`
 * whose whole row is the button, with the same chevron at its end and the same space above and
 * below. `box` stands on its own like a panel; `plain` lies on the page or inside a panel,
 * between two thin lines.
 *
 * With `heading` it is a block with a heading instead: its title is a heading, and the row a button with
 * `aria-expanded` inside it, so a long page can be read and jumped through by its titles. Closed,
 * its content stays mounted and hidden; `printOpen` prints it anyway.
 */
export function Disclosure({
  title,
  hint,
  aside,
  icon,
  look = "plain",
  heading,
  printOpen = false,
  open,
  onOpenChange,
  className,
  children,
}: {
  title: ReactNode;
  /** A quieter line under the title, such as what is chosen inside. */
  hint?: ReactNode;
  /** Short facts at the end of the row, before the chevron (only with `heading`). */
  aside?: ReactNode;
  /** Before the title, where rows next to it have one too (only with `heading`). */
  icon?: LucideIcon;
  look?: "box" | "plain";
  heading?: "h2" | "h3";
  /** Closed, it still prints open (only with `heading`). */
  printOpen?: boolean;
  /** With `onOpenChange`, the parent decides; without, it opens and closes on its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const cls = [styles.disclosure, styles[look], className ?? ""].filter(Boolean).join(" ");
  const text = (
    <span className={styles.text}>
      <span className={styles.title}>{title}</span>
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </span>
  );
  if (heading) {
    return (
      <HeadingDisclosure cls={cls} heading={heading} title={title} hint={hint} aside={aside} icon={icon} printOpen={printOpen} open={open} onOpenChange={onOpenChange}>
        {children}
      </HeadingDisclosure>
    );
  }
  return (
    <details
      className={cls}
      open={open}
      // React hears the toggle of a disclosure nested in this one too: only its own counts.
      onToggle={onOpenChange ? (e) => (e.target === e.currentTarget ? onOpenChange(e.currentTarget.open) : undefined) : undefined}
    >
      <summary className={styles.summary}>
        {text}
        <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
      </summary>
      <div className={styles.body}>{children}</div>
    </details>
  );
}

function HeadingDisclosure({
  cls,
  heading: Heading,
  title,
  hint,
  aside,
  icon,
  printOpen,
  open,
  onOpenChange,
  children,
}: {
  cls: string;
  heading: "h2" | "h3";
  title: ReactNode;
  hint: ReactNode;
  aside: ReactNode;
  icon: LucideIcon | undefined;
  printOpen: boolean;
  open: boolean | undefined;
  onOpenChange: ((open: boolean) => void) | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  return (
    // Named by its title alone: the rest of the row changes as it is used.
    // Not a landmark: a list has a dozen of them, and the heading already names it.
    <div className={cls} data-print-open={printOpen || undefined}>
      <Heading className={styles.heading}>
        <button
          type="button"
          className={styles.summary}
          aria-expanded={isOpen}
          aria-controls={`${id}-body`}
          onClick={() => {
            if (open === undefined) setOwn(!isOpen);
            onOpenChange?.(!isOpen);
          }}
        >
          {icon ? <Icon as={icon} /> : null}
          <span className={styles.text}>
            <span id={`${id}-title`} className={styles.title}>
              {title}
            </span>
            {hint ? <span className={styles.hint}>{hint}</span> : null}
          </span>
          {aside ? <span className={styles.aside}>{aside}</span> : null}
          <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </button>
      </Heading>
      <div id={`${id}-body`} className={styles.body} hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
}
