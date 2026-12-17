import styles from "./Logo.module.css";

/**
 * The brand mark: a bowl whose steam is a question mark ("boh, fame.").
 * Same drawing as public/favicon.svg and the app icons. Decorative: the
 * wordmark next to it carries the name.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={[styles.mark, className].filter(Boolean).join(" ")} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="boh-mark-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b5cf0" />
          <stop offset="1" stopColor="#4b2a9e" />
        </linearGradient>
        <linearGradient id="boh-mark-bowl" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffb98f" />
          <stop offset="1" stopColor="#ff8547" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="18" fill="url(#boh-mark-bg)" />
      <path d="M25.5 16.5a6.5 6.5 0 1 1 9.2 5.9c-1.8.9-2.7 2.2-2.7 4.1v1.3" fill="none" stroke="#fff6ea" strokeWidth="4.2" strokeLinecap="round" />
      <circle cx="32" cy="33.4" r="2.6" fill="#fff6ea" />
      <path d="M12 39h40a20 17 0 0 1-40 0Z" fill="url(#boh-mark-bowl)" />
      <rect x="12" y="37" width="40" height="4" rx="2" fill="#ffd2b5" />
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
