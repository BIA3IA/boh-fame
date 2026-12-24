import { Plus } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";
import styles from "./OpenInPlace.module.css";

/**
 * «Crea un'altra casa»: one quiet button that becomes the form, right there. The first field takes
 * the focus; «Annulla» (the `close` handed to the form) gives it back to the button.
 */
export function OpenInPlace({
  label,
  lead,
  card = false,
  onOpenChange,
  buttonRef,
  level: Title = "h2",
  children,
}: {
  label: string;
  /** One line under the title of the open form. */
  lead?: ReactNode;
  /** Closed it looks like a `LinkRow`, as big as the ones beside it: for a grid of those. */
  card?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** For a page that gives the focus to the closed button. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** The title of the open form, one step under the one above it. */
  level?: "h2" | "h3" | "h4";
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const toggled = useRef(false);
  const change = (next: boolean) => {
    toggled.current = true;
    setOpen(next);
    onOpenChange?.(next);
  };
  useEffect(() => {
    if (!toggled.current) return;
    if (open) panel.current?.querySelector<HTMLElement>("input, textarea, select")?.focus();
    else button.current?.focus();
  }, [open, button]);
  if (!open) {
    if (card) {
      return (
        <button ref={button} type="button" className={styles.card} onClick={() => change(true)}>
          <span className={styles.cardIcon} aria-hidden="true">
            <Icon as={Plus} size={22} />
          </span>
          {label}
        </button>
      );
    }
    return (
      <Button ref={button} variant="secondary" className={`${styles.opener} fill-narrow`} onClick={() => change(true)}>
        <Icon as={Plus} size={18} /> {label}
      </Button>
    );
  }
  return (
    <section ref={panel} className={styles.panel} aria-labelledby={titleId}>
      <Title id={titleId} className={styles.title}>
        {label}
      </Title>
      {lead ? <p className={styles.lead}>{lead}</p> : null}
      {children(() => change(false))}
    </section>
  );
}
