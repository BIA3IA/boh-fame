import type { ReactNode } from "react";
import styles from "./EmptyArt.module.css";

export type EmptyArtKind = "pantry" | "list" | "favorites" | "history" | "search" | "store" | "dice";

/**
 * Drawings that move, for pages with nothing in them yet (the owner: "dei bei png animati di
 * cose nelle pagine vuote"). SVG instead of PNG: sharp at every size, light, and it takes the
 * theme's colours. Same line as the recipe drawings (RecipeArt): eggplant strokes, pumpkin for
 * what moves. They move without pause; with reduced motion they stay still and whole.
 * Decorative: the empty state's title says what the page is.
 */
const DRAWINGS: Record<EmptyArtKind, ReactNode> = {
  // Three jars on a shelf: the lids hop one after the other.
  pantry: (
    <>
      <path className={styles.line} d="M10 78h76" />
      <path className={styles.line} d="M18 50h16v26H18zM40 44h16v32H40zM62 54h16v22H62z" />
      <path className={`${styles.bit} ${styles.lid}`} d="M16 44h20v6H16z" />
      <path className={`${styles.bit} ${styles.lid} ${styles.d1}`} d="M38 38h20v6H38z" />
      <path className={`${styles.bit} ${styles.lid} ${styles.d2}`} d="M60 48h20v6H60z" />
    </>
  ),
  // A shopping list ticking itself off, row by row, then starting again.
  list: (
    <>
      <path className={styles.line} d="M24 12h48v72H24z" />
      <path className={styles.line} d="M32 30h8v8h-8zM32 46h8v8h-8zM32 62h8v8h-8zM48 34h16M48 50h16M48 66h12" />
      <path className={`${styles.tick} ${styles.t0}`} pathLength={1} d="M31 33l3 3 7-8" />
      <path className={`${styles.tick} ${styles.t1}`} pathLength={1} d="M31 49l3 3 7-8" />
      <path className={`${styles.tick} ${styles.t2}`} pathLength={1} d="M31 65l3 3 7-8" />
    </>
  ),
  // A heart that beats, with two sparks.
  favorites: (
    <>
      <path className={`${styles.line} ${styles.beat}`} d="M48 76S18 58 18 38a14 14 0 0 1 30-6 14 14 0 0 1 30 6c0 20-30 38-30 38z" />
      <path className={`${styles.spark} ${styles.d1}`} d="M80 18v8M76 22h8" />
      <path className={`${styles.spark} ${styles.d2}`} d="M14 66v6M11 69h6" />
    </>
  ),
  // A pot whose lid jumps on the steam.
  history: (
    <>
      <path className={styles.line} d="M20 48h56v18a12 12 0 0 1-12 12H32a12 12 0 0 1-12-12zM12 52h8M76 52h8" />
      <g className={styles.lidJump}>
        <path className={styles.bit} d="M22 42h52a2 2 0 0 0 0-4H22a2 2 0 0 0 0 4zM44 38v-4h8v4z" />
      </g>
      <path className={`${styles.steam} ${styles.d1}`} d="M36 30c-3-4 3-6 0-10" />
      <path className={`${styles.steam} ${styles.d2}`} d="M60 30c-3-4 3-6 0-10" />
    </>
  ),
  // A magnifying glass looking around over a plate.
  search: (
    <>
      <path className={styles.line} d="M14 70h68M22 70a26 10 0 0 0 52 0" />
      <g className={styles.look}>
        <circle className={styles.bitLine} cx="44" cy="40" r="13" />
        <path className={styles.bitLine} d="M53.5 49.5 64 60" />
      </g>
    </>
  ),
  // A shop with its awning, and a price tag swinging on the door.
  store: (
    <>
      <path className={styles.line} d="M18 40v40h60V40M14 28h68l-4 12H18zM40 80V58h16v22" />
      <path className={styles.line} d="M30 28v12M48 28v12M66 28v12" />
      <g className={styles.swing}>
        <path className={styles.line} d="M48 46v4" />
        <path className={styles.bit} d="M42 50h12l-2 10h-8z" />
      </g>
    </>
  ),
  // A die tumbling: "seen them all, roll again".
  dice: (
    <>
      <path className={styles.line} d="M16 78h64" />
      <g className={styles.tumble}>
        <rect className={styles.line} x="34" y="34" width="28" height="28" rx="6" />
        <circle className={styles.dot} cx="42" cy="42" r="2.6" />
        <circle className={styles.dot} cx="48" cy="48" r="2.6" />
        <circle className={styles.dot} cx="54" cy="54" r="2.6" />
      </g>
    </>
  ),
};

export function EmptyArt({ kind, size = 112 }: { kind: EmptyArtKind; size?: number }) {
  return (
    <svg className={styles.art} width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" focusable="false">
      {DRAWINGS[kind]}
    </svg>
  );
}
