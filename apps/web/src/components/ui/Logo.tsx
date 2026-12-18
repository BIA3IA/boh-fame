import styles from "./Logo.module.css";

/**
 * The brand mark: a speech bubble that says "pot?", the question the app answers
 * ("boh, fame."). Same drawing as public/favicon.svg and the app icons. Decorative: the
 * wordmark next to it carries the name.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={[styles.mark, className].filter(Boolean).join(" ")} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="16" fill="#4b1a5c" />
      <path d="M14 11h36a8 8 0 0 1 8 8v18a8 8 0 0 1-8 8H30l-11 9v-9h-5a8 8 0 0 1-8-8V19a8 8 0 0 1 8-8z" fill="#fbf3ea" />
      <path d="M15.5 25.5h16v7a4 4 0 0 1-4 4h-8a4 4 0 0 1-4-4z" fill="#4b1a5c" />
      <path d="M13 25.5h21" stroke="#4b1a5c" strokeWidth="3" strokeLinecap="round" />
      <path d="M18.5 22.4q5-4.2 10 0" fill="none" stroke="#4b1a5c" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M36.8 22.6a5 5 0 1 1 7.3 4.4c-1.6.9-2.4 2-2.4 3.7v.7" fill="none" stroke="#ff8b3d" strokeWidth="3.6" strokeLinecap="round" />
      <circle cx="41.7" cy="36.4" r="2.2" fill="#ff8b3d" />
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
