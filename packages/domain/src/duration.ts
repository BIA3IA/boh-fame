/**
 * ISO-8601 durations as found in schema.org Recipe (prepTime, cookTime,
 * totalTime): "PT1H30M", "P0DT0H45M", "PT90M", "PT0.5H". Returns whole minutes
 * (rounded half up) or null when the text is missing, malformed or zero-length
 * in a way that means "not indicated". Years and months are refused: they are
 * not cooking times and would need a calendar to convert.
 */
const ISO_DURATION = /^P(?:(\d+(?:[.,]\d+)?)W)?(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/i;

/** Longest time a recipe phase may declare (7 days), same bound as the recipe contract. */
export const MAX_RECIPE_MINUTES = 10_080;

export function parseIsoDurationMinutes(input: unknown): number | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text === "" || text === "P" || /T$/i.test(text)) return null;
  const m = ISO_DURATION.exec(text);
  if (!m) return null;
  const n = (v: string | undefined) => (v === undefined ? 0 : Number(v.replace(",", ".")));
  const [, w, d, h, min, s] = m;
  if ([w, d, h, min, s].every((v) => v === undefined)) return null;
  const minutes = n(w) * 7 * 24 * 60 + n(d) * 24 * 60 + n(h) * 60 + n(min) + n(s) / 60;
  if (!Number.isFinite(minutes)) return null;
  const rounded = Math.round(minutes);
  if (rounded > MAX_RECIPE_MINUTES) return null;
  return rounded;
}

/** Minutes as a person says them: "25 minuti", "1 h 5 min", "16 h". */
export function minutesInWords(minutes: number): string {
  if (minutes < 60) return minutes === 1 ? "1 minuto" : `${minutes} minuti`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}
