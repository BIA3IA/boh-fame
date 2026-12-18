/**
 * Controlled randomness (spec §13.5): a seeded draw among candidates that
 * already passed every constraint. The seed makes the same request repeatable;
 * the history keeps recent proposals out while alternatives remain.
 */

/** FNV-1a: a short stable hash of the seed text. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: tiny deterministic PRNG, enough for shuffling a few hundred ids. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A repeatable random source in [0, 1) from any seed text. */
export const seededRandom = (seed: string): (() => number) => rng(hash(seed));

export interface SurpriseCandidate {
  id: string;
  /** Main category, for variety among the picks. */
  category: string | null;
}

export interface SurpriseResult<T> {
  picked: T[];
  /** Fewer fresh candidates than requested: the pool is used up (spec §13.5). */
  exhausted: boolean;
}

/**
 * Draw `count` candidates not in `exclude`. Variety by category comes after
 * the constraints: it only reorders compatible candidates, it never brings in
 * one that failed a filter or the budget.
 */
export function pickSurprise<T extends SurpriseCandidate>(candidates: readonly T[], seed: string, exclude: readonly string[], count: number): SurpriseResult<T> {
  const excluded = new Set(exclude);
  // Sort first so the draw does not depend on the order the database returned.
  const pool = [...candidates].filter((c) => !excluded.has(c.id)).sort((a, b) => a.id.localeCompare(b.id));
  const random = rng(hash(`${seed}:${[...excluded].sort().join(",")}`));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const picked: T[] = [];
  const seen = new Set<string | null>();
  for (const c of pool) {
    if (picked.length >= count) break;
    if (c.category !== null && seen.has(c.category)) continue;
    picked.push(c);
    seen.add(c.category);
  }
  for (const c of pool) {
    if (picked.length >= count) break;
    if (!picked.includes(c)) picked.push(c);
  }
  return { picked, exhausted: pool.length <= count };
}
