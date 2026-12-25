import type { Allergen, Dimension, DuplicateReason, MergeRefusal } from "@boh/contracts";
import { D } from "../decimal.ts";
import { convertBase, type EngineConversion } from "../cost/engine.ts";
import { FUZZY_THRESHOLD, compactKey, comparableName, matchKey, nameSimilarity, type ComparableName } from "./matcher.ts";

/**
 * Duplicates of the catalogue (docs/algoritmi/alimenti.md §3.6): which pairs look like one food,
 * and when two foods may be merged. Pure: rows come in as plain data, only names who asks may see: for
 * the operator the public ones and the proposals of her queue, never someone's private synonyms; for a
 * person their own private foods.
 */

export interface DuplicateFood {
  id: string;
  name: string;
  plural: string | null;
  /** Synonyms who asks may see. */
  aliases: readonly string[];
  /** From the seed's file, reviewed by hand: two of them are never a suspicious pair. */
  fromSeed: boolean;
  /** It can stay after a merge: in the catalogue only a public, approved one; among one's own foods, any. */
  canStay: boolean;
  parentId: string | null;
  /** «Non sono doppioni»: the ids of the foods the operator told apart from this one. */
  distinctFrom: readonly string[];
}

export interface DuplicatePairFound {
  /** The one that would go. */
  sourceId: string;
  /** The one that would stay. */
  targetId: string;
  reason: DuplicateReason;
  /** The names that look alike: the source's, then the target's. */
  names: [string, string];
  score: number;
}

export const toldApart = (a: Pick<DuplicateFood, "id" | "distinctFrom">, b: Pick<DuplicateFood, "id" | "distinctFrom">) =>
  a.distinctFrom.includes(b.id) || b.distinctFrom.includes(a.id);

/**
 * Which of the two stays: the public one over a proposal, then the seed's (the file would write the
 * other back at every start), else the first given (the caller lists the oldest first).
 */
function direction(a: DuplicateFood, b: DuplicateFood): { source: DuplicateFood; target: DuplicateFood } {
  if (a.canStay !== b.canStay) return a.canStay ? { source: b, target: a } : { source: a, target: b };
  if (a.fromSeed !== b.fromSeed) return a.fromSeed ? { source: b, target: a } : { source: a, target: b };
  return { source: b, target: a };
}

interface Written extends ComparableName {
  /** Position in the list of the foods. */
  food: number;
  text: string;
  key: string;
  compact: string;
}

const writtenNames = (f: DuplicateFood, food: number): Written[] => {
  const out = new Map<string, Written>();
  for (const text of [f.name, ...(f.plural ? [f.plural] : []), ...f.aliases]) {
    const key = matchKey(text);
    if (!key || out.has(key)) continue;
    out.set(key, { food, text, key, compact: compactKey(key), ...comparableName(text) });
  }
  return [...out.values()];
};

function compare(a: readonly Written[], b: readonly Written[]): { reason: DuplicateReason; names: [string, string]; score: number } | null {
  let best: { reason: DuplicateReason; names: [string, string]; score: number } | null = null;
  for (const x of a) {
    for (const y of b) {
      if (x.key === y.key || x.compact === y.compact) return { reason: "same_name", names: [x.text, y.text], score: 1 };
      if (Math.min(x.plain.length, y.plain.length) < MIN_LETTERS) continue;
      const score = nameSimilarity(x, y);
      if (score >= FUZZY_THRESHOLD && score > (best?.score ?? 0)) best = { reason: "close_name", names: [x.text, y.text], score };
    }
  }
  return best;
}
/** Shorter names are compared only for being the same. */
const MIN_LETTERS = 4;

// ---------------------------------------------------------------------------
// Which names are worth comparing. With a thousand foods, every name against every other is
// millions of slow comparisons: here two indexes give a superset of the close pairs, and only those
// meet the real measure. A pair left out is one the measure would refuse (a test compares the two).

