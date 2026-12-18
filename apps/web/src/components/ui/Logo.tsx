import styles from "./Logo.module.css";

export type LogoMotion = "periodic" | "loop" | "still";

/**
 * The brand mark: a speech bubble that says "pan?", the question the app answers
 * ("boh, fame."): things jump in the pan and the question mark hops. Same drawing as
 * public/favicon.svg and the app icons. `size` in CSS pixels (36 in the header). `motion`: "periodic" plays the jump every 8 s
 * (the default: header, empty states), "loop" keeps it going while something loads,
 * "still" never moves. Reduced motion always keeps it still. Decorative: the wordmark or
 * the text next to it carries the meaning.
 */
export function LogoMark({ className, motion = "periodic", size = 36 }: { className?: string; motion?: LogoMotion; size?: number }) {
  const classes = [styles.mark, motion === "still" ? null : styles[motion], className].filter(Boolean).join(" ");
  return (
    <svg className={classes} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="16" fill="#4b1a5c" />
      <path d="M14 11h36a8 8 0 0 1 8 8v18a8 8 0 0 1-8 8H30l-11 9v-9h-5a8 8 0 0 1-8-8V19a8 8 0 0 1 8-8z" fill="#fbf3ea" />
      <circle className={`${styles.bit} ${styles.bit1}`} cx="17.5" cy="26" r="1.8" fill="#ff8b3d" />
      <rect className={`${styles.bit} ${styles.bit2}`} x="20.5" y="25.1" width="4.4" height="1.9" rx=".95" fill="#4b1a5c" />
      <path className={`${styles.bit} ${styles.bit3}`} d="M27 27.2q1.6-3.4 3.6-1.4q-1.4 2-3.6 1.4z" fill="#ff8b3d" />
      <g className={styles.pan}>
        <path d="M12.5 28.2h20.6l-1.5 5.1a3.2 3.2 0 0 1-3.1 2.3H17.1a3.2 3.2 0 0 1-3.1-2.3z" fill="#4b1a5c" />
        <path d="M12.6 29.4 7.9 27.6" stroke="#4b1a5c" strokeWidth="3" strokeLinecap="round" />
      </g>
      <g className={styles.q}>
        <path d="M36.8 22.6a5 5 0 1 1 7.3 4.4c-1.6.9-2.4 2-2.4 3.7v.7" fill="none" stroke="#ff8b3d" strokeWidth="3.6" strokeLinecap="round" />
        <circle cx="41.7" cy="36.4" r="2.2" fill="#ff8b3d" />
      </g>
    </svg>
  );
}

/** Wordmark "boh, fame." in lower case (spec §6.1), with the orange comma. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={[styles.wordmark, className].filter(Boolean).join(" ")}>
      boh<span className={styles.comma}>,</span> fame<span className={styles.dot}>.</span>
    </span>
  );
}
