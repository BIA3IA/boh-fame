import type { Dimension, LotQuantityState, Quantity } from "@boh/contracts";
import { DEFAULT_TIME_ZONE, zonedDate } from "../cost/time.ts";
import { D } from "../decimal.ts";
import { type BaseQuantity, fromBase, toBase } from "../quantity.ts";
import { recordedOf } from "./restock.ts";

/**
 * The learned rhythm of a staple (docs/algoritmi/frigo.md §5, §7.1, A.4): how much of it goes
 * every day outside the recorded recipes, how much is probably left, when it ends and how sure
 * that is. It reads facts and proposes; it never writes them.
 *
 * Works on the whole ingredient in one pantry. Amounts are `decimal.js`, in the base unit;
 * rhythms, variances and probabilities are plain numbers: they are statistics, not amounts.
 *
 * Pure: no database, no clock. A cycle goes from one moment the level is known (a «pin») to the
 * next; a purchase the app suggested never closes one, or the rhythm would chase itself (§5.3).
 */

/** The values of A.4. The simulation (simulate.ts) says what they are worth. */
export interface RhythmParameters {
  /** Weight of the last cycle. */
  alpha: number;
  /** Probability of running out from which a staple is worth buying. */
  restockAt: number;
  /** How irregular days are, whatever the rhythm. */
  dayNoise: number;
  /** «Sta finendo», in packages. */
  lowLevel: number;
}
export const RHYTHM: RhythmParameters = { alpha: 0.3, restockAt: 0.35, dayNoise: 0.7, lowLevel: 1 / 8 };

/** «C'è ancora»: at least this much of a package. */
const SOME_LEFT = 1 / 4;
/** A purchase nobody suggested, when it was almost finished: half a cycle. */
const OWN_PURCHASE_WEIGHT = 0.5;
/** Days between two shopping trips, until the pantry shows its own. */
const DEFAULT_GAP = 7;
/** Further than this, a date says nothing. */
const MAX_HORIZON = 730;

/** What happened to one ingredient of the pantry, oldest first. `at`: ISO instant. */
export type StapleEvent = { at: string } & (
  | {
      type: "purchase";
      /** null: bought, but nobody knows how much. */
      quantity: Quantity | null;
      packageQuantity?: Quantity | null;
      /** «Prima ne avevi?» (§4.1). */
      before?: "finished" | "some" | null;
      fromRestock?: "fact" | "estimate" | null;
    }
  /** What a recipe really took: asked minus not subtracted. */
  | { type: "consumption"; quantity: Quantity; /** The person confirmed that it finished it. */ finishesStaple?: boolean }
  /** allAbsent: no lot of the ingredient is left after it. */
  | { type: "finished"; allAbsent: boolean }
  | { type: "discarded"; quantity: Quantity | null; allAbsent: boolean }
  /** level: every lot after it, added up; null when that is not known. */
  | { type: "correction"; level: Quantity | null }
  | { type: "answer"; answer: "yes" | "low" | "no" | "dont_know" }
);

export type RhythmConfidence = "fact" | "high" | "medium" | "low";

export interface StapleEstimate {
  /** What the pantry records, from facts; null when a lot is «c'è, non so quanto». */
  recorded: Quantity | null;
  /** The estimated level, never below zero; null when nothing trustworthy says it. */
  estimate: Quantity | null;
  runOut: { date: string; from: string; to: string } | null;
  confidence: RhythmConfidence;
  restock: { reason: "finished" | "low" | "threshold" | "estimate"; certain: boolean } | null;
  suggestedQuantity: Quantity | null;
  question: { kind: "borderline" | "cold" | "unknown_quantity"; score: number } | null;
}

export interface EstimateInput {
  events: readonly StapleEvent[];
  lots: ReadonlyArray<{ quantityState: LotQuantityState; quantity: Quantity | null }>;
  staple: { threshold: Quantity | null; dimension: Dimension | null };
  /** The days somebody bought something for this pantry (YYYY-MM-DD). */
  shoppingDays: readonly string[];
  /** The last day anything happened in the pantry; null: nothing ever did. */
  lastActivity: string | null;
  now: Date;
  timeZone?: string;
  /** While a list is being made, the next shopping trip is that one (§5.5). */
  makingList?: boolean;
}

/** Days since 1970 of a calendar date: whole days, whatever the clocks do. */
export const dayNumber = (date: string): number => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
export const dateOf = (day: number): string => new Date(day * 86_400_000).toISOString().slice(0, 10);

const ZERO = new D(0);

