import { CALENDAR_LIMITS, MEAL_SLOTS, type MealSlot } from "@boh/contracts";

/**
 * The calendar's pure rules (docs/algoritmi/calendario.md §3.2, §4.4, §11): days as
 * plain dates in Rome, the window in which meals are written, and the order of the
 * meals inside a place. No React, ORM or HTTP here.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds of the UTC midnight of a plain date; null when it is not a real day. */
function utcOf(iso: string): number | null {
  const m = ISO_DATE.exec(iso);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? t : null;
}

function isoOf(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

function must(iso: string): number {
  const t = utcOf(iso);
  if (t === null) throw new RangeError(`Not a date: ${iso}`);
  return t;
}

export const isIsoDate = (iso: string): boolean => utcOf(iso) !== null;

/**
 * The day `n` days after `iso` (before, when negative). Plain dates have no hours, so a
 * change of daylight saving time never moves a day: 29/3 + 1 is 30/3 in Rome as everywhere.
 */
export const addDays = (iso: string, n: number): string => isoOf(must(iso) + n * DAY_MS);

/** Whole days from `a` to `b` (negative when `b` comes first). */
export const daysBetween = (a: string, b: string): number => Math.round((must(b) - must(a)) / DAY_MS);

/** 0 for Monday … 6 for Sunday: an Italian week starts on Monday. */
export const weekdayIndex = (iso: string): number => (new Date(must(iso)).getUTCDay() + 6) % 7;

/** The Monday of the week that holds `iso`. */
export const mondayOf = (iso: string): string => addDays(iso, -weekdayIndex(iso));

/** Every day from `from` to `to`, both included. */
export function daysFrom(from: string, to: string): string[] {
  const n = daysBetween(from, to);
  return Array.from({ length: n + 1 }, (_, i) => addDays(from, i));
}

/** The days in which meals are written (§11): from 14 days ago to 180 ahead of today in Rome. */
export function writeWindow(today: string): { from: string; to: string } {
  return { from: addDays(today, -CALENDAR_LIMITS.writeDaysBack), to: addDays(today, CALENDAR_LIMITS.writeDaysAhead) };
}

export function inWriteWindow(date: string, today: string): boolean {
  const w = writeWindow(today);
  return date >= w.from && date <= w.to;
}

/** «Ho cucinato» on a meal (calendario.md §9.1): from 7 days ago to tomorrow, for who cooks the evening before. */
export function cookingOpenOn(date: string, today: string): boolean {
  return date >= addDays(today, -CALENDAR_LIMITS.cookDaysBack) && date <= addDays(today, CALENDAR_LIMITS.cookDaysAhead);
}

/** «L'hai cucinato?» and «saltato» (§9.3): the past days of that window; «No» also for today. */
export function skippingOpenOn(date: string, today: string): boolean {
  return cookingOpenOn(date, today) && date <= today;
}

/** A read covers at least one day and at most 42, in order. */
export function readRangeProblem(from: string, to: string): "order" | "too_long" | null {
  if (to < from) return "order";
  return daysBetween(from, to) + 1 > CALENDAR_LIMITS.readDays ? "too_long" : null;
}

export const slotIndex = (slot: MealSlot): number => MEAL_SLOTS.indexOf(slot);

/** Breakfast first, dessert last, then the order inside the place. */
export function compareMeals(a: { date: string; slot: MealSlot; position: number }, b: { date: string; slot: MealSlot; position: number }): number {
  return a.date.localeCompare(b.date) || slotIndex(a.slot) - slotIndex(b.slot) || a.position - b.position;
}

export const slotHasRoom = (liveMeals: number): boolean => liveMeals < CALENDAR_LIMITS.mealsPerSlot;

/**
 * The positions of a place after `incoming` goes in at `at` (the end when null or past it),
 * for the meals already there in their current order. Positions come out 0, 1, 2… with no
 * holes, so a deleted meal never leaves a gap that would push a fourth past position 2.
 */
export function placeInSlot<T extends string>(current: readonly T[], incoming: T | null, at: number | null = null): Map<T, number> {
  const order = current.filter((id) => id !== incoming);
  if (incoming !== null) order.splice(at === null ? order.length : Math.max(0, Math.min(at, order.length)), 0, incoming);
  return new Map(order.map((id, i) => [id, i]));
}

/** A house member as the table of a day sees them: the days in Rome they joined and, if so, left. */
export interface TableMember {
  joinedOn: string;
  /** The day they left or were removed; null while they are in the house. */
  leftOn: string | null;
}

/**
 * At the table of a house meal by default (calendario.md §6, A.1): who had joined by the meal's
 * day and had not left before it. Someone who joins is at the table from the day they join, not
 * before; someone who leaves stays at the tables up to the day they leave, not after. Absences
 * («Non ci sono») and guests are in table.ts.
 */
export const atTableOn = (m: TableMember, date: string): boolean => m.joinedOn <= date && (m.leftOn === null || date <= m.leftOn);

export const tableSizeOn = (members: readonly TableMember[], date: string): number => members.filter((m) => atTableOn(m, date)).length;

/** A meal's comments are written until 7 days after its day, then only read (calendario.md §7.2). */
export const commentsOpenOn = (mealDate: string, today: string): boolean => daysBetween(mealDate, today) <= CALENDAR_LIMITS.commentDaysAfter;

/** «Nuovi» counts the meals from this day on (§7.6): an old meal doesn't keep the counter lit. */
export const unreadFloor = (today: string): string => addDays(today, -CALENDAR_LIMITS.unreadDaysBack);

/** One comment as «nuovi» sees it: who wrote it (or moved the meal), when, and the reader's marks. */
export interface CommentForUnread {
  /** The member who wrote it or, for a line of the system, did what it says; null if their account is gone. */
  byMemberId: string | null;
  createdAt: Date;
  /** Deleted by who wrote it, or taken away by who manages: neither is news. */
  live: boolean;
}

/**
 * New for a reader (§7.6, A.8): written by someone else, live, after the last time the reader
 * opened these comments, and never before the reader joined the house (for the meals of before).
 * Edits don't make a comment new: only its creation counts. Only for meals from 7 days ago on.
 */
export function isUnread(c: CommentForUnread, reader: { memberId: string; joinedAt: Date; seenAt: Date | null }, mealDate: string, today: string): boolean {
  if (!c.live || c.byMemberId === reader.memberId || mealDate < unreadFloor(today)) return false;
  const since = reader.seenAt && reader.seenAt > reader.joinedAt ? reader.seenAt : reader.joinedAt;
  return c.createdAt > since;
}
