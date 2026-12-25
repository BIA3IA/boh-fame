import type { Dimension, LotQuantityState, Quantity } from "@boh/contracts";
import { DEFAULT_TIME_ZONE, zonedDate } from "../cost/time.ts";
import { D } from "../decimal.ts";
import { type BaseQuantity, fromBase, toBase } from "../quantity.ts";
import { type LevelOptions, shoppingRhythm, StapleLevel } from "./level.ts";
import { recordedOf } from "./restock.ts";

/**
 * What the pantry can say of a staple besides what it records (docs/algoritmi/frigo.md §5, §7.1,
 * A.4): how much is probably left, when it ends, how sure that is, whether to buy it. It reads the
 * facts in order, gives them to the filter of level.ts and proposes; it never writes them.
 *
 * Works on the whole ingredient in one pantry. Recorded amounts are `decimal.js`, in the base unit;
 * what is estimated is a statistic and uses plain numbers. Pure: no database, no clock.
 */

/** Nothing recorded in the pantry for this long: nobody is using it, and nothing is estimated. */
const SILENCE_DAYS = 28;
/** «C'è, non so quanto»: how fast how long it usually lasts follows the last time (§5.6). */
const LASTS_WEIGHT = 0.3;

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
      /** The last day it can be eaten (YYYY-MM-DD): a use-by date, not a «best before». */
      useBy?: string | null;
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
  /** The days somebody bought something for this pantry (YYYY-MM-DD): also those without this. */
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

export function estimateStaple(input: EstimateInput, options: Partial<LevelOptions> = {}): StapleEstimate {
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
  const events = input.events.map((e) => ({ e, day: dayNumber(zonedDate(new Date(e.at), timeZone)) }));

  // «Prima ne avevi?» is about what was there before the shopping. Two rows of one purchase may both
  // carry it: it counts once a day, before the first of them is added up.
  const beforeOf = new Map<number, "finished" | "some">();
  const boughtOn = new Set<number>();
  for (const { e, day } of events) {
    if (e.type !== "purchase") continue;
    boughtOn.add(day);
    if (e.before && !beforeOf.has(day)) beforeOf.set(day, e.before);
  }
  const trips = [...new Set(input.shoppingDays)].map(dayNumber).filter((day) => day <= today).sort((a, b) => a - b);
  const without = trips.filter((day) => !boughtOn.has(day));

  const level = new StapleLevel(options);
  let lastPack: Quantity | null = null;
  /** The last day the level was a fact, and not an estimate. */
  let factOn: number | null = null;
  /** When it was first bought after it was finished, and how many days it usually lasts (§5.6). */
  let stockedOn: number | null = null;
  let lasts: number | null = null;
  const isFinished = (day: number) => {
    if (stockedOn !== null && day > stockedOn) lasts = lasts === null ? day - stockedOn : lasts + LASTS_WEIGHT * (day - stockedOn - lasts);
    stockedOn = null;
    factOn = day;
  };

  for (const { e, day } of events) {
    // The shopping of the days before, when this was not bought.
    while (without.length > 0 && without[0]! < day) level.notBought(without.shift()!);
    switch (e.type) {
      case "purchase": {
        const [quantity, pack] = [amount(e.quantity), amount(e.packageQuantity)];
        level.bought(day, {
          grams: quantity?.toNumber() ?? null,
          pack: pack?.toNumber() ?? null,
          before: beforeOf.get(day) ?? null,
          suggested: (e.fromRestock ?? null) !== null,
          expiresOn: e.useBy ? dayNumber(e.useBy) : null,
        });
        beforeOf.delete(day);
        lastPack = pack?.gt(0) ? e.packageQuantity! : quantity?.gt(0) ? e.quantity : lastPack;
        stockedOn ??= day;
        factOn = null;
        break;
      }
      case "consumption": {
        const quantity = amount(e.quantity);
        if (quantity) level.cooked(day, quantity.toNumber(), e.finishesStaple ?? false);
        else if (e.finishesStaple) level.finished(day);
        else level.unknown(day);
        if (e.finishesStaple) isFinished(day);
        break;
      }
      case "finished":
        if (!e.allAbsent) break;
        level.finished(day);
        isFinished(day);
        break;
      case "discarded":
        level.discarded(day, amount(e.quantity)?.toNumber() ?? null, e.allAbsent);
        if (e.allAbsent) [stockedOn, factOn] = [null, day];
        break;
      case "correction": {
        const quantity = amount(e.level);
        if (!quantity) level.unknown(day);
        else if (quantity.isZero()) {
          level.finished(day);
          isFinished(day);
        } else {
          level.corrected(day, quantity.toNumber());
          stockedOn ??= day;
          factOn = day;
        }
        break;
      }
      case "answer":
        if (e.answer === "dont_know") break;
        level.answered(day, e.answer);
        if (e.answer === "no") isFinished(day);
    }
  }
  for (const day of without) level.notBought(day);

  const absent = present.length === 0;
  const comparable = recorded && recorded.dimension === dimension ? recorded.value : null;
  // Lots that do not add up are as unknown as «c'è, non so quanto».
  const unknown = !absent && comparable === null;
  const silent = input.lastActivity !== null && today - dayNumber(input.lastActivity) > SILENCE_DAYS;
  const next = input.makingList ? 0 : shoppingRhythm(trips, today).next;
  const read = level.read(today);
  const buy = level.restock(today, trips, next);
  const trusted = !absent && !unknown && !silent && read.level !== null;
  const threshold = amount(input.staple.threshold);

  let restock: StapleEstimate["restock"] = null;
  if (absent) restock = { reason: "finished", certain: true };
  else if (buy.certain) restock = { reason: "low", certain: true };
  else if (comparable && threshold && comparable.lt(threshold)) restock = { reason: "threshold", certain: true };
  else if (trusted && threshold?.gt(read.level!)) restock = { reason: "threshold", certain: false };
  else if (!unknown && !silent && buy.buy) restock = { reason: "estimate", certain: false };

  let question: StapleEstimate["question"] = null;
  if (unknown) {
    if (!buy.certain && lasts !== null && stockedOn !== null && today - stockedOn > lasts) question = { kind: "unknown_quantity", score: 0.5 };
  } else if (!absent && !silent) {
    const score = level.question(today, trips, input.makingList ?? false);
    if (score > 0) question = { kind: trusted ? "borderline" : "cold", score };
  }

  const missing = threshold ? threshold.toNumber() - (trusted ? read.level! : (comparable?.toNumber() ?? 0)) : 0;
  const suggested = buy.grams > 0 ? Math.max(buy.grams, missing) : null;
  const shown = (value: number): Quantity => fromBase({ dimension: dimension!, value: new D(value) } satisfies BaseQuantity);
  // Today, if it is probably already finished.
  const date = (days: number) => dateOf(today + Math.max(1, days) - 1);
  return {
    recorded: recorded ? fromBase(recorded) : null,
    estimate: trusted ? shown(read.level!) : null,
    runOut: trusted && read.runOut ? { date: date(read.runOut.days), from: date(read.runOut.from), to: date(read.runOut.to) } : null,
    confidence: factOn === today && !unknown ? "fact" : trusted ? read.confidence : "low",
    restock,
    // In the unit it was bought in when that is the answer: «1 l», not «1000 ml».
    suggestedQuantity: suggested === null ? null : lastPack && toBase(lastPack).value.toNumber() === suggested ? lastPack : shown(suggested),
    question,
  };
}
