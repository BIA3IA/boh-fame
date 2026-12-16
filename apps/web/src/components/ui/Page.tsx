import { type ReactNode, useEffect, useRef } from "react";
import styles from "./Page.module.css";

/**
 * Page title + lead. The h1 receives focus after client navigation so screen
 * reader users hear where they landed (spec §6.2).
 */
export function PageHeader({ title, lead, children }: { title: string; lead?: ReactNode; children?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} · Boh, fame.`;
    if (document.activeElement && document.activeElement !== document.body) ref.current?.focus({ preventScroll: true });
  }, [title]);
  return (
    <header className={styles.header}>
      <h1 ref={ref} tabIndex={-1} className={styles.title}>
        {title}
      </h1>
      {lead ? <p className={styles.lead}>{lead}</p> : null}
      {children}
    </header>
  );
}

export function Card({ children, as: Tag = "div" }: { children: ReactNode; as?: "div" | "li" | "section" | "article" }) {
  return <Tag className={styles.card}>{children}</Tag>;
}

export function Badge({ children, tone }: { children: ReactNode; tone?: "demo" | "muted" | "success" | "warning" }) {
  return (
    <span className={`${styles.badge} ${styles[tone ?? "muted"]}`}>
      {children}
    </span>
  );
}
