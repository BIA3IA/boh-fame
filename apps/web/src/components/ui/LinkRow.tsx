import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Icon } from "./Icon.tsx";
import styles from "./LinkRow.module.css";

/**
 * A thing you open (a house, a pantry) as a row: the whole row is the link, and the chevron says
 * it leads inside. `children` sit above the row's own link, so they keep their own taps.
 */
export function LinkRow({ to, icon, title, meta, children }: { to: string; icon: LucideIcon; title: ReactNode; meta?: ReactNode; children?: ReactNode }) {
  return (
    <li className={styles.row}>
      <span className={styles.icon} aria-hidden="true">
        <Icon as={icon} size={22} />
      </span>
      <span className={styles.text}>
        <Link to={to} className={styles.link}>
          {title}
        </Link>
        {meta ? <span className={styles.meta}>{meta}</span> : null}
        {children}
      </span>
      <Icon as={ChevronRight} className={styles.chevron} />
    </li>
  );
}
