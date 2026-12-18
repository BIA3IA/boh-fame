import type { Occasion, RecommendationReason } from "@boh/contracts";
import { seededDraw, seededUnit } from "./surprise.ts";
import { SURPRISE_RECENT_DAYS, SURPRISE_WEIGHTS, surpriseWeight, tasteReason, type TasteProfile } from "./taste.ts";

/**
 * The home's picks of the day (docs/decisions.md «La ricetta di oggi»): a score from the time of
 * year (occasions near, produce in or out of season) and, for an account, the same taste weights
 * as Sorprendimi; then a seeded weighted draw among the best, with variety by category. Pure and
 * deterministic: the caller passes the day in Rome and the seed.
 */

export interface RecommendCandidate {
  id: string;
  /** Main category, for variety among the picks. */
  category: string | null;
  occasions: readonly Occasion[];
  /**
   * The season (months 1–12) of each required ingredient that has one. Ingredients without
   * seasonality data are left out: unknown stays neutral.
   */
  produce: ReadonlyArray<{ months: readonly number[] }>;
}

/** Starting weights, multiplied with the taste weights (docs/decisions.md). */
export const TODAY_WEIGHTS = {
  /** A feast near: Natale, Capodanno, Pasqua, Halloween, San Valentino. */
  feast: 3,
  /** April to September, a long window: a nudge, not a takeover. */
  picnic: 1.5,
  /** Some required produce is in season and none is clearly out. */
  inSeason: 1.5,
  /** Some required produce is clearly out of season (not even the month before or after). */
  outOfSeason: 0.35,
} as const;

/** The draw happens among the best `count × POOL_FACTOR`, so the picks change from day to day. */
export const TODAY_POOL_FACTOR = 2;

/**
 * The recipe of the day, the first pick, is drawn among fewer: the best six. Among eighteen, three
 * Christmas recipes in a catalogue of neutral ones would lead about one day in three; among six,
 * three days in four.
 */
export const TODAY_FIRST_POOL = 6;

/** Easter Sunday in the Gregorian calendar (anonymous algorithm, Meeus/Jones/Butcher). */
export function easterSunday(year: number): { month: number; day: number } {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return { month: Math.floor(n / 31), day: (n % 31) + 1 };
}

function parseDay(day: string): { year: number; month: number; date: number; ms: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new Error(`Giorno non valido: ${day}`);
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return { year, month, date, ms: Date.UTC(year, month - 1, date) };
}

export interface ActiveOccasion {
  occasion: Occasion;
  weight: number;
  reason: string;
}

/**
 * Occasions near on `day` (YYYY-MM-DD in Rome), the most specific first: on 28 December
 * Capodanno comes before Natale. Windows in docs/decisions.md.
 */
export function occasionsOn(day: string): ActiveOccasion[] {
  const { year, month, date, ms } = parseDay(day);
  const easter = easterSunday(year);
  const easterMs = Date.UTC(year, easter.month - 1, easter.day);
  const out: ActiveOccasion[] = [];
  if ((month === 12 && date >= 26) || (month === 1 && date === 1)) out.push({ occasion: "capodanno", weight: TODAY_WEIGHTS.feast, reason: "Per Capodanno" });
  if (month === 2 && date >= 7 && date <= 14) out.push({ occasion: "san_valentino", weight: TODAY_WEIGHTS.feast, reason: "Per San Valentino" });
  if (month === 10 && date >= 20) out.push({ occasion: "halloween", weight: TODAY_WEIGHTS.feast, reason: "Per Halloween" });
  // From two weeks before Easter Sunday to Easter Monday.
  if (ms >= easterMs - 14 * 86_400_000 && ms <= easterMs + 86_400_000) out.push({ occasion: "pasqua", weight: TODAY_WEIGHTS.feast, reason: "Per Pasqua" });
  if (month === 12 || (month === 1 && date <= 6)) out.push({ occasion: "natale", weight: TODAY_WEIGHTS.feast, reason: "Per Natale" });
  if (month >= 4 && month <= 9) out.push({ occasion: "picnic", weight: TODAY_WEIGHTS.picnic, reason: "Per un picnic" });
  return out;
}

export type SeasonVerdict = "in" | "near" | "out";

/** Where `month` falls for produce in season in `months`: in, the month before or after, or clearly out. */
export function seasonOf(months: readonly number[], month: number): SeasonVerdict {
  if (months.includes(month)) return "in";
  const before = month === 1 ? 12 : month - 1;
  const after = month === 12 ? 1 : month + 1;
  return months.includes(before) || months.includes(after) ? "near" : "out";
}

