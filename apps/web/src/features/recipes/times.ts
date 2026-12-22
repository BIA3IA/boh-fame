import { deriveTotalMinutes } from "@boh/domain";

/** The phases of a recipe, in the order they are written. */
export const PHASES = ["prep", "cook", "rest"] as const;
export type Phase = (typeof PHASES)[number];
export type Minutes = Record<Phase | "total", string>;

/** An empty field is unknown, never zero (spec §7.5). */
export const minutesOf = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.min(10_080, Math.round(Number(v)))));

export interface TimesState {
  minutes: Minutes;
  /**
   * The phases the person said make up the total («Sì, 25 min»). The total is their sum as long as
   * these, and only these, are written: one more or one less, and it has to be asked again.
   */
  summed: readonly Phase[] | null;
}

const written = (m: Minutes) => PHASES.filter((p) => m[p] !== "");
const same = (a: readonly Phase[], b: readonly Phase[]) => a.length === b.length && a.every((p) => b.includes(p));
const sum = (m: Minutes, phases: readonly Phase[]) => phases.reduce((s, p) => s + (minutesOf(m[p]) ?? 0), 0);

/** The total as it will be saved: written by hand, or the sum the person agreed to. Otherwise unknown. */
export function totalOf({ minutes, summed }: TimesState): { totalMinutes: number | null; totalIsDerived: boolean } {
  const total = minutesOf(minutes.total);
  const agreed = summed !== null && same(written(minutes), summed);
  const derived = deriveTotalMinutes({ prepMinutes: minutesOf(minutes.prep), cookMinutes: minutesOf(minutes.cook), restMinutes: minutesOf(minutes.rest), totalMinutes: total }, agreed);
  // With a phase left unknown the sum is only what the person said it is: a total of theirs, not a worked out one.
  if (derived.totalMinutes === null && agreed) return { totalMinutes: sum(minutes, summed), totalIsDerived: false };
  return derived;
}

/**
 * «In tutto fanno 25 minuti?»: the sum to propose while the total is unknown, or null. It makes
 * sense with the preparation and at least another phase; it is only a question, as phases can overlap.
 */
export function proposedTotal(t: TimesState): { minutes: number; phases: Phase[] } | null {
  if (totalOf(t).totalMinutes !== null) return null;
  const phases = written(t.minutes);
  const total = sum(t.minutes, phases);
  return phases.includes("prep") && phases.length > 1 && total > 0 && total <= 10_080 ? { minutes: total, phases } : null;
}

const text = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

/** The times of a saved recipe or a draft, back in the form. */
export function timesState(t: { prepMinutes: number | null; cookMinutes: number | null; restMinutes: number | null; totalMinutes: number | null; totalIsDerived: boolean }): TimesState {
  const minutes = { prep: text(t.prepMinutes), cook: text(t.cookMinutes), rest: text(t.restMinutes), total: "" };
  const summed: TimesState = { minutes, summed: PHASES };
  // A total worked out keeps following its phases; one that is not their sum stays as it was saved.
  if (t.totalIsDerived && totalOf(summed).totalMinutes === t.totalMinutes) return summed;
  return { minutes: { ...minutes, total: text(t.totalMinutes) }, summed: null };
}
