import type { Dimension, DuplicateReason, MergeRefusal } from "@boh/contracts";
import { D } from "../decimal.ts";
import { convertBase, type EngineConversion } from "../cost/engine.ts";
import { FUZZY_THRESHOLD, compactKey, comparableName, matchKey, nameSimilarity, type ComparableName } from "./matcher.ts";

/**
 * Duplicates of the catalogue (docs/algoritmi/alimenti.md §3.6): which pairs look like one food,
 * and when two foods may be merged. Pure: rows come in as plain data, only names the operator may
 * see (public ones, and the names of the proposals in her queue), never someone's private synonyms.
 */

export interface DuplicateFood {
  id: string;
  name: string;
  plural: string | null;
  /** Public synonyms. */
  aliases: readonly string[];
  /** From the seed's file, reviewed by hand: two of them are never a suspicious pair. */
  fromSeed: boolean;
  /** Public and approved: the only kind that can stay after a merge. */
  isPublic: boolean;
  parentId: string | null;
  /** «Non sono doppioni»: the ids of the foods the operator told apart from this one. */
  distinctFrom: readonly string[];
}

export interface DuplicatePairFound {
  /** The one that would go. */
  sourceId: string;
  /** The one that would stay: always public. */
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
  if (a.isPublic !== b.isPublic) return a.isPublic ? { source: b, target: a } : { source: a, target: b };
  if (a.fromSeed !== b.fromSeed) return a.fromSeed ? { source: b, target: a } : { source: a, target: b };
  return { source: b, target: a };
}

interface Written extends ComparableName {
  text: string;
  key: string;
  compact: string;
  /** One bit per letter in it, for the whole name and for each word: see `mayBeClose`. */
  letters: number;
  wordLetters: number[];
}

function lettersOf(text: string): number {
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i) - 97;
    if (c >= 0 && c < 26) bits |= 1 << c;
  }
  return bits;
}
function bitCount(bits: number): number {
  let n = 0;
  for (let b = bits; b; b &= b - 1) n++;
  return n;
}
/** A letter only one of the two has costs at least a typo: a floor for the distance, without computing it. */
const minTypos = (a: number, b: number) => Math.max(bitCount(a & ~b), bitCount(b & ~a));

/**
 * False when two names can't reach the threshold, from lengths and letters alone. The real measure
 * is slow, and with every name against every other almost all pairs stop here.
 */
function mayBeClose(a: Written, b: Written): boolean {
  const longest = Math.max(a.plain.length, b.plain.length);
  const typos = longest * (1 - FUZZY_THRESHOLD) + 1e-9;
  if (Math.abs(a.plain.length - b.plain.length) <= typos && minTypos(a.letters, b.letters) <= typos) return true;
  const words = Math.max(a.tokens.length, b.tokens.length);
  if (Math.min(a.tokens.length, b.tokens.length) < words * FUZZY_THRESHOLD) return false;
  // The words of `b` that may meet one of `a`: the same, or long enough for a typo in five letters.
  let met = 0;
  for (let j = 0; j < b.tokens.length; j++) {
    const w = b.tokens[j]!;
    if (a.tokens.some((v, i) => v === w || minTypos(a.wordLetters[i]!, b.wordLetters[j]!) <= Math.floor(Math.max(v.length, w.length) / 5))) met++;
  }
  return met >= words * FUZZY_THRESHOLD;
}

const writtenNames = (f: DuplicateFood): Written[] => {
  const out = new Map<string, Written>();
  for (const text of [f.name, ...(f.plural ? [f.plural] : []), ...f.aliases]) {
    const key = matchKey(text);
    if (!key || out.has(key)) continue;
    const name = comparableName(text);
    out.set(key, { text, key, compact: compactKey(key), ...name, letters: lettersOf(name.plain), wordLetters: name.tokens.map(lettersOf) });
  }
  return [...out.values()];
};

function compare(a: readonly Written[], b: readonly Written[]): { reason: DuplicateReason; names: [string, string]; score: number } | null {
  let best: { reason: DuplicateReason; names: [string, string]; score: number } | null = null;
  for (const x of a) {
    for (const y of b) {
      if (x.key === y.key || x.compact === y.compact) return { reason: "same_name", names: [x.text, y.text], score: 1 };
      if (Math.min(x.plain.length, y.plain.length) < 4 || !mayBeClose(x, y)) continue;
      const score = nameSimilarity(x, y);
      if (score >= FUZZY_THRESHOLD && score > (best?.score ?? 0)) best = { reason: "close_name", names: [x.text, y.text], score };
    }
  }
  return best;
}

/**
 * The suspicious pairs (§3.6 point 1): a name or synonym in common, or almost equal names, with the
 * same measure as the matcher's approximate search. `foods` oldest first. Left out: two foods of
 * the seed's file; two proposals (one has to be approved first, then the pair shows up); a parent
 * and its child with merely close names, which somebody already put in one family; the pairs told apart.
 */
export function findDuplicatePairs(foods: readonly DuplicateFood[]): DuplicatePairFound[] {
  const names = new Map(foods.map((f) => [f.id, writtenNames(f)]));
  const out: DuplicatePairFound[] = [];
  for (let i = 0; i < foods.length; i++) {
    for (let j = i + 1; j < foods.length; j++) {
      const a = foods[i]!;
      const b = foods[j]!;
      if ((a.fromSeed && b.fromSeed) || (!a.isPublic && !b.isPublic) || toldApart(a, b)) continue;
      const { source, target } = direction(a, b);
      const hit = compare(names.get(source.id)!, names.get(target.id)!);
      if (!hit) continue;
      if (hit.reason === "close_name" && (a.parentId === b.id || b.parentId === a.id)) continue;
      out.push({ sourceId: source.id, targetId: target.id, ...hit });
    }
  }
  const nameOf = new Map(foods.map((f) => [f.id, f.name]));
  const same = (p: DuplicatePairFound) => (p.reason === "same_name" ? 0 : 1);
  return out.sort(
    (x, y) =>
      same(x) - same(y) ||
      y.score - x.score ||
      nameOf.get(x.sourceId)!.localeCompare(nameOf.get(y.sourceId)!, "it") ||
      nameOf.get(x.targetId)!.localeCompare(nameOf.get(y.targetId)!, "it") ||
      x.sourceId.localeCompare(y.sourceId),
  );
}

export interface MergeSide {
  id: string;
  baseDimension: Dimension | null;
  /** Public, approved and not merged itself. */
  isPublic: boolean;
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
 * - The target is public and approved, never merged itself: so no chain, and no cycle.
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
  if (!target.isPublic) return "target_not_public";
  if (isAncestor(source.id, target.id, input.parentOf)) return "family";
  const from = source.baseDimension;
  const to = target.baseDimension;
  if (from && to && from !== to) {
    const asTarget = input.conversions.map((c) => (c.ingredientId === source.id ? { ...c, ingredientId: target.id } : c));
    if (convertBase(new D(1), from, to, [target.id], asTarget) === null) return "dimensions";
  }
  return null;
}
