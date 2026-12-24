import type { CSSProperties, ReactNode } from "react";
import styles from "./RecipeArt.module.css";

/**
 * Placeholder for recipes without a usable photo (spec §6.1: neutral
 * illustrations per category, never a generated "photo" of the dish).
 * A flat tile with one line drawing per category, in the brand's style, where
 * one thing moves every few seconds: the pot steams, the steak flips, the salad
 * jumps (docs/decisions.md, «Le ricette senza foto si muovono»). `seed` (the
 * recipe id) picks the moment, so a grid of cards never moves all at once.
 * Decorative: the title next to it names the recipe.
 */

type Tone = "primary" | "accent";
type Drawing = (s: typeof styles) => ReactNode;

const steam = (x: number, y: number, delay = "") => (
  <path className={`${styles.line} ${styles.steam} ${delay}`} d={`M${x} ${y}c-2-2.5 2-4 0-7`} />
);

const bowl = "M11 34h42M14 34c0 9 8 15 18 15s18-6 18-15";

const DRAWINGS: Record<string, { tone: Tone; draw: Drawing }> = {
  antipasti: {
    tone: "primary",
    draw: (s) => (
      <>
        <ellipse className={`${s.bit} ${s.hop}`} cx="18" cy="35" rx="3.6" ry="3" />
        <ellipse className={`${s.bit} ${s.hop} ${s.d1}`} cx="27" cy="35" rx="3.6" ry="3" />
        <ellipse className={`${s.bit} ${s.hop} ${s.d2}`} cx="36" cy="35" rx="3.6" ry="3" />
        <path className={s.line} d="M12 39h32a4 4 0 0 1 4 4v1a4 4 0 0 1-4 4H12a4 4 0 0 1-4-4v-1a4 4 0 0 1 4-4zM48 43.5h7" />
      </>
    ),
  },
  primi: {
    tone: "accent",
    draw: (s) => (
      <>
        <path className={s.line} d="M13 30h38M17 30v11a8 8 0 0 0 8 8h14a8 8 0 0 0 8-8V30M10 34h7M47 34h7" />
        {steam(25, 24)}
        {steam(32, 24, s.d1)}
        {steam(39, 24, s.d2)}
      </>
    ),
  },
  secondi: {
    tone: "accent",
    draw: (s) => (
      <>
        <path className={`${s.bit} ${s.flip}`} d="M19 33c0-4 4-6 9-6s10 2 10 5-3 4-7 4h-8c-3 0-4-1-4-3z" />
        <path className={s.line} d="M10 37h36l-1.5 6a5 5 0 0 1-4.9 3.9H16.4a5 5 0 0 1-4.9-3.9zM46 39.5 56 36" />
      </>
    ),
  },
  contorni: {
    tone: "primary",
    draw: (s) => (
      <>
        <path className={`${s.bit} ${s.toss}`} style={{ "--r": "-40deg" } as CSSProperties} d="M18 31c1-5 6-7 9-5-1 4-5 6-9 5z" />
        <path className={`${s.bit} ${s.toss} ${s.d1}`} style={{ "--r": "30deg" } as CSSProperties} d="M28 30c2-5 7-6 9-3-2 3-6 5-9 3z" />
        <path className={`${s.bit} ${s.toss} ${s.d2}`} style={{ "--r": "50deg" } as CSSProperties} d="M37 31c2-4 6-5 8-2-2 3-5 4-8 2z" />
        <path className={s.line} d={bowl} />
      </>
    ),
  },
  piatti_unici: {
    tone: "accent",
    draw: (s) => (
      <>
        <path className={s.line} d={`${bowl}M38 34l9-15`} />
        {steam(24, 27)}
        {steam(31, 27, s.d2)}
      </>
    ),
  },
  dolci: {
    tone: "primary",
    draw: (s) => (
      <>
        <path className={s.line} d="M12 50h40M17 50V39a3 3 0 0 1 3-3h24a3 3 0 0 1 3 3v11M17 43c3 2 5 2 7.5 0s5-2 7.5 0 5 2 7.5 0 5-2 7.5 0M32 36v-7" />
        <path className={`${s.bit} ${s.flame}`} d="M32 26c-2.2 0-3.4-1.6-3.4-3.4 0-2.4 3.4-5.6 3.4-5.6s3.4 3.2 3.4 5.6c0 1.8-1.2 3.4-3.4 3.4z" />
      </>
    ),
  },
  colazioni_merende: {
    tone: "accent",
    draw: (s) => (
      <>
        <path className={s.line} d="M18 30h24v9a10 10 0 0 1-10 10h-4a10 10 0 0 1-10-10zM42 33h2.5a4.5 4.5 0 0 1 0 9H41M13 53h34" />
        {steam(27, 24)}
        {steam(34, 24, s.d1)}
      </>
    ),
  },
  aperitivi_snack: {
    tone: "primary",
    draw: (s) => (
      <>
        <path className={s.line} d="M22 12h20l-1.5 13a8.5 8.5 0 0 1-17 0zM32 33.5V49M25 50h14M23.2 18h17.6" />
        <circle className={`${s.bit} ${s.rise}`} cx="29" cy="28" r="1.4" />
        <circle className={`${s.bit} ${s.rise} ${s.d1}`} cx="34.5" cy="27" r="1.2" />
        <circle className={`${s.bit} ${s.rise} ${s.d3}`} cx="31.5" cy="29" r="1" />
      </>
    ),
  },
};

const CUTLERY: { tone: Tone; draw: Drawing } = {
  tone: "primary",
  draw: (s) => (
    <>
      <path className={`${s.line} ${s.wiggle}`} d="M23 14v10M28 14v10M33 14v10M23 24a5 5 0 0 0 10 0M28 29v21" />
      <path className={`${s.line} ${s.wiggle} ${s.d2}`} d="M42 14c-4 4-5 12-5 18h5v18" />
    </>
  ),
};

const ART_PX = { small: 40, normal: 72, large: 112 } as const;
const PERIOD_MS = 2000;

/** FNV-1a: a stable moment in the 2 s cycle for each recipe. */
function phaseOf(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return (h >>> 0) % PERIOD_MS;
}

export function RecipeArt({
  categories,
  className,
  size = "normal",
  seed,
  still = false,
}: {
  categories: readonly string[];
  className?: string;
  size?: keyof typeof ART_PX;
  seed?: string;
  /** Not moving: a week of tiles would move all over the screen. */
  still?: boolean;
}) {
  const art = DRAWINGS[categories[0] ?? ""] ?? CUTLERY;
  const px = ART_PX[size];
  const style = { "--phase": `-${seed ? phaseOf(seed) : 0}ms` } as CSSProperties;
  return (
    <span className={[styles.art, className].filter(Boolean).join(" ")} data-tone={art.tone} data-still={still || undefined} style={style} aria-hidden="true">
      <svg className={styles.drawing} width={px} height={px} viewBox="0 0 64 64" focusable="false" aria-hidden="true">
        {art.draw(styles)}
      </svg>
    </span>
  );
}
