/**
 * Time helpers for freshness (spec §11.7). Only Intl is used: no clock is read
 * here, the engine always receives `now` explicitly.
 */

export const DEFAULT_TIME_ZONE = "Europe/Rome";

function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Start of a calendar day in a time zone, as a UTC instant. A price known only
 * by its date is aged from here: the conservative choice (spec §11.7).
 */
export const zonedStartOfDay = (date: string, timeZone = DEFAULT_TIME_ZONE): Date => zonedHour(date, 0, timeZone);

/** What the clock on the wall says: that hour of that day in a time zone, also on the days the clocks change. */
export function zonedHour(date: string, hour: number, timeZone = DEFAULT_TIME_ZONE): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`Data non valida: ${date}`);
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour);
  let t = guess - zoneOffsetMs(guess, timeZone);
  const second = guess - zoneOffsetMs(t, timeZone);
  if (second !== t) t = second;
  return new Date(t);
}

/**
 * When the shopping of a day is done, for the dates of the offers: noon of that day, or `now`
 * for today, a day gone by or no day at all (docs/algoritmi/spesa.md §6.5).
 */
export const shoppingTime = (date: string | null | undefined, now: Date): Date => (date && date > zonedDate(now) ? zonedHour(date, 12) : now);

/** One formatter per time zone: building an Intl.DateTimeFormat costs far more than using it. */
const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** Calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function zonedDate(instant: Date, timeZone = DEFAULT_TIME_ZONE): string {
  let format = dateFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dateFormats.set(timeZone, format);
  }
  return format.format(instant);
}
