import { type ReactNode, useEffect, useRef } from "react";
import { BrandText } from "./Logo.tsx";
import styles from "./Page.module.css";

/**
 * Page title + lead. The h1 receives focus after client navigation so screen
 * reader users hear where they landed (spec §6.2).
 */
export function PageHeader({ title, lead, children, actions }: { title: string; lead?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · Boh, fame.`;
    if (document.activeElement && document.activeElement !== document.body) ref.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <header className={styles.header}>
      {actions ? (
        // A control that belongs to the title (the favourite heart) sits on its line, after it.
        <div className={styles.titleRow}>
          <h1 ref={ref} tabIndex={-1} className={styles.title}>
            <BrandText text={title} />
          </h1>
          <div className={styles.titleActions}>{actions}</div>
        </div>
      ) : (
        <h1 ref={ref} tabIndex={-1} className={styles.title}>
          <BrandText text={title} />
        </h1>
      )}
      {lead ? <p className={styles.lead}>{lead}</p> : null}
      {children}
    </header>
  );
}

/**
 * The reading column (docs/design.md, «Impaginazione»): pages that are mostly text, a
 * single list or a sign-in panel sit in a centred column about 70 characters wide, title
 * included, instead of a narrow block stuck to the left of the wide container.
 */
export function Reading({ children }: { children: ReactNode }) {
  return <div className={styles.reading}>{children}</div>;
}

export function Card({ children, as: Tag = "div" }: { children: ReactNode; as?: "div" | "li" | "section" | "article" }) {
  return <Tag className={styles.card}>{children}</Tag>;
}

export function Badge({ children, tone }: { children: ReactNode; tone?: "demo" | "muted" | "success" | "warning" | "danger" }) {
  return (
    <span className={`${styles.badge} ${styles[tone ?? "muted"]}`}>
      {children}
    </span>
  );
}