/** The normal distribution, up to 1.5e-7 (Abramowitz and Stegun 7.1.26). */
function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const tail = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return z >= 0 ? 1 - tail / 2 : tail / 2;
}

export interface Rhythm {
  /** Cycles seen, by weight. */
  n: number;
  /** Outside recipes, per day, with its variance; and in recorded recipes, per day. */
  out: number;
  outVar: number;
  recipes: number;
  /** The last cycle did not add up and taught nothing. */
  lastDropped: boolean;
}

interface Anchor {
  day: number;
  level: D;
  /** Written or marked by a person, not guessed from «sta finendo» or from a purchase. */
  exact: boolean;
}

/** Everything the events say, folded one by one. */
export interface RhythmState {
  rhythm: Rhythm;
  anchor: Anchor | null;
  bought: D;
  cooked: D;
  discarded: D;
  /** Something since the anchor cannot be counted: the cycle will teach nothing. */
  broken: boolean;
  /** The state the anchor closed, to close it again: two pins of one day are one. */
  closed: RhythmState | null;
  /** One package of the last purchase. */
  pack: D | null;
  lastPurchase: number | null;
  /** The last answer was «sta finendo», and nothing was bought since. */
  low: boolean;
  /** When it was first bought after it was finished, and how many days it usually lasts (§5.6). */
  stockedOn: number | null;
  lasts: number | null;
}

export const emptyRhythm = (): RhythmState => ({
  rhythm: { n: 0, out: 0, outVar: 0, recipes: 0, lastDropped: false },
  anchor: null,
  bought: ZERO,
  cooked: ZERO,
  discarded: ZERO,
  broken: false,
  closed: null,
  pack: null,
  lastPurchase: null,
  low: false,
  stockedOn: null,
  lasts: null,
});

/** L_pin + P − R − W: what there would be if nothing went outside recipes. */
const account = (s: RhythmState): D => (s.anchor?.level ?? ZERO).plus(s.bought).minus(s.cooked).minus(s.discarded);

/** The level at a day, also below zero; null without an anchor or a rhythm. */
function levelAt(s: RhythmState, day: number): number | null {
  if (!s.anchor || s.broken || s.rhythm.n === 0) return null;
  return account(s).toNumber() - s.rhythm.out * (day - s.anchor.day);
}

export function observe(r: Rhythm, out: number, recipes: number, weight: number, alpha: number): Rhythm {
  if (r.n === 0) return { n: weight, out, outVar: (out / 2) ** 2, recipes, lastDropped: false };
  const a = alpha * weight;
  const d = out - r.out;
  return { n: r.n + weight, out: r.out + a * d, outVar: (1 - a) * (r.outVar + a * d * d), recipes: r.recipes + a * (recipes - r.recipes), lastDropped: false };
}

/** The level is known: close the cycle, learn from it if it adds up, and start the next one. */
function pin(s: RhythmState, anchor: Anchor, weight: number, p: RhythmParameters): RhythmState {
  const sameDay = s.anchor?.day === anchor.day;
  // The second pin of a day closes again the cycle the first one closed.
  const from: RhythmState = sameDay && s.closed ? { ...s.closed, bought: s.closed.bought.plus(s.bought), cooked: s.closed.cooked.plus(s.cooked), discarded: s.closed.discarded.plus(s.discarded), broken: s.closed.broken || s.broken } : s;
  let rhythm = from.rhythm;
  // Without a start, or from nothing to nothing, there is no cycle to learn from.
  if (from.anchor && from.anchor.day < anchor.day && !(from.anchor.level.isZero() && from.bought.isZero() && !from.broken)) {
    const rest = account(from).minus(anchor.level);
    const days = anchor.day - from.anchor.day;
    rhythm = from.broken || rest.isNegative() ? { ...rhythm, lastDropped: true } : observe(rhythm, rest.toNumber() / days, from.cooked.toNumber() / days, weight, p.alpha);
  }
  return { ...s, rhythm, anchor, bought: ZERO, cooked: ZERO, discarded: ZERO, broken: false, closed: from.anchor && from.anchor.day < anchor.day ? { ...from, closed: null } : null };
}

/** It is finished: a pin at zero, which also says how long it lasted. */
function finish(s: RhythmState, day: number, p: RhythmParameters): RhythmState {
  const lasted = s.stockedOn !== null && day > s.stockedOn ? day - s.stockedOn : null;
  const lasts = lasted === null ? s.lasts : s.lasts === null ? lasted : s.lasts + p.alpha * (lasted - s.lasts);
  return { ...pin(s, { day, level: ZERO, exact: true }, 1, p), low: false, stockedOn: null, lasts };
}

