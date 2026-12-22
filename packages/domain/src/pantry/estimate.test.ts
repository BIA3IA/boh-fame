import type { Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { D } from "../decimal.ts";
import { applyToRhythm, dateOf, dayNumber, emptyRhythm, type EstimateInput, estimateStaple, shoppingRhythm, type StapleEstimate, type StapleEvent } from "./estimate.ts";
import { mulberry32 } from "./simulate.ts";

const g = (value: number | string): Quantity => ({ value: String(value), unit: "g" });
const START = dayNumber("2026-06-01");
/** Noon of a day, counted from the first of June. */
const at = (day: number) => `${dateOf(START + day)}T12:00:00Z`;
const on = (day: number) => dateOf(START + day);
const bought = (day: number, over: Partial<Extract<StapleEvent, { type: "purchase" }>> = {}): StapleEvent => ({ at: at(day), type: "purchase", quantity: g(1000), packageQuantity: g(1000), ...over });
const cooked = (day: number, grams: number): StapleEvent => ({ at: at(day), type: "consumption", quantity: g(grams) });
const finished = (day: number): StapleEvent => ({ at: at(day), type: "finished", allAbsent: true });
const known = (grams: number): EstimateInput["lots"] => [{ quantityState: "known", quantity: g(grams) }];
const ABSENT: EstimateInput["lots"] = [{ quantityState: "absent", quantity: null }];

/** One package every ten days, finished every time: 100 g a day. */
const cycles = (count: number): StapleEvent[] => Array.from({ length: count }, (_, i) => [bought(i * 10), finished((i + 1) * 10)]).flat();
const estimate = (events: StapleEvent[], today: number, lots: EstimateInput["lots"], over: Partial<EstimateInput> = {}): StapleEstimate =>
  estimateStaple({ events, lots, staple: { threshold: null, dimension: "mass" }, shoppingDays: [], lastActivity: on(today), now: new Date(at(today)), ...over });

describe("estimateStaple (frigo.md §5, §7.1, A.4)", () => {
  it("without a finished cycle it says only what is recorded", () => {
    const r = estimate([bought(0), cooked(2, 200)], 4, known(800));
    expect(r).toMatchObject({ recorded: g(800), estimate: null, runOut: null, confidence: "low", restock: null, question: null, suggestedQuantity: g(1000) });
    // A week after the purchase it may ask.
    expect(estimate([bought(0)], 7, known(1000)).question).toEqual({ kind: "cold", score: 0.5 });
  });

  it("what is recorded less what goes outside recipes; the rhythm comes from the cycles", () => {
    // Three cycles, each with 400 g in recorded recipes: 60 g a day outside them.
    const events = Array.from({ length: 3 }, (_, i) => [bought(i * 10), cooked(i * 10 + 5, 400), finished((i + 1) * 10)]).flat();
    const r = estimate([...events, bought(30), cooked(32, 100)], 34, known(900));
    expect(r.recorded).toEqual(g(900));
    // 1000 − 100 − 60 × 4
    expect(Number(r.estimate!.value)).toBeCloseTo(660, 6);
    expect(r.estimate!.unit).toBe("g");
    expect(r.confidence).toBe("high");
  });

  it("the end is where the chances reach a half, inside its window", () => {
    const r = estimate([...cycles(3), bought(30)], 32, known(1000));
    expect(r.confidence).toBe("high");
    expect(r.runOut!.date).toBe(on(40));
    expect(r.runOut!.from < r.runOut!.date && r.runOut!.date < r.runOut!.to).toBe(true);
    // Eight days to go, and the trip after the next one is fourteen away: worth buying, by estimate.
    expect(r.restock).toEqual({ reason: "estimate", certain: false });
  });

  it("confidence: one cycle is medium, three regular ones high; it falls with a hole and with silence", () => {
    expect(estimate([...cycles(1), bought(10)], 12, known(1000)).confidence).toBe("medium");
    expect(estimate([...cycles(3), bought(30)], 32, known(1000)).confidence).toBe("high");
    expect(estimate([...cycles(3), bought(30)], 32, known(1000), { lastActivity: on(10) }).confidence).toBe("medium");
    // Used more than there was: something came in without being recorded, and the cycle teaches nothing.
    const hole = estimate([...cycles(3), bought(30), cooked(35, 1500), finished(40), bought(40)], 42, known(1000));
    expect(hole.confidence).toBe("medium");
    expect(Number(hole.estimate!.value)).toBeCloseTo(800, 6);
    // Long after the last thing known it is no longer worth much.
    expect(estimate([...cycles(3), bought(30)], 55, known(1000))).toMatchObject({ confidence: "medium", estimate: g(0) });
    expect(estimate([...cycles(3), bought(30)], 65, known(1000))).toMatchObject({ confidence: "low", estimate: null, runOut: null });
  });

  it("finished is a fact; «sta finendo» goes back to buy, and the next purchase takes it away", () => {
    expect(estimate(cycles(1), 10, ABSENT)).toMatchObject({ confidence: "fact", estimate: null, runOut: null, restock: { reason: "finished", certain: true }, question: null });
    const low: StapleEvent = { at: at(3), type: "answer", answer: "low" };
    expect(estimate([bought(0), low], 3, known(1000))).toMatchObject({ restock: { reason: "low", certain: true }, question: null });
    expect(estimate([bought(0), low, bought(3)], 3, known(2000)).restock?.reason).not.toBe("low");
  });

  it("under the threshold: from what is recorded it is certain, from the estimate it is not", () => {
    const staple = { threshold: g(300), dimension: "mass" as const };
    expect(estimate([bought(0), cooked(1, 800)], 1, known(200), { staple }).restock).toEqual({ reason: "threshold", certain: true });
    expect(estimate([...cycles(3), bought(30)], 38, known(1000), { staple }).restock).toEqual({ reason: "threshold", certain: false });
    expect(estimate([bought(0)], 1, known(1000), { staple }).restock).toBeNull();
  });

  it("«c'è, non so quanto» is never a number and never goes back to buy by itself; it may ask", () => {
    const lots: EstimateInput["lots"] = [{ quantityState: "present_unknown", quantity: null }, ...known(100)];
    const r = estimate([...cycles(3), bought(30, { quantity: null, packageQuantity: null })], 45, lots, { staple: { threshold: g(300), dimension: "mass" } });
    expect(r).toMatchObject({ recorded: null, estimate: null, runOut: null, confidence: "low", restock: null, question: { kind: "unknown_quantity" } });
    // Not yet as long as it usually lasts.
    expect(estimate([...cycles(3), bought(30, { quantity: null })], 38, lots).question).toBeNull();
  });

  it("a unit that does not convert teaches nothing and gives no level", () => {
    const pieces: Quantity = { value: "2", unit: "piece" };
    const r = estimate([...cycles(3), bought(30, { quantity: pieces, packageQuantity: null })], 32, [{ quantityState: "known", quantity: pieces }]);
    expect(r).toMatchObject({ estimate: null, runOut: null, confidence: "low", restock: null });
  });

  it("a purchase the app suggested does not close the cycle: buying early does not speed the rhythm", () => {
    const suggested = (day: number) => bought(day, { fromRestock: "estimate" });
    const events = [...cycles(3), bought(30), suggested(37), suggested(44)];
    // 3 kg in, 100 g a day for 16 days.
    expect(Number(estimate(events, 46, known(3000)).estimate!.value)).toBeCloseTo(1400, 6);
  });

  it("«Prima ne avevi?»: «Finito» closes the cycle, «Ancora un po'» slows a rhythm that was too fast", () => {
    const answered = estimate([bought(0), bought(10, { before: "finished" })], 12, known(2000));
    expect(answered).toMatchObject({ confidence: "medium" });
    // The new package is all that is there, though the lots still add up to two.
    expect(Number(answered.estimate!.value)).toBeCloseTo(800, 6);
    // At 100 g a day it would have ended on day 40; on day 45 there was still some.
    const some = estimate([...cycles(3), bought(30), bought(45, { before: "some", fromRestock: "estimate" })], 45, known(2000));
    expect(Number(some.estimate!.value)).toBeCloseTo(1350, 6);
  });

  it("two rows of one purchase, both with the answer: the cycle closes once and no package is lost", () => {
    const level = (rows: StapleEvent[]) => Number(estimate([bought(1), ...rows], 13, known(3000)).estimate!.value);
    // 1000 g in ten days, then two packages and two days.
    expect(level([bought(11, { before: "finished" }), bought(11, { before: "finished" })])).toBeCloseTo(1800, 6);
    expect(level([bought(11), bought(11, { before: "finished" })])).toBeCloseTo(1800, 6);
    expect(level([bought(11, { before: "finished" }), bought(11)])).toBeCloseTo(1800, 6);
  });

  it("thrown away does not count as used", () => {
    const half = (day: number): StapleEvent => ({ at: at(day), type: "discarded", quantity: g(500), allAbsent: false });
    // 500 g used in ten days and 500 thrown away: 50 g a day.
    const r = estimate([bought(0), half(5), finished(10), bought(10)], 12, known(1000));
    expect(Number(r.estimate!.value)).toBeCloseTo(900, 6);
    // Thrown away to the last: no cycle to learn from.
    expect(estimate([bought(0), { at: at(5), type: "discarded", quantity: g(1000), allAbsent: true }, bought(5)], 6, known(1000)).confidence).toBe("low");
  });

  it("two pins of the same day are one", () => {
    const again = estimate([...cycles(1), { at: at(10), type: "answer", answer: "no" }, bought(10)], 12, known(1000));
    expect(again).toEqual(estimate([...cycles(1), bought(10)], 12, known(1000)));
  });

  it("something that is never used does not end", () => {
    const kept: StapleEvent[] = [bought(0), ...[10, 20, 30].map((d): StapleEvent => ({ at: at(d), type: "correction", level: g(1000) }))];
    expect(estimate(kept, 31, known(1000))).toMatchObject({ estimate: g(1000), confidence: "high", runOut: null, restock: null });
  });

  it("days are those of the pantry's time zone, also when the clocks change", () => {
    const events: StapleEvent[] = [{ ...bought(0), at: "2026-10-20T10:00:00Z" }, { at: "2026-10-29T23:30:00Z", type: "finished", allAbsent: true }, { ...bought(0), at: "2026-10-30T10:00:00Z" }];
    // 23:30 UTC is already the 30th in Italy: ten days, 100 g a day.
    const r = estimate(events, 0, known(1000), { now: new Date("2026-10-31T10:00:00Z"), lastActivity: "2026-10-30" });
    expect(Number(r.estimate!.value)).toBeCloseTo(900, 6);
  });
});

describe("shoppingRhythm (frigo.md A.4)", () => {
  it("seven days until there are two gaps, then the average that forgets slowly", () => {
    expect(shoppingRhythm([], 0)).toEqual({ gap: 7, next: 0 });
    expect(shoppingRhythm([0, 3], 5)).toEqual({ gap: 7, next: 5 });
    expect(shoppingRhythm([0, 10, 30], 32)).toEqual({ gap: 13, next: 11 });
    expect(shoppingRhythm([0, 10, 30], 90).next).toBe(0);
  });
});

describe("what always holds (frigo.md §9.4)", () => {
  /** Any order of events, also one that makes no sense. */
  function anyEvents(seed: number): { events: StapleEvent[]; lots: EstimateInput["lots"]; today: number } {
    const random = mulberry32(seed);
    const pick = <T,>(...values: T[]): T => values[Math.floor(random() * values.length)]!;
    const amount = () => pick<Quantity>(g(Math.round(random() * 1500)), g("0"), { value: "0.7", unit: "kg" }, { value: "3", unit: "piece" });
    let day = 0;
    const events = Array.from({ length: 5 + Math.floor(random() * 40) }, (): StapleEvent => {
      day += Math.floor(random() * 9);
      const when = at(day);
      return pick<() => StapleEvent>(
        () => ({ at: when, type: "purchase", quantity: pick(null, amount()), packageQuantity: pick(null, g(500)), before: pick(null, "finished", "some"), fromRestock: pick(null, "fact", "estimate") }),
        () => ({ at: when, type: "consumption", quantity: amount(), finishesStaple: random() < 0.2 }),
        () => ({ at: when, type: "finished", allAbsent: random() < 0.7 }),
        () => ({ at: when, type: "discarded", quantity: pick(null, amount()), allAbsent: random() < 0.5 }),
        () => ({ at: when, type: "correction", level: pick(null, amount()) }),
        () => ({ at: when, type: "answer", answer: pick("yes", "low", "no", "dont_know") }),
      )();
    });
    const lots = Array.from({ length: Math.floor(random() * 4) }, () => pick<EstimateInput["lots"][number]>({ quantityState: "known", quantity: amount() }, { quantityState: "present_unknown", quantity: null }, { quantityState: "absent", quantity: null }));
    return { events, lots, today: day + Math.floor(random() * 30) };
  }
  const deepFreeze = <T,>(value: T): T => {
    if (value && typeof value === "object") Object.values(Object.freeze(value)).forEach(deepFreeze);
    return value;
  };

  it("after any events: nothing below zero, unknown stays unknown, facts are not touched, same input same result", () => {
    for (let seed = 1; seed <= 1500; seed++) {
      const { events, lots, today } = anyEvents(seed);
      const input = deepFreeze({ events, lots, staple: { threshold: seed % 3 ? null : g(300), dimension: "mass" as const }, shoppingDays: events.filter((e) => e.type === "purchase").map((e) => e.at.slice(0, 10)), lastActivity: null, now: new Date(at(today)) });
      const r = estimateStaple(input);
      expect(estimateStaple(input), `seed ${seed}`).toEqual(r);
      for (const q of [r.recorded, r.estimate, r.suggestedQuantity]) if (q) expect(new D(q.value).gte(0), `seed ${seed}: ${q.value}`).toBe(true);
      if (r.runOut) expect(r.runOut.from <= r.runOut.date && r.runOut.date <= r.runOut.to && r.runOut.from >= on(today), `seed ${seed}`).toBe(true);
      if (r.confidence === "low") expect([r.estimate, r.runOut], `seed ${seed}`).toEqual([null, null]);
      if (lots.some((l) => l.quantityState === "present_unknown")) {
        expect([r.recorded, r.estimate, r.runOut], `seed ${seed}`).toEqual([null, null, null]);
        expect(r.restock === null || r.restock.reason === "low", `seed ${seed}`).toBe(true);
      }
    }
  });

  it("throwing some away never makes the rhythm faster", () => {
    const random = mulberry32(7);
    for (let i = 0; i < 300; i++) {
      const days = 2 + Math.floor(random() * 30);
      const thrown = new D(Math.floor(random() * 1000));
      const run = (discard: boolean) => {
        let s = applyToRhythm(emptyRhythm(), 0, { type: "purchase", quantity: new D(1000), pack: null, before: null, fromRestock: null });
        if (discard) s = applyToRhythm(s, 1, { type: "discarded", quantity: thrown, allAbsent: false });
        return applyToRhythm(s, days, { type: "finished", allAbsent: true }).rhythm.out;
      };
      expect(run(true)).toBeLessThanOrEqual(run(false));
    }
  });
});