/**
 * A recipe's season on `month`: out if any required produce is clearly out of season, in if some
 * is in season, otherwise unknown (no data, or only the months around the season).
 */
export function recipeSeason(produce: RecommendCandidate["produce"], month: number): "in" | "out" | "unknown" {
  const verdicts = produce.filter((p) => p.months.length > 0).map((p) => seasonOf(p.months, month));
  if (verdicts.includes("out")) return "out";
  return verdicts.includes("in") ? "in" : "unknown";
}

export interface Scored<T> {
  candidate: T;
  /** 0 means never («non rifarei»). */
  weight: number;
  reason: RecommendationReason | null;
}

/**
 * The weight of a candidate today and its one reason: the factor that pushed it up the most
 * (a feast ×3, liked ×2.5, favourite ×1.8, in season or picnic ×1.5), then, for an account,
 * «Qualcosa di diverso da ieri». Null when nothing pushed it.
 */
export function scoreForToday<T extends RecommendCandidate>(c: T, day: string, taste: TasteProfile | null): Scored<T> {
  const { month } = parseDay(day);
  const taken = taste ? surpriseWeight(c, taste) : 1;
  if (taken === 0) return { candidate: c, weight: 0, reason: null };

  const reasons: Array<{ strength: number; reason: RecommendationReason }> = [];
  let weight = taken;

  const feast = occasionsOn(day).find((o) => c.occasions.includes(o.occasion));
  if (feast) {
    weight *= feast.weight;
    reasons.push({ strength: feast.weight, reason: { kind: "occasion", text: feast.reason } });
  }

  const season = recipeSeason(c.produce, month);
  if (season === "in") {
    weight *= TODAY_WEIGHTS.inSeason;
    reasons.push({ strength: TODAY_WEIGHTS.inSeason, reason: { kind: "season", text: "Di stagione" } });
  } else if (season === "out") weight *= TODAY_WEIGHTS.outOfSeason;

  if (taste) {
    const personal = tasteReason(c, taste);
    if (personal) {
      const days = taste.lastCooked.get(c.id);
      const justCooked = days !== undefined && days <= SURPRISE_RECENT_DAYS;
      const fb = taste.feedback.get(c.id);
      // Variety ("diverso da ieri") holds the others back rather than pushing this one: it
      // only speaks when nothing else does.
      const strength = justCooked ? 1 : fb === "again" ? SURPRISE_WEIGHTS.again : taste.favorites.has(c.id) ? SURPRISE_WEIGHTS.favorite : 1;
      reasons.push({ strength, reason: { kind: "taste", text: personal.text } });
    }
  }

  // The strongest factor speaks; on a tie the first pushed wins (occasion, season, taste).
  let best: { strength: number; reason: RecommendationReason } | null = null;
  for (const r of reasons) if (!best || r.strength > best.strength) best = r;
  return { candidate: c, weight, reason: best?.reason ?? null };
}

/**
 * `count` picks for `day`: candidates scored and ordered (equal scores by a seeded tie-break, so
 * the neutral ones change every day). The first pick, the recipe of the day, is a seeded weighted
 * draw among the best TODAY_FIRST_POOL; the others among the best `count × TODAY_POOL_FACTOR`,
 * with one per category first (the first pick's included). The seed is the day, plus the account
 * for a personal ranking: the same page all day, until the data changes.
 */
export function picksForToday<T extends RecommendCandidate>(candidates: readonly T[], day: string, seed: string, count: number, taste: TasteProfile | null): Array<Scored<T>> {
  if (count <= 0) return [];
  const scored = candidates.map((c) => scoreForToday(c, day, taste)).filter((s) => s.weight > 0);
  if (scored.length === 0) return [];
  const tie = new Map(scored.map((s) => [s.candidate.id, seededUnit(`${seed}:${s.candidate.id}`)]));
  scored.sort((a, b) => b.weight - a.weight || tie.get(a.candidate.id)! - tie.get(b.candidate.id)! || (a.candidate.id < b.candidate.id ? -1 : 1));
  const byId = new Map(scored.map((s) => [s.candidate.id, s]));
  const weightOf = (c: T) => byId.get(c.id)!.weight;
  const ranked = scored.map((s) => s.candidate);
  const [first] = seededDraw(ranked.slice(0, TODAY_FIRST_POOL), 1, `${seed}:first`, weightOf);
  const pool = ranked.slice(0, Math.max(count * TODAY_POOL_FACTOR, TODAY_FIRST_POOL)).filter((c) => c !== first);
  const rest = seededDraw(pool, count - 1, seed, weightOf, [first!]);
  return [first!, ...rest].map((c) => byId.get(c.id)!);
}