/** «C'è ancora»: there is at least a quarter of a package, so the rhythm cannot be faster than that. */
function someLeft(s: RhythmState, day: number): RhythmState {
  const pack = s.pack?.toNumber();
  if (!pack || !s.anchor || s.broken || day <= s.anchor.day || s.rhythm.n === 0) return s;
  const least = pack * SOME_LEFT;
  const fastest = (account(s).toNumber() - least) / (day - s.anchor.day);
  const slower: RhythmState = fastest > 0 && fastest < s.rhythm.out ? { ...s, rhythm: { ...s.rhythm, out: (s.rhythm.out + fastest) / 2 } } : s;
  if (levelAt(slower, day)! >= least) return slower;
  // Start again from about there: a soft pin, which is not an observation.
  return { ...slower, anchor: { day, level: s.pack!.times(SOME_LEFT + 0.1), exact: false }, bought: ZERO, cooked: ZERO, discarded: ZERO, closed: { ...slower, closed: null } };
}

/**
 * An event in the base unit of the ingredient; `null` amounts are unknown or do not convert.
 * `before` only on the first purchase of a day: on another it would close the cycle again.
 */
export type RhythmEvent =
  | { type: "purchase"; quantity: D | null; pack: D | null; before: "finished" | "some" | null; fromRestock: "fact" | "estimate" | null }
  | { type: "consumption"; quantity: D | null; finishes: boolean }
  | { type: "finished"; allAbsent: boolean }
  | { type: "discarded"; quantity: D | null; allAbsent: boolean }
  | { type: "correction"; level: D | null }
  | { type: "answer"; answer: "yes" | "low" | "no" | "dont_know" };

export function applyToRhythm(s: RhythmState, day: number, e: RhythmEvent, p: RhythmParameters = RHYTHM): RhythmState {
  switch (e.type) {
    case "purchase": {
      const pack = e.pack ?? e.quantity ?? s.pack;
      let next = s;
      if (e.before === "finished") next = finish(s, day, p);
      else if (e.before === "some") {
        next = someLeft(s, day);
        if (!next.anchor && pack) next = { ...next, anchor: { day, level: pack.times(SOME_LEFT + 0.1), exact: false } };
      } else if (s.anchor && e.fromRestock === null && s.anchor.day < day && !account(s).isZero()) {
        // Bought on one's own: it was probably finished, unless the estimate says there was plenty.
        const level = levelAt(s, day);
        if (s.rhythm.n === 0 || (level !== null && s.pack && level < s.pack.toNumber() * SOME_LEFT)) next = pin(s, { day, level: ZERO, exact: false }, OWN_PURCHASE_WEIGHT, p);
      }
      if (!next.anchor) next = { ...next, anchor: { day, level: ZERO, exact: false } };
      // Finished some days ago and bought today: in between there was nothing to use up.
      else if (!next.broken && next.anchor.day < day && account(next).isZero()) next = { ...next, anchor: { day, level: ZERO, exact: next.anchor.exact }, bought: ZERO, cooked: ZERO, discarded: ZERO, closed: null };
      return {
        ...next,
        bought: e.quantity ? next.bought.plus(e.quantity) : next.bought,
        broken: next.broken || e.quantity === null,
        pack,
        lastPurchase: day,
        low: false,
        stockedOn: next.stockedOn ?? day,
      };
    }
    case "consumption":
      if (e.finishes) return finish(e.quantity ? { ...s, cooked: s.cooked.plus(e.quantity) } : { ...s, broken: true }, day, p);
      return e.quantity ? { ...s, cooked: s.cooked.plus(e.quantity) } : { ...s, broken: true };
    case "finished":
      return e.allAbsent ? finish(s, day, p) : s;
    case "discarded":
      // Thrown away to the last: the level is zero, but nobody knows how much was used before.
      if (e.allAbsent) return { ...s, anchor: { day, level: ZERO, exact: true }, bought: ZERO, cooked: ZERO, discarded: ZERO, broken: false, closed: null, low: false, stockedOn: null };
      return e.quantity ? { ...s, discarded: s.discarded.plus(e.quantity) } : { ...s, broken: true };
    case "correction":
      if (e.level === null) return { ...s, broken: true };
      if (e.level.isZero()) return finish(s, day, p);
      return { ...pin(s, { day, level: e.level, exact: true }, 1, p), low: false, stockedOn: s.stockedOn ?? day };
    case "answer":
      if (e.answer === "no") return finish(s, day, p);
      if (e.answer === "yes") return { ...someLeft(s, day), low: false };
      if (e.answer === "low") return { ...(s.pack ? pin(s, { day, level: s.pack.times(p.lowLevel), exact: false }, 1, p) : s), low: true };
      return s;
  }
}

