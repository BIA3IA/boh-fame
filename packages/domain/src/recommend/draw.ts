/**
 * Controlled randomness (spec §13.5, adapted: docs/decisions.md «Sorprendimi personale e senza
 * fine»). A seeded draw among candidates that already passed every constraint: the seed makes
 * the same request repeatable, the history keeps recent proposals out while fresh ones remain,
 * and when they run out a new round starts by itself instead of a dead end.
 *
 * The engine's draw (docs/algoritmi/consigli.md, appendix A.1 `draw.ts`): Sorprendimi, the
 * home, the wheel and «Altre idee» all draw or go round through here.
 */

/** FNV-1a: a short stable hash of the seed text. */
export function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: tiny deterministic PRNG, enough for drawing among a few hundred ids. */
export function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SurpriseCandidate {
  id: string;
  /** Main category, for variety among the picks. */
  category: string | null;
}

export interface ProposalHistory {
  /** Ids already proposed in this round (oldest first). */
  exclude: readonly string[];
  /** Ids on screen now: a new round avoids them, so the next page always changes. */
  onScreen: readonly string[];
}

export interface RoundResult<T> {
  picked: T[];
  /**
   * Fewer fresh candidates than requested were left: the page shows the last fresh ones and
   * then starts a new round, which forgets the history except what is on screen now.
   */
  newRound: boolean;
  /**
   * How many candidates can come out at all: the pool the rounds go through, plus the queued
   * ones when they complete the page (`pickSurprise`).
   */
  poolSize: number;
}

/**
 * Endless proposals over any order. `order(items, n, before)` returns the first `n` of `items`
 * in the wanted order (ranked, or a seeded draw), knowing the ones already on the page
 * (`before`, for variety). Fresh candidates come first; when fewer than `count` are left, the
 * page is completed from a new round that skips the ones on screen, and if that is not enough
 * either, from the ones on screen. So a page is full whenever the pool is, and it always
 * changes by at least one card: small pools (four to six) mix instead of alternating between
 * the same two pages.
 */
export function takeEndless<T extends { id: string }>(
  pool: readonly T[],
  history: ProposalHistory,
  count: number,
  order: (items: T[], n: number, before: readonly T[]) => T[],
): RoundResult<T> {
  const poolSize = pool.length;
  const seen = new Set([...history.exclude, ...history.onScreen]);
  const fresh = pool.filter((c) => !seen.has(c.id));
  if (fresh.length >= count) return { picked: order(fresh, count, []), newRound: false, poolSize };
  // No candidate of the pool was excluded (a pool smaller than a page, first page): no restart.
  if (fresh.length === pool.length) return { picked: order(fresh, count, []), newRound: false, poolSize };
  const picked = order(fresh, fresh.length, []);
  const onScreen = new Set(history.onScreen);
  // A big pool starts the new round away from what is on screen. A small one (two pages or
  // less) can't: with six, the other three would be the only choice and the same two pages
  // would alternate forever. There the new round draws from all of them, and only an
  // identical page is refused.
  const small = pool.length <= 2 * count;
  const restart = pool.filter((c) => !picked.includes(c) && (small || !onScreen.has(c.id)));
  picked.push(...order(restart, count - picked.length, picked));
  if (picked.length < count) {
    const back = pool.filter((c) => onScreen.has(c.id) && !picked.includes(c));
    picked.push(...order(back, count - picked.length, picked));
  }
  const offScreen = pool.filter((c) => !onScreen.has(c.id) && !picked.includes(c));
  if (picked.length > 0 && picked.every((c) => onScreen.has(c.id)) && offScreen.length > 0) {
    const kept = picked.slice(0, -1);
    picked.splice(0, picked.length, ...kept, ...order(offScreen, 1, kept));
  }
  return { picked, newRound: true, poolSize };
}

/**
 * At least one proposal in three is a recipe the person never cooked, as long as there are some
 * (docs/algoritmi/consigli.md §7, decision 8; appendix A.3 step 4). `min` counts the whole page,
 * what is already on it (`before`) included: `untriedQuota(count)` for a page of `count`.
 */
export interface UntriedQuota<T> {
  isUntried: (c: T) => boolean;
  min: number;
}

/** One in three, rounded up: 1 of 3 (Sorprendimi), 3 of 9 (home), 3 of 8 and 4 of 12 (wheel). */
export const UNTRIED_SHARE = 3;

export function untriedQuota(count: number): number {
  return count > 0 ? Math.ceil(count / UNTRIED_SHARE) : 0;
}

