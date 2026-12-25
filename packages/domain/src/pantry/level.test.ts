import { describe, expect, it } from "vitest";
import { gammaCdf, normalCdf, shoppingRhythm, StapleLevel } from "./level.ts";
import { mulberry32 } from "./simulate.ts";

const plain = { pack: 1000, before: null, suggested: false, expiresOn: null } as const;

describe("the distributions of level.ts", () => {
  it("normal and gamma, against known values", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    // Shape 1 is the exponential; shape 3 at 2 is 1 − 5e⁻²; shape 1/2 at 1/2 is erf(√½).
    expect(gammaCdf(1, 1)).toBeCloseTo(1 - Math.exp(-1), 2);
    expect(gammaCdf(3, 2)).toBeCloseTo(1 - 5 * Math.exp(-2), 2);
    expect(gammaCdf(0.5, 0.5)).toBeCloseTo(0.6827, 2);
    expect(gammaCdf(2, 0)).toBe(0);
  });
});

describe("shoppingRhythm (frigo.md A.4)", () => {
  it("starts from a week, follows the pantry's own trips and ignores the holidays", () => {
    expect(shoppingRhythm([], 0)).toEqual({ gap: 7, next: 0 });
    expect(shoppingRhythm([0], 2)).toEqual({ gap: 7, next: 5 });
    // Five gaps of a week to start with, and one of four days.
    expect(shoppingRhythm([0, 4], 4).gap).toBeCloseTo(39 / 6, 9);
    expect(shoppingRhythm([0, 30], 30).gap).toBe(7);
    expect(shoppingRhythm([0, 7], 90).next).toBe(0);
    const often = Array.from({ length: 30 }, (_, i) => i * 3);
    expect(shoppingRhythm(often, 87).gap).toBeLessThan(4.5);
  });
});

describe("StapleLevel (frigo.md §5.3, A.4)", () => {
  /** Bought when it ends, always marked: `grams` a day. The household goes shopping every week. */
  const regular = (grams: number, count: number) => {
    const level = new StapleLevel();
    const lasts = Math.round(1000 / grams);
    for (let i = 0; i < count; i++) {
      level.bought(i * lasts, { ...plain, grams: 1000 });
      for (let d = 7; d < lasts; d += 7) level.notBought(i * lasts + d);
      level.finished((i + 1) * lasts);
    }
    level.bought(count * lasts, { ...plain, grams: 1000 });
    return { level, day: count * lasts };
  };

  it.each([200, 100, 50, 25])("finds a rhythm of %i g a day", (grams) => {
    const { level, day } = regular(grams, 6);
    const r = level.read(day);
    expect(r.confidence).not.toBe("low");
    expect(Math.abs(r.runOut!.days - 1000 / grams)).toBeLessThanOrEqual(1);
  });

  it("no sign of anybody for weeks: it may be a holiday, so it doesn't call a slow food fast", () => {
    const { level, day } = regular(50, 6);
    level.notBought(day + 7);
    const home = level.read(day + 14).level!;
    // Eleven days without a sign: less goes than in four days at home.
    expect(level.read(day + 18).level!).toBeGreaterThan(home - 4 * 50);
  });

  it("the level never grows by itself, and the date never comes closer by looking", () => {
    const { level, day } = regular(100, 4);
    let before = Infinity;
    for (let d = day; d < day + 15; d++) {
      const { level: now } = level.read(d);
      expect(now!).toBeLessThanOrEqual(before);
      before = now!;
      expect(level.read(d)).toEqual(level.read(d));
    }
  });

  it("throwing some away never makes it look faster", () => {
    const random = mulberry32(7);
    for (let i = 0; i < 60; i++) {
      const lasts = 4 + Math.floor(random() * 26);
      const thrown = Math.floor(random() * 900);
      const ends = (discard: boolean) => {
        const level = new StapleLevel();
        for (let c = 0; c < 3; c++) {
          level.bought(c * lasts, { ...plain, grams: 1000 });
          if (discard) level.discarded(c * lasts + 1, thrown, false);
          level.finished((c + 1) * lasts);
        }
        level.bought(3 * lasts, { ...plain, grams: 1000 });
        return level.read(3 * lasts).runOut?.days ?? Infinity;
      };
      expect(ends(true), `${thrown} g, ${lasts} days`).toBeGreaterThanOrEqual(ends(false));
    }
  });

  it("an answer moves the level: «Sì» up, «Sta finendo» down and to be bought", () => {
    const at = (answer: "yes" | "low" | null) => {
      const { level, day } = regular(100, 4);
      if (answer) level.answered(day + 8, answer);
      return { level: level.read(day + 8).level!, buy: level.restock(day + 8, [day]) };
    };
    expect(at("yes").level).toBeGreaterThan(at(null).level);
    expect(at("low").level).toBeLessThan(250);
    expect(at("low").buy).toMatchObject({ buy: true, certain: true });
  });

  it("an amount nobody knows: no level until a fact says it", () => {
    const { level, day } = regular(100, 4);
    level.unknown(day + 1);
    expect(level.read(day + 2)).toEqual({ confidence: "low", level: null, runOut: null });
    expect(level.restock(day + 2, []).buy).toBe(false);
    level.finished(day + 3);
    level.bought(day + 3, { ...plain, grams: 1000 });
    expect(level.read(day + 3).level).toBeCloseTo(1000);
  });
});
