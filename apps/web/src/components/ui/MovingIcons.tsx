import type { ReactNode } from "react";
import styles from "./MovingIcons.module.css";

/**
 * Two icons that move, for the group modes on the home page. Same grid, stroke and
 * colour as the Lucide icons in `Icon` (24 px, 1.75 px stroke, currentColor), so they sit
 * next to them without looking like another family. They move without pause, as the owner
 * asked for the logo and the recipe drawings; with reduced motion they stay still.
 * Decorative: the text next to them carries the meaning.
 */
/** `still`: the drawing without motion, for lists where a row each would make the page busy. */
type MovingIconProps = { size?: number; className?: string; still?: boolean };

function Frame({ size = 24, className, still, children }: MovingIconProps & { children: ReactNode }) {
  return (
    <svg
      className={[styles.icon, still ? styles.still : null, className].filter(Boolean).join(" ")}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** "Decidiamo insieme": a ballot box whose lid opens and closes, then the tick is drawn. */
export function MovingVote(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <path className={styles.tick} pathLength={1} d="m9 12 2 2 4-4" />
      <path d="M5 7v12h14V7" />
      <path className={styles.lid} d="M5 7c0-1.1.9-2 2-2h10a2 2 0 0 1 2 2" />
      <path d="M22 19H2" />
    </Frame>
  );
}

/** "Ruota della fortuna": the wheel turns on its stand. */
export function MovingWheel(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <g className={styles.wheel}>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="2" />
        <path d="M12 2v4M12 18v4M3.3 7l3.5 2M17.2 15l3.5 2M3.3 17l3.5-2M17.2 9l3.5-2" />
      </g>
      <path d="m9 22 3-8 3 8M8 22h8" />
    </Frame>
  );
}
