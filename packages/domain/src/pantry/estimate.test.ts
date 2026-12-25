import type { Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { D } from "../decimal.ts";
import { dateOf, dayNumber, type EstimateInput, estimateStaple, type StapleEstimate, type StapleEvent } from "./estimate.ts";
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
  const level = (r: StapleEstimate) => Number(r.estimate!.value);
  const near = (value: number, target: number, by: number) => expect(Math.abs(value - target), `${value}, not about ${target}`).toBeLessThanOrEqual(by);

  it("without anything that says how fast it goes, only what is recorded", () => {
    const r = estimate([bought(0), cooked(2, 200)], 4, known(800));
    expect(r).toMatchObject({ recorded: g(800), estimate: null, runOut: null, confidence: "low", restock: null, suggestedQuantity: g(1000) });
  });

  it("what is recorded less what goes outside recipes; the rhythm comes from the cycles", () => {
    // Four cycles, each with 400 g in recorded recipes: 60 g a day outside them.
    const events = Array.from({ length: 4 }, (_, i) => [bought(i * 10), cooked(i * 10 + 5, 400), finished((i + 1) * 10)]).flat();
    const r = estimate([...events, bought(40), cooked(42, 100)], 44, known(900));
    expect(r.recorded).toEqual(g(900));
    // 1000 − 100 − 60 × 4
    near(level(r), 660, 60);
    expect(r.estimate!.unit).toBe("g");
  });

  it("the end is where the chances reach a half, inside its window", () => {
    const r = estimate([...cycles(5), bought(50)], 52, known(1000));
    expect(r.confidence).toBe("medium");
    near(dayNumber(r.runOut!.date), START + 59, 1);
    expect(r.runOut!.from < r.runOut!.date && r.runOut!.date < r.runOut!.to).toBe(true);
    // At the shop, and the next trip is after it ends: worth buying, by estimate.
    expect(estimate([...cycles(5), bought(50)], 54, known(1000), { makingList: true }).restock).toEqual({ reason: "estimate", certain: false });
    expect(estimate([...cycles(5), bought(50)], 50, known(1000), { makingList: true }).restock).toBeNull();
  });

  it("a suggested purchase lasts two shopping trips, and never more than the food keeps", () => {
    const fast = Array.from({ length: 6 }, (_, i) => [bought(i * 4), finished((i + 1) * 4)]).flat();
    // 250 g a day for fourteen days, and nothing at home.
    near(Number(estimate(fast, 24, ABSENT).suggestedQuantity!.value), 3500, 500);
    const useBy = (day: number) => bought(day, { useBy: on(day + 5) });
    const fresh = Array.from({ length: 6 }, (_, i) => [useBy(i * 4), finished((i + 1) * 4)]).flat();
    expect(estimate(fresh, 24, ABSENT).suggestedQuantity).toEqual(g(1000));
  });

  it("confidence: low without cycles, medium after one, high when the end is precise, lost after a month of silence", () => {
    expect(estimate([bought(0)], 2, known(1000)).confidence).toBe("low");
    expect(estimate([...cycles(1), bought(10)], 12, known(1000)).confidence).toBe("medium");
    // Forty days a package, a trip every week: a few days either way are little.
    const slow = Array.from({ length: 6 }, (_, i) => [bought(i * 40), finished((i + 1) * 40)]).flat();
    const weekly = Array.from({ length: 39 }, (_, i) => on(i * 7));
    expect(estimate([...slow, bought(240)], 270, known(1000), { shoppingDays: weekly }).confidence).toBe("high");
    expect(estimate([...cycles(5), bought(50)], 52, known(1000), { lastActivity: on(20) })).toMatchObject({ confidence: "low", estimate: null, runOut: null, restock: null, question: null });
  });

  it("a shopping trip without it says there was probably some left", () => {
    const events = [...cycles(4), bought(40)];
    const without = estimate(events, 50, known(1000), { shoppingDays: [40].map(on) });
    const skipped = estimate(events, 50, known(1000), { shoppingDays: [40, 49].map(on) });
    expect(level(skipped)).toBeGreaterThan(level(without));
    // A day on which it was bought is not one of those, and those to come say nothing yet.
    expect(estimate(events, 50, known(1000), { shoppingDays: [40, 60].map(on) })).toEqual(without);
  });

  it("finished is a fact; «sta finendo» goes back to buy, and the next purchase takes it away", () => {
    expect(estimate(cycles(1), 10, ABSENT)).toMatchObject({ confidence: "fact", estimate: null, runOut: null, restock: { reason: "finished", certain: true }, question: null });
    const low: StapleEvent = { at: at(3), type: "answer", answer: "low" };
    expect(estimate([bought(0), low], 3, known(1000))).toMatchObject({ restock: { reason: "low", certain: true }, question: null });
    expect(estimate([bought(0), low, bought(3)], 3, known(2000)).restock?.reason).not.toBe("low");
    // Also when nobody knows how much was bought.
    expect(estimate([low], 3, known(1000)).restock).toEqual({ reason: "low", certain: true });
  });

  it("under the threshold: from what is recorded it is certain, from the estimate it is not", () => {
    const staple = { threshold: g(300), dimension: "mass" as const };
    expect(estimate([bought(0), cooked(1, 800)], 1, known(200), { staple }).restock).toEqual({ reason: "threshold", certain: true });
    expect(estimate([...cycles(5), bought(50)], 59, known(1000), { staple }).restock).toEqual({ reason: "threshold", certain: false });
    expect(estimate([bought(0)], 1, known(1000), { staple }).restock).toBeNull();
  });

  it("asks only close to the next shopping trip, and not again after a «Sì»", () => {
    const events = [...cycles(3), bought(30)];
    const shoppingDays = [0, 10, 20, 30].map(on);
    const ask = (day: number, more: StapleEvent[] = []) => estimate([...events, ...more], day, known(1000), { shoppingDays, makingList: day === 38 }).question;
    expect(ask(33)).toBeNull();
    expect(ask(38)).toMatchObject({ kind: "borderline" });
    expect(ask(38, [{ at: at(37), type: "answer", answer: "yes" }])).toBeNull();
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
    const events = [...cycles(5), bought(50), suggested(57), suggested(64)];
    // 3 kg in, 100 g a day for 16 days.
    near(level(estimate(events, 66, known(3000))), 1400, 200);
  });

  it("«Prima ne avevi?»: «Finito» empties what was there, «Ancora un po'» does not", () => {
    const again = (before: "finished" | "some") => level(estimate([...cycles(4), bought(40), bought(48, { before, fromRestock: "estimate" })], 48, known(2000)));
    expect(again("finished")).toBe(1000);
    expect(again("some")).toBeGreaterThan(1100);
  });

  it("two rows of one purchase, both with the answer: it counts once and no package is lost", () => {
    const rows = (...before: Array<"finished" | null>) => level(estimate([...cycles(3), bought(30), ...before.map((b) => bought(41, { before: b }))], 41, known(3000)));
    for (const before of [["finished", "finished"], [null, "finished"], ["finished", null], [null, null]] as const) expect(rows(...before)).toBe(2000);
  });

  it("changing package does not change the rhythm: it is in grams", () => {
    const big = estimate([...cycles(5), bought(50, { quantity: g(2000), packageQuantity: g(2000) })], 52, known(2000));
    near(level(big), 1800, 60);
    near(dayNumber(big.runOut!.date), START + 69, 2);
  });

  it("after its use-by date it is no longer food at home, also when nobody threw it away", () => {
    const fresh = [...cycles(4), bought(40, { useBy: on(45) })];
    expect(estimate(fresh, 44, known(1000)).estimate).not.toBeNull();
    expect(estimate(fresh, 46, known(1000))).toMatchObject({ recorded: g(1000), estimate: null, runOut: null, restock: { reason: "estimate", certain: false } });
  });

  it("two facts of the same day are one", () => {
    const again = estimate([...cycles(1), { at: at(10), type: "answer", answer: "no" }, bought(10)], 12, known(1000));
    expect(again).toEqual(estimate([...cycles(1), bought(10)], 12, known(1000)));
  });

  it("something that is never used does not end", () => {
    const kept: StapleEvent[] = [bought(0), ...[30, 60, 90].map((d): StapleEvent => ({ at: at(d), type: "correction", level: g(1000) }))];
    const r = estimate(kept, 91, known(1000));
    expect(level(r)).toBeGreaterThan(950);
    expect(r.restock).toBeNull();
  });

  it("days are those of the pantry's time zone, also when the clocks change", () => {
    // 23:30 UTC is already the 30th in Italy.
    const events = (end: string): StapleEvent[] => [{ ...bought(0), at: "2026-10-20T10:00:00Z" }, { at: end, type: "finished", allAbsent: true }, { ...bought(0), at: "2026-10-30T10:00:00Z" }];
    const run = (end: string) => estimate(events(end), 0, known(1000), { now: new Date("2026-11-02T10:00:00Z"), lastActivity: "2026-10-30" });
    expect(run("2026-10-29T23:30:00Z")).toEqual(run("2026-10-30T09:00:00Z"));
    expect(run("2026-10-29T22:30:00Z")).not.toEqual(run("2026-10-30T09:00:00Z"));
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
        () => ({ at: when, type: "purchase", quantity: pick(null, amount()), packageQuantity: pick(null, g(500)), before: pick(null, "finished", "some"), fromRestock: pick(null, "fact", "estimate"), useBy: pick(null, null, on(day + Math.floor(random() * 20) - 2)) }),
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
    for (let seed = 1; seed <= 800; seed++) {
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
      if (r.question) expect(r.question.score > 0 && Number.isFinite(r.question.score), `seed ${seed}`).toBe(true);
    }
  });
});