/** Letters by how many typos they cost: 26 letters, then everything else together. */
const COUNTERS = 27;
function letterCounts(text: string): Uint8Array {
  const out = new Uint8Array(COUNTERS);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) - 97;
    out[c >= 0 && c < 26 ? c : 26]!++;
  }
  return out;
}
function letterMask(text: string): number {
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) - 97;
    if (c >= 0 && c < 26) bits |= 1 << c;
  }
  return bits;
}
function bitCount(v: number): number {
  let n = v - ((v >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** `a` and `b` are at most `typos` apart (a swap is one): the matcher's distance, stopping as soon as it can't be. */
function within(a: string, b: string, typos: number): boolean {
  if (Math.abs(a.length - b.length) > typos) return false;
  let before = new Uint16Array(b.length + 1);
  let above = new Uint16Array(b.length + 1);
  let row = new Uint16Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) above[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const from = Math.max(1, i - typos);
    const to = Math.min(b.length, i + typos);
    row.fill(typos + 1);
    if (i <= typos) row[0] = i;
    let least = row[0]!;
    for (let j = from; j <= to; j++) {
      const same = a.charCodeAt(i - 1) === b.charCodeAt(j - 1);
      let v = Math.min(above[j]! + 1, row[j - 1]! + 1, above[j - 1]! + (same ? 0 : 1));
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) v = Math.min(v, before[j - 2]! + 1);
      row[j] = v;
      if (v < least) least = v;
    }
    // A swap reads two rows above: only two rows over the limit end it.
    if (least > typos && above.every((v) => v > typos)) return false;
    [before, above, row] = [above, row, before];
  }
  return above[b.length]! <= typos;
}

/** Every pair of different texts at most `typosOf(longest)` apart, once, with the shorter first. */
function closeTexts(texts: readonly string[], typosOf: (longest: number) => number, meet: (i: number, j: number) => void, skip: (i: number, j: number) => boolean = () => false): void {
  const order = texts.map((_, i) => i).sort((x, y) => texts[x]!.length - texts[y]!.length);
  const lengths = Int32Array.from(order, (i) => texts[i]!.length);
  const masks = Int32Array.from(order, (i) => letterMask(texts[i]!));
  const counts = order.map((i) => letterCounts(texts[i]!));
  for (let y = 1; y < order.length; y++) {
    const longest = lengths[y]!;
    const typos = typosOf(longest);
    if (typos < 0) continue;
    const mask = masks[y]!;
    for (let x = y - 1; x >= 0 && longest - lengths[x]! <= typos; x--) {
      // A letter only one of the two has is at least a typo, and so is each one more of the same.
      if (bitCount(mask & ~masks[x]!) > typos || bitCount(masks[x]! & ~mask) > typos) continue;
      const [cx, cy] = [counts[x]!, counts[y]!];
      let more = 0;
      let fewer = 0;
      for (let k = 0; k < COUNTERS; k++) {
        const by = cy[k]! - cx[k]!;
        if (by > 0) more += by;
        else fewer -= by;
      }
      if (more > typos || fewer > typos) continue;
      const [i, j] = [order[x]!, order[y]!];
      if (!skip(i, j) && within(texts[i]!, texts[j]!, typos)) meet(i, j);
    }
  }
}

/** The pairs of foods worth comparing: a name in common, close whole names, or words that meet. */
function candidatePairs(names: readonly Written[], foods: readonly DuplicateFood[]): Set<number> {
  const out = new Set<number>();
  const possible = (a: number, b: number) => a !== b && !(foods[a]!.fromSeed && foods[b]!.fromSeed) && (foods[a]!.canStay || foods[b]!.canStay);
  const add = (a: number, b: number) => {
    if (possible(a, b)) out.add(Math.min(a, b) * foods.length + Math.max(a, b));
  };
  const group = (keyOf: (n: Written) => Iterable<string>) => {
    const map = new Map<string, number[]>();
    names.forEach((n, i) => {
      for (const key of keyOf(n)) {
        const list = map.get(key);
        if (list) list.push(i);
        else map.set(key, [i]);
      }
    });
    return map;
  };

  // The same name, or the same letters without accents.
  for (const by of [(n: Written) => [n.compact], (n: Written) => [n.plain]]) {
    for (const list of group(by).values()) for (let i = 1; i < list.length; i++) for (let j = 0; j < i; j++) add(names[list[i]!]!.food, names[list[j]!]!.food);
  }

  const share = 1 - FUZZY_THRESHOLD + 1e-9;
  const whole = names.map((n) => n.plain);
  closeTexts(whole, (longest) => Math.floor(longest * share), (i, j) => add(names[i]!.food, names[j]!.food), (i, j) => !possible(names[i]!.food, names[j]!.food));

  // Words: enough of those of one name must meet one of the other, so among its rarest ones at
  // least one does. `near`: each word with those that meet it (itself, or a typo in five letters).
  const byWord = group((n) => new Set(n.tokens));
  const words = [...byWord.keys()];
  const near = new Map(words.map((w) => [w, [w]]));
  closeTexts(words, (longest) => (longest > 5 ? Math.floor(longest / 5) : -1), (i, j) => {
    near.get(words[i]!)!.push(words[j]!);
    near.get(words[j]!)!.push(words[i]!);
  });
  const reach = new Map(words.map((w) => [w, near.get(w)!.reduce((sum, v) => sum + byWord.get(v)!.length, 0)]));
  for (const n of names) {
    const spare = Math.floor(n.tokens.length * share);
    const rarest = [...n.tokens].sort((a, b) => reach.get(a)! - reach.get(b)!).slice(0, spare + 1);
    for (const w of rarest) {
      for (const v of near.get(w)!) {
        for (const i of byWord.get(v)!) {
          const other = names[i]!;
          const [few, many] = n.tokens.length < other.tokens.length ? [n.tokens.length, other.tokens.length] : [other.tokens.length, n.tokens.length];
          // One word can meet two of the other name, but `n` alone must have enough of them.
          if (n.tokens.length >= many * FUZZY_THRESHOLD - 1e-9 && few > 0) add(n.food, other.food);
        }
      }
    }
  }
  return out;
}

/**
 * The slow half of `findDuplicatePairs`: it depends only on the names, on which foods are of the
 * file and on which are public, so the caller can keep it until one of those changes.
 */
export function findSimilarFoods(foods: readonly DuplicateFood[]): DuplicatePairFound[] {
  const names = foods.map(writtenNames);
  const out: DuplicatePairFound[] = [];
  for (const pair of candidatePairs(names.flat(), foods)) {
    const [i, j] = [Math.floor(pair / foods.length), pair % foods.length];
    const { source, target } = direction(foods[i]!, foods[j]!);
    const hit = source === foods[i] ? compare(names[i]!, names[j]!) : compare(names[j]!, names[i]!);
    if (hit) out.push({ sourceId: source.id, targetId: target.id, ...hit });
  }
  const nameOf = new Map(foods.map((f) => [f.id, f.name]));
  const same = (p: DuplicatePairFound) => (p.reason === "same_name" ? 0 : 1);
  return out.sort(
    (x, y) =>
      same(x) - same(y) ||
      y.score - x.score ||
      nameOf.get(x.sourceId)!.localeCompare(nameOf.get(y.sourceId)!, "it") ||
      nameOf.get(x.targetId)!.localeCompare(nameOf.get(y.targetId)!, "it") ||
      x.sourceId.localeCompare(y.sourceId) ||
      x.targetId.localeCompare(y.targetId),
  );
}

/**
 * The suspicious pairs (§3.6 point 1): a name or synonym in common, or almost equal names, with the
 * same measure as the matcher's approximate search. `foods` oldest first. Left out: two foods of
 * the seed's file; two proposals (one has to be approved first, then the pair shows up); a parent
 * and its child with merely close names, which somebody already put in one family; the pairs told apart.
 */
export function findDuplicatePairs(foods: readonly DuplicateFood[], similar: readonly DuplicatePairFound[] = findSimilarFoods(foods)): DuplicatePairFound[] {
  const byId = new Map(foods.map((f) => [f.id, f]));
  return similar.filter((p) => {
    const [a, b] = [byId.get(p.sourceId)!, byId.get(p.targetId)!];
    return !toldApart(a, b) && !(p.reason === "close_name" && (a.parentId === b.id || b.parentId === a.id));
  });
}

type Reviewed = { allergens: readonly Allergen[] | null; mayContain: readonly Allergen[] };

/**
 * The allergens of a food with those of the foods merged into it (§3.6: «nel dubbio, se ne tengono
 * di più»), its own first. On one nobody reviewed the certain ones become «può contenere»: they
 * exclude the recipe for who is allergic, and a few known ones never read as the whole list.
 */
export function uniteAllergens(into: Reviewed, merged: readonly Reviewed[]): { allergens: Allergen[] | null; mayContain: Allergen[] } {
  const certain = merged.flatMap((m) => m.allergens ?? []);
  const maybe = merged.flatMap((m) => m.mayContain);
  const once = (list: readonly Allergen[]) => [...new Set(list)];
  return into.allergens
    ? { allergens: once([...into.allergens, ...certain]), mayContain: once([...into.mayContain, ...maybe]) }
    : { allergens: null, mayContain: once([...into.mayContain, ...certain, ...maybe]) };
}

export interface MergeSide {
  id: string;
  baseDimension: Dimension | null;
  /** It can stay (`DuplicateFood.canStay`), and is not merged itself. */
  canStay: boolean;
}

/** Going up from `fromId`, is `id` met? A cycle already there stops the walk, and counts as met. */
export function isAncestor(id: string, fromId: string, parentOf: ReadonlyMap<string, string | null>): boolean {
  const seen = new Set<string>([fromId]);
  for (let cursor = parentOf.get(fromId) ?? null; cursor; cursor = parentOf.get(cursor) ?? null) {
    if (cursor === id || seen.has(cursor)) return true;
    seen.add(cursor);
  }
  return false;
}

/**
 * Why `source` can't go into `target`, or null (§3.6 points 2 and 6).
 *
 * - The target can stay (public and approved, or both are one's own), and is never merged itself: so no
 *   chain, and no cycle.
 * - A food can't go into one of its own family below it: its children, which move to the target,
 *   would come to have themselves above. The opposite direction works.
 * - Two different base dimensions need a conversion between them, of either food or a general one.
 *   An unknown dimension is no proof of a difference: it doesn't refuse (the operator is warned).
 */
export function mergeRefusal(input: {
  source: MergeSide;
  target: MergeSide;
  parentOf: ReadonlyMap<string, string | null>;
  /** Of the two foods, and the general ones. */
  conversions: readonly EngineConversion[];
}): MergeRefusal | null {
  const { source, target } = input;
  if (source.id === target.id) return "same_food";
  if (!target.canStay) return "target_not_public";
  if (isAncestor(source.id, target.id, input.parentOf)) return "family";
  const from = source.baseDimension;
  const to = target.baseDimension;
  if (from && to && from !== to) {
    const asTarget = input.conversions.map((c) => (c.ingredientId === source.id ? { ...c, ingredientId: target.id } : c));
    if (convertBase(new D(1), from, to, [target.id], asTarget) === null) return "dimensions";
  }
  return null;
}
