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
      <circle className={`${styles.bit} ${styles.bit1}`} cx="19.3" cy="26.6" r="1.53" fill="#ff8b3d" />
      <rect className={`${styles.bit} ${styles.bit2}`} x="21.85" y="25.84" width="3.74" height="1.62" rx=".81" fill="#4b1a5c" />
      <path className={`${styles.bit} ${styles.bit3}`} d="M27.37 27.62q1.36-2.89 3.06-1.19q-1.19 1.7-3.06 1.19z" fill="#ff8b3d" />
      <g className={styles.pan}>
        <path d="M15.05 28.47h17.51l-1.28 4.34a2.72 2.72 0 0 1-2.64 1.96H18.96a2.72 2.72 0 0 1-2.64-1.96z" fill="#4b1a5c" />
        <path d="M15.13 29.49 11.14 27.96" stroke="#4b1a5c" strokeWidth="2.55" strokeLinecap="round" />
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
