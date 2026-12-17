import styles from "./Logo.module.css";

/**
 * The brand mark: a bowl whose steam is a question mark ("boh, fame.").
 * Same drawing as public/favicon.svg and the app icons. Decorative: the
 * wordmark next to it carries the name.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={[styles.mark, className].filter(Boolean).join(" ")} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="16" fill="#4b1a5c" />
      <path d="M25.5 16.5a6.5 6.5 0 1 1 9.2 5.9c-1.8.9-2.7 2.2-2.7 4.1v1.3" fill="none" stroke="#fbf3ea" strokeWidth="4.2" strokeLinecap="round" />
      <circle cx="32" cy="33.4" r="2.6" fill="#fbf3ea" />
      <path d="M12 39h40a20 17 0 0 1-40 0Z" fill="#ff8b3d" />
      <rect x="12" y="37" width="40" height="4" rx="2" fill="#ffb27d" />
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