/** Days from one shopping trip to the next, and to the next one from today. */
export function shoppingRhythm(days: readonly number[], today: number, alpha = RHYTHM.alpha): { gap: number; next: number } {
  let gap = DEFAULT_GAP;
  if (days.length >= 3) {
    gap = days[1]! - days[0]!;
    for (let i = 2; i < days.length; i++) gap += alpha * (days[i]! - days[i - 1]! - gap);
  }
  const last = days.at(-1);
  return { gap, next: last === undefined ? 0 : Math.max(0, last + gap - today) };
}

/** What is there now, from the lots. */
export interface RhythmNow {
  today: number;
  /** Days to the next shopping trip, and from that to the one after. */
  next: number;
  gap: number;
  /** Nothing happened in the pantry for more than twice the usual gap. */
  quiet: boolean;
  /** Every lot is finished, or there is none. */
  absent: boolean;
  /** A lot is «c'è, non so quanto». */
  unknown: boolean;
  recorded: D | null;
  threshold: D | null;
}

export interface RhythmReading {
  /** Null under medium confidence. */
  level: number | null;
  /** Of running out before the trip after the next one. */
  probability: number;
  /** Days from today. */
  runOut: { days: number; from: number; to: number } | null;
  confidence: RhythmConfidence;
  restock: StapleEstimate["restock"];
  suggested: number | null;
  question: StapleEstimate["question"];
}

const LOWER: Record<RhythmConfidence, RhythmConfidence> = { fact: "low", high: "medium", medium: "low", low: "low" };

export function readRhythm(s: RhythmState, now: RhythmNow, p: RhythmParameters = RHYTHM): RhythmReading {
  const { n, out, outVar, recipes, lastDropped } = s.rhythm;
  const daily = out + recipes;
  const pack = s.pack?.toNumber() ?? null;
  const since = s.anchor ? now.today - s.anchor.day : 0;
  const raw = now.unknown ? null : now.absent ? 0 : levelAt(s, now.today);

  let trust: RhythmConfidence = "low";
  if (raw !== null && n > 0) {
    const cv = daily > 0 ? Math.sqrt(outVar) / daily : 0;
    const age = daily > 0 && !now.absent ? (pack ? since / (pack / daily) : Infinity) : 0;
    if (n >= 3 && cv <= 0.35 && age <= 2) trust = "high";
    else if (n >= 1 && cv <= 0.7 && age <= 3) trust = "medium";
    if (now.quiet || lastDropped) trust = LOWER[trust];
  }
  const trusted = trust === "high" || trust === "medium";

  /** Probability that it is finished within h days. */
  const endsWithin = (h: number): number => {
    if (raw === null || daily === 0) return 0;
    const span = since + h;
    return normalCdf((daily * h - raw) / Math.sqrt(outVar * span * span + p.dayNoise ** 2 * daily ** 2 * Math.max(span, 1)));
  };
  const horizon = now.next + now.gap;
  const probability = endsWithin(horizon);

  let runOut: RhythmReading["runOut"] = null;
  if (trusted && !now.absent && raw !== null && daily > 0) {
    const [early, late] = trust === "high" ? [0.1, 0.9] : [0.2, 0.8];
    const reach = (goal: number) => {
      let low = 0;
      let high = MAX_HORIZON;
      if (endsWithin(high) < goal) return null;
      // The probability only grows with the days.
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (endsWithin(mid) >= goal) high = mid;
        else low = mid + 1;
      }
      return low;
    };
    const [from, days, to] = [reach(early), reach(0.5), reach(late)];
    if (from !== null && days !== null && to !== null) runOut = { days, from, to };
  }

  const threshold = now.threshold?.toNumber() ?? null;
  let restock: RhythmReading["restock"] = null;
  if (now.absent) restock = { reason: "finished", certain: true };
  else if (s.low) restock = { reason: "low", certain: true };
  else if (now.recorded && now.threshold && now.recorded.lt(now.threshold)) restock = { reason: "threshold", certain: true };
  else if (trusted && raw !== null) {
    if (threshold !== null && raw < threshold) restock = { reason: "threshold", certain: false };
    else if (probability >= p.restockAt) restock = { reason: "estimate", certain: false };
  }

  let question: RhythmReading["question"] = null;
  if (now.absent || s.low) question = null;
  else if (now.unknown) {
    if (s.lasts !== null && s.stockedOn !== null && now.today - s.stockedOn > s.lasts) question = { kind: "unknown_quantity", score: 0.5 };
  } else if (n === 0) {
    if (s.lastPurchase !== null && now.today - s.lastPurchase >= 7) question = { kind: "cold", score: 0.5 };
  } else if (probability >= 0.25 && probability <= 0.75) question = { kind: "borderline", score: 1 - 2 * Math.abs(probability - 0.5) };

  // Without a rhythm to trust, one package as last time.
  const left = Math.max(0, raw ?? 0);
  const suggested = pack === null ? null : Math.max(pack, trusted ? daily * (horizon + now.gap) - left : 0, threshold === null ? 0 : threshold - (raw === null ? (now.recorded?.toNumber() ?? 0) : left));

  const isFact = s.anchor?.day === now.today && s.anchor.exact && !s.broken && !now.unknown;
  return { level: trusted ? left : null, probability, runOut, confidence: isFact ? "fact" : trust, restock, suggested, question };
}

