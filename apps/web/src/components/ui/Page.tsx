import { type ReactNode, useEffect, useRef } from "react";
import { BrandText } from "./Logo.tsx";
import styles from "./Page.module.css";

/**
 * Page title + lead. The h1 receives focus after client navigation so screen
 * reader users hear where they landed (spec §6.2). `detail`: which one of the page's things is on
 * screen, when a control below the title already shows it: only read aloud, and in the tab's title.
 * `subject`: whose page this is, when its title can be rewritten: a new title is not a new page.
 * `arrived`: what was pressed to come here is gone, so the focus is on nothing, and still comes here.
 */
export function PageHeader({
  title,
  detail,
  subject,
  arrived = false,
  lead,
  children,
  actions,
  actionsBeside = false,
}: {
  title: string;
  detail?: string;
  subject?: string;
  arrived?: boolean;
  lead?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  /** The actions right after the title's words (the pencil that rewrites them), not at the end of the row. */
  actionsBeside?: boolean;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${detail ? `${detail} · ` : ""}${title} · Boh, fame.`;
  }, [title, detail]);
  // Not when only the detail changes: a pantry renamed from its own form keeps the focus there.
  const page = subject ?? title;
  const comes = useRef(arrived);
  useEffect(() => {
    const at = document.activeElement;
    // A menu of the header opened while the page was still loading: taking the focus would close it.
    if (at?.matches('[aria-expanded="true"]') && !at.closest("main")) return;
    if (comes.current || (at && at !== document.body)) ref.current?.focus({ preventScroll: true });
  }, [page]);
  const heading = (
    <h1 ref={ref} tabIndex={-1} className={styles.title}>
      <BrandText text={title} />
      {detail ? <span className="visually-hidden">: {detail}</span> : null}
    </h1>
  );
  return (
    <header className={styles.header}>
      {actions ? (
        // A control that belongs to the title (the favourite heart) sits on its line, after it.
        <div className={`${styles.titleRow} ${actionsBeside ? styles.beside : ""}`}>
          {heading}
          <div className={styles.titleActions} data-title-actions>{actions}</div>
        </div>
      ) : (
        heading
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
