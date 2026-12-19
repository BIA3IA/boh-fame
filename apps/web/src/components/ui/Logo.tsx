import type { ReactNode } from "react";
import styles from "./Logo.module.css";

export type LogoMotion = "loop" | "still";

/**
 * The brand mark: a speech bubble that says "pan?", the question the app answers ("boh,
 * fame."): things jump in the pan and the question mark hops. No tile behind it: the bubble
 * follows the theme (cream on dark, plum on light, tokens --logo-bubble and --logo-ink).
 * Same drawing as public/brand/logo-*.svg; favicon.svg and the app icons add the plum tile.
 * `size` in CSS pixels (44 in the header). `motion`: "loop" (the default) jumps without end, a
 * jump every 1.8 s, as the owner asked; "still" never moves (the footer). Reduced motion always keeps it still. Decorative: the wordmark or
 * the text next to it carries the meaning.
 */
export function LogoMark({ className, motion = "loop", size = 44 }: { className?: string; motion?: LogoMotion; size?: number }) {
  const classes = [styles.mark, motion === "still" ? null : styles[motion], className].filter(Boolean).join(" ");
  return (
    <svg className={classes} width={size} height={size} viewBox="3 3.5 58 58" aria-hidden="true" focusable="false">
      <path d="M14 11h36a8 8 0 0 1 8 8v18a8 8 0 0 1-8 8H30l-11 9v-9h-5a8 8 0 0 1-8-8V19a8 8 0 0 1 8-8z" className={styles.bubble} />
      <circle className={`${styles.bit} ${styles.bit1}`} cx="19.3" cy="26.6" r="1.53" fill="#ff8b3d" />
      <rect className={`${styles.bit} ${styles.bit2} ${styles.inkFill}`} x="21.85" y="25.84" width="3.74" height="1.62" rx=".81" />
      <path className={`${styles.bit} ${styles.bit3}`} d="M27.37 27.62q1.36-2.89 3.06-1.19q-1.19 1.7-3.06 1.19z" fill="#ff8b3d" />
      <g className={styles.pan}>
        <path d="M15.05 28.47h17.51l-1.28 4.34a2.72 2.72 0 0 1-2.64 1.96H18.96a2.72 2.72 0 0 1-2.64-1.96z" className={styles.inkFill} />
        <path d="M15.13 29.49 11.14 27.96" className={styles.inkStroke} strokeWidth="2.55" strokeLinecap="round" />
      </g>
      <g className={styles.q}>
        <path d="M36.8 22.6a5 5 0 1 1 7.3 4.4c-1.6.9-2.4 2-2.4 3.7v.7" fill="none" stroke="#ff8b3d" strokeWidth="3.6" strokeLinecap="round" />
        <circle cx="41.7" cy="36.4" r="2.2" fill="#ff8b3d" />
      </g>
    </svg>
  );
}

/** Wordmark "boh, fame." in lower case (spec §6.1): "boh" in aubergine, the orange comma. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={[styles.wordmark, className].filter(Boolean).join(" ")}>
      <span className={styles.boh}>boh</span>
      <span className={styles.comma}>,</span> fame<span className={styles.dot}>.</span>
    </span>
  );
}

/**
 * A label that starts with "Boh," ("Boh, scegli tu") in the wordmark's colours, as the owner
 * asked: "Boh" in aubergine, the comma orange, the rest as it is. Any other text passes through.
 * Plain inline spans, so the accessible name stays the same text.
 */
export function BrandText({ text }: { text: string }): ReactNode {
  const m = /^(boh)(,)([\s\S]*)$/i.exec(text);
  if (!m) return text;
  return (
    <>
      <span className={styles.boh}>{m[1]}</span>
      <span className={styles.comma}>{m[2]}</span>
      {m[3]}
    </>
  );
}

/** The owner's own phrases (18/12/2026), used sparingly: only where the choice changes hands. */
const PHRASES = /^(kind of|i mean|non lo so)([,.!?…]*)([\s\S]*)$/i;

/**
 * «Kind of», «I mean», «non lo so» coloured like the «Boh,» of the brand: the words in
 * aubergine, the punctuation in pumpkin. Inside a pressed chip they take the chip's colour.
 * One inline span, so a flex button with a gap («Non lo so, sorprendimi») keeps it one piece;
 * the accessible name is the same text. Where they go: docs/design.md, «Le frasi».
 */
export function Phrase({ text }: { text: string }): ReactNode {
  const m = PHRASES.exec(text);
  if (!m) return text;
  return (
    <span>
      {/* «Kind of» and «I mean» are English: screen readers say them so. */}
      <span className={styles.phrase} lang={/^non lo so$/i.test(m[1]!) ? undefined : "en"}>
        {m[1]}
      </span>
      {m[2] ? <span className={styles.phrasePunct}>{m[2]}</span> : null}
      {m[3]}
    </span>
  );
}
