import type { ReactNode } from "react";
import styles from "./MovingIcons.module.css";

/**
 * Icons that move: the group modes and the five ways to start on the home. Same grid, stroke and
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

/* The ways to start on the home: Lucide's own drawings (sparkles, carrot, wallet, timer,
   soup), with the part that tells the story moving. */

/** "Troviamo qualcosa": the big star breathes, the small one and the dot twinkle. */
export function MovingSparkles(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <path
        className={styles.star}
        d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
      />
      <path className={styles.twinkle} d="M20 2v4M22 4h-4" />
      <circle className={styles.twinkleLate} cx="4" cy="20" r="2" />
    </Frame>
  );
}

/** "Ho solo questo": the carrot's leaves shake, as if just pulled from the ground. */
export function MovingCarrot(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <path d="M15 16a1 1 0 0 0-7-7q-4 4-5.987 12.385a.5.5 0 0 0 .602.602Q11 20 15 16l-3-3" />
      <path className={styles.leaves} d="M15 9q4 4 7 0-3-4-7 0 4-4 0-7-4 3 0 7" />
      <path d="m8 15-2.58-2.58" />
    </Frame>
  );
}

/** "Ho un budget": a coin drops into the wallet. */
export function MovingWallet(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <circle className={styles.coin} cx="12" cy="2" r="1.5" fill="currentColor" stroke="none" />
      <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
      <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
    </Frame>
  );
}

/** "Zero sbatti": the timer's hand goes round. */
export function MovingTimer(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <path d="M10 2h4" />
      <path className={styles.hand} d="M12 14 15 11" />
      <circle cx="12" cy="14" r="8" />
    </Frame>
  );
}

/** "Ho voglia di…": the soup steams and the spoon stirs. */
export function MovingSoup(props: MovingIconProps) {
  return (
    <Frame {...props}>
      <path className={styles.steam} d="M6.252 3c.268.1.794.53.745 1.36-.06.83-.923 1.2-.993 2.02-.05.78.338 1.24.735 1.62" />
      <path className={`${styles.steam} ${styles.steam2}`} d="M11.248 3c.273.1.808.53.747 1.36-.05.83-.938 1.2-.989 2.02-.06.78.333 1.24.727 1.62" />
      <path className={`${styles.steam} ${styles.steam3}`} d="M16.252 3c.268.1.794.53.745 1.36-.06.83-.923 1.2-.993 2.02-.05.78.338 1.24.725 1.62" />
      <path className={styles.spoon} d="M19.5 12 22 6" />
      <path d="M4 12a1 1 0 0 0-.99 1.133A9 9 0 0 0 12 21a9 9 0 0 0 8.99-7.867A1 1 0 0 0 20 12z" />
      <path d="M7 21h10" />
    </Frame>
  );
}