export function estimateStaple(input: EstimateInput, p: RhythmParameters = RHYTHM): StapleEstimate {
  const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE;
  const today = dayNumber(zonedDate(input.now, timeZone));
  const present = input.lots.filter((l) => l.quantityState !== "absent");
  const recorded = recordedOf(input.lots);
  let dimension = input.staple.dimension ?? recorded?.dimension ?? null;
  const amount = (q: Quantity | null | undefined): D | null => {
    if (!q) return null;
    const b = toBase(q);
    dimension ??= b.dimension;
    return b.dimension === dimension ? b.value : null;
  };

  // «Prima ne avevi?» is about what was there before the shopping. Two rows of one purchase may both
  // carry it: it counts once a day, before the first of them is added up.
  const beforeOf = new Map<number, "finished" | "some">();
  for (const e of input.events) {
    if (e.type !== "purchase" || !e.before) continue;
    const day = dayNumber(zonedDate(new Date(e.at), timeZone));
    if (!beforeOf.has(day)) beforeOf.set(day, e.before);
  }

  let state = emptyRhythm();
  let lastPack: Quantity | null = null;
  for (const e of input.events) {
    const day = dayNumber(zonedDate(new Date(e.at), timeZone));
    let event: RhythmEvent;
    if (e.type === "purchase") {
      event = { type: "purchase", quantity: amount(e.quantity), pack: amount(e.packageQuantity), before: beforeOf.get(day) ?? null, fromRestock: e.fromRestock ?? null };
      beforeOf.delete(day);
      lastPack = event.pack ? e.packageQuantity! : event.quantity ? e.quantity : lastPack;
    } else if (e.type === "consumption") event = { type: "consumption", quantity: amount(e.quantity), finishes: e.finishesStaple ?? false };
    else if (e.type === "discarded") event = { type: "discarded", quantity: amount(e.quantity), allAbsent: e.allAbsent };
    else if (e.type === "correction") event = { type: "correction", level: amount(e.level) };
    else event = e;
    state = applyToRhythm(state, day, event, p);
  }

  const { gap, next } = shoppingRhythm([...new Set(input.shoppingDays)].sort().map(dayNumber), today, p.alpha);
  const comparable = recorded && recorded.dimension === dimension ? recorded.value : null;
  const r = readRhythm(
    state,
    {
      today,
      gap,
      next: input.makingList ? 0 : next,
      quiet: input.lastActivity !== null && today - dayNumber(input.lastActivity) > 2 * gap,
      absent: present.length === 0,
      // Lots that do not add up are as unknown as «c'è, non so quanto».
      unknown: present.length > 0 && comparable === null,
      recorded: comparable,
      threshold: amount(input.staple.threshold),
    },
    p,
  );
  const shown = (value: number): Quantity => fromBase({ dimension: dimension!, value: new D(value) } satisfies BaseQuantity);
  return {
    recorded: recorded ? fromBase(recorded) : null,
    // Without a rhythm there is nothing to add to what the pantry records.
    estimate: r.level === null || present.length === 0 ? null : shown(r.level),
    runOut: r.runOut && { date: dateOf(today + r.runOut.days), from: dateOf(today + r.runOut.from), to: dateOf(today + r.runOut.to) },
    confidence: r.confidence,
    restock: r.restock,
    // In the unit it was bought in when that is the answer: «1 l», not «1000 ml».
    suggestedQuantity: r.suggested === null ? null : lastPack && toBase(lastPack).value.toNumber() === r.suggested ? lastPack : shown(r.suggested),
    question: r.question,
  };
}