/**
 * The first `n` of `items` by a weighted, seeded draw, then variety by category: among the
 * drawn order, one per category first, the rest after. Weighted sampling without replacement
 * by Efraimidis–Spirakis keys (−ln u / w, smallest first): equal weights are a uniform shuffle.
 * A weight of 0 or less never comes out.
 *
 * With `groupOf`, the groups of the engine (0 first: docs/algoritmi/consigli.md, appendix A.3
 * step 2) fill the page in order: a later group only takes the places the earlier ones leave
 * empty, and variety works inside each group, never pulling a later one forward. The keys are
 * still drawn once over every item, as without groups: moving an item to a later group leaves
 * the keys of the others as they were.
 *
 * With `quota`, the page holds at least `quota.min` untried recipes (`before` included) when
 * the first group has that many. The quota decides which recipes are on the page, not where:
 * a page that already meets it is the page without the quota; otherwise the last picks that
 * are not untried (the least wanted: picked after the others) give their place to the untried
 * that come first in the draw, new categories first, and the page is put back in the order of
 * the draw with variety, quota included. It only works inside the first group: a later group
 * enters only when the first is all on the page, so no untried one is left out then, and the
 * quota never brings a queued or to-check recipe forward. It draws no numbers of its own.
 */
export function drawOrder<T extends SurpriseCandidate>(
  items: readonly T[],
  n: number,
  random: () => number,
  weightOf: (c: T) => number,
  before: readonly T[] = [],
  groupOf: (c: T) => number = () => 0,
  quota?: UntriedQuota<T>,
): T[] {
  // Sort first so the draw does not depend on the order the database returned.
  const sorted = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const keyed: Array<{ c: T; key: number }> = [];
  for (const c of sorted) {
    const u = random();
    const w = weightOf(c);
    if (!(w > 0)) continue;
    keyed.push({ c, key: -Math.log(1 - u) / w });
  }
  keyed.sort((a, b) => a.key - b.key || (a.c.id < b.c.id ? -1 : 1));
  const drawn = keyed.map((k) => k.c);
  const picked = withVariety(drawn, n, before, groupOf);
  if (!quota || drawn.length === 0) return picked;

  const first = Math.min(...drawn.map(groupOf));
  const isUntried = (c: T) => groupOf(c) === first && quota.isUntried(c);
  const has = before.filter((c) => quota.isUntried(c)).length + picked.filter(isUntried).length;
  const waiting = drawn.filter((c) => isUntried(c) && !picked.includes(c));
  const need = Math.min(quota.min - has, waiting.length);
  if (need <= 0) return picked;

  // The least wanted picks that are not untried leave, from the end of the page.
  const kept = [...picked];
  let left = need;
  for (let i = kept.length - 1; i >= 0 && left > 0; i--) {
    const c = kept[i]!;
    if (groupOf(c) === first && !quota.isUntried(c)) {
      kept.splice(i, 1);
      left--;
    }
  }
  // As many untried come in, first in the draw, a new category first.
  const categories = new Set<string | null>([...before, ...kept].map((c) => c.category));
  const entering: T[] = [];
  for (const c of waiting) {
    if (entering.length >= need - left) break;
    if (c.category !== null && categories.has(c.category)) continue;
    entering.push(c);
    categories.add(c.category);
  }
  for (const c of waiting) {
    if (entering.length >= need - left) break;
    if (!entering.includes(c)) entering.push(c);
  }
  const page = new Set([...kept, ...entering]);
  return withVariety(
    drawn.filter((c) => page.has(c)),
    page.size,
    before,
    groupOf,
  );
}

/**
 * The first `n` of `drawn` (already in the order of the draw), groups in order, one per category
 * first inside each group, the rest after; the categories of `before` count too.
 */
function withVariety<T extends SurpriseCandidate>(drawn: readonly T[], n: number, before: readonly T[], groupOf: (c: T) => number): T[] {
  const ranks = [...new Set(drawn.map(groupOf))].sort((a, b) => a - b);
  const picked: T[] = [];
  // Categories already on the page (the end of the old round) count for variety too.
  const categories = new Set<string | null>(before.map((c) => c.category));
  for (const rank of ranks) {
    const group = drawn.filter((c) => groupOf(c) === rank);
    for (const c of group) {
      if (picked.length >= n) break;
      if (c.category !== null && categories.has(c.category)) continue;
      picked.push(c);
      categories.add(c.category);
    }
    for (const c of group) {
      if (picked.length >= n) break;
      if (!picked.includes(c)) picked.push(c);
    }
  }
  return picked;
}

/**
 * The same weighted, seeded draw with variety by category, without rounds: the first `n` of
 * `items`, varying from the categories of `before`, groups in order (`groupOf`) and the untried
 * quota (`quota`), see `drawOrder`. Used by the home's picks of the day (docs/decisions.md «La ricetta di oggi»).
 */
export function seededDraw<T extends SurpriseCandidate>(
  items: readonly T[],
  n: number,
  seed: string,
  weightOf: (c: T) => number,
  before: readonly T[] = [],
  groupOf?: (c: T) => number,
  quota?: UntriedQuota<T>,
): T[] {
  return drawOrder(items, n, rng(hash(seed)), weightOf, before, groupOf, quota);
}

/** «Altre idee»: the next ones in the ranked order, endless like Sorprendimi. */
export function nextRanked<T extends { id: string }>(ranked: readonly T[], history: ProposalHistory, count: number): RoundResult<T> {
  return takeEndless(ranked, history, count, (items, n) => items.slice(0, n));
}
