/**
 * "Oggi": a handful of catalog recipes that changes once a day and is the same for
 * everyone on that day (no personal data involved). A seeded shuffle of the ids, so
 * adding a recipe to the catalog only reshuffles, never repeats one twice.
 */

/** FNV-1a: a stable 32-bit hash of the day string, the seed of the shuffle. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, good enough to shuffle a few dozen recipes. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Picks `count` items for `day` (YYYY-MM-DD). Same day and same items → same picks, in the same order. */
export function picksOfTheDay<T extends { id: string }>(items: readonly T[], day: string, count: number): T[] {
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const next = rng(hash(day));
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j]!, sorted[i]!];
  }
  return sorted.slice(0, count);
}
