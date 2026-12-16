/**
 * Durations written explicitly in a step ("per 25 minuti", "25-30 minuti",
 * "2 ore e mezza", "un'ora"). Cook mode offers a timer only for these or for a
 * duration the user types (spec §16.1): nothing is guessed from the verb.
 */
export interface StepDuration {
  /** Seconds of the shortest bound: check early, extend if needed. */
  seconds: number;
  /** As written, normalized: "25–30 min", "2 h 30 min". */
  label: string;
}

const NUM = String.raw`(\d{1,3})`;
const WORD_NUMBERS: Record<string, number> = { un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, dieci: 10, venti: 20, trenta: 30 };

function label(minutesMin: number, minutesMax: number | null): string {
  const fmt = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);
  if (minutesMax !== null && minutesMax !== minutesMin) {
    return minutesMin >= 60 || minutesMax >= 60 ? `${fmt(minutesMin)}–${fmt(minutesMax)}` : `${minutesMin}–${minutesMax} min`;
  }
  return fmt(minutesMin);
}

export function stepDurations(text: string): StepDuration[] {
  const out: StepDuration[] = [];
  const t = text.toLowerCase().replace(/’/g, "'");
  const re = new RegExp(
    String.raw`(?:${NUM}(?:\s*[-–]\s*${NUM})?|(un'|un |una |mezz'|due |tre |quattro |cinque |dieci |venti |trenta ))\s*(minut[oi]|or[ae])(\s+e\s+mezz[ao])?`,
    "g",
  );
  for (const m of t.matchAll(re)) {
    const [, a, b, word, unit, half] = m;
    const perUnit = unit!.startsWith("or") ? 60 : 1;
    let min: number;
    let max: number | null = null;
    if (a) {
      min = Number(a);
      max = b ? Number(b) : null;
    } else if (word === "mezz'") {
      if (perUnit !== 60) continue;
      min = 0.5;
    } else {
      min = WORD_NUMBERS[word!.replace(/['\s]/g, "")] ?? NaN;
    }
    if (!Number.isFinite(min) || min <= 0) continue;
    const extra = half ? 0.5 : 0;
    const minutesMin = Math.round((min + extra) * perUnit);
    const minutesMax = max !== null ? Math.round((max + extra) * perUnit) : null;
    if (minutesMin <= 0 || minutesMin > 24 * 60) continue;
    out.push({ seconds: minutesMin * 60, label: label(minutesMin, minutesMax) });
  }
  return out;
}

/** Seconds left before an end instant; never negative. Rebuilt from the clock, not from ticks. */
export function remainingSeconds(endsAt: string, nowMs: number): number {
  return Math.max(0, Math.ceil((Date.parse(endsAt) - nowMs) / 1000));
}

export function formatClock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = totalSeconds % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  const ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
