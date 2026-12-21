import { MAX_RECIPE_MINUTES } from "../duration.ts";

/**
 * Durations written explicitly in a step ("per 25 minuti", "25-30 minuti", "10 min",
 * "2 ore e mezza", "un'ora"). Cook mode offers a timer only for those that are a wait
 * (`stepTimers`) or for a duration the user types (spec §16.1).
 */
export interface StepDuration {
  /** Seconds of the shortest bound: check early, extend if needed. */
  seconds: number;
  /** As written, normalized: "25–30 min", "2 h 30 min". */
  label: string;
}

interface Found extends StepDuration {
  /** Where the duration sits in the lower-cased text. */
  start: number;
  end: number;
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
  return findDurations(text).map(({ seconds, label }) => ({ seconds, label }));
}

function findDurations(text: string): Found[] {
  const out: Found[] = [];
  const t = text.toLowerCase().replace(/’/g, "'");
  const re = new RegExp(
    // «min», «h» and «10'» only after digits, and never in the middle of a word.
    String.raw`(?:${NUM}(?:\s*[-–]\s*${NUM})?|(un'|un |una |mezz'|due |tre |quattro |cinque |dieci |venti |trenta ))\s*(minut[oi]|min(?!\p{L})|or[ae]|h(?!\p{L})|'(?!\p{L}))(\s+e\s+mezz[ao])?`,
    "gu",
  );
  for (const m of t.matchAll(re)) {
    const [, a, b, word, unit, half] = m;
    if (!a && (unit === "min" || unit === "h" || unit === "'")) continue;
    const perUnit = unit!.startsWith("or") || unit === "h" ? 60 : 1;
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
    out.push({ seconds: minutesMin * 60, label: label(minutesMin, minutesMax), start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/*
 * Which durations are a wait (docs/decisions.md, «Il timer solo quando serve», 19/12/2026).
 * A word that says the food is on the heat, resting or waiting makes the duration a wait;
 * a hands-on action (tritate, impastate, montate…) does not, since you are not waiting for
 * anything. The verb nearest before the duration, in the same sentence, decides; if there is
 * none before, the nearest after. Gerunds («mescolando») only go along with the main verb.
 */
const WAIT = new RegExp(
  String.raw`^(?:(?:cuoc|cott|boll|sobboll|sbollent|less|rosol|soffrigg|tost|frigg|stuf|bras|scott|grigli|arrost|inforn|ripos|lievit|raffredd|intiepid|rassod|rapprend|marin|macer|ammoll|frigo|congelator|appass|imbiond|insapor|rinven|dorar|dorat|sfum|evapor|addens|restring|ridurr|riducet|scald|sciogl|caramell|gratin|lasci|attend|aspett|prosegu|vorr|occorr)\p{L}*|saltat\p{L}*|saltare|forno|grill|microonde|bagno|freezer|fiamma|fuoco|vapore|bagnomaria|dopo)$`,
  "u",
);
/** Hands-on actions, as an order or an infinitive; not gerunds, which go along with a wait. */
const ACTION =
  /^(?:trit|frull|impast|lavor|mescol|mont|sbatt|mix|tagli|batt|pel|grattugi|amalgam|incorpor|spennell|stend|spalm|sbucci|massaggi|schiacci|setacci|frust|sminuzz|affett|spremet|spremer)\p{L}*?(?:ate|ete|ite|are|ere|ire)(?:l[aeio]|ne)?$/u;
/** Which phase of the recipe a wait belongs to; the other words of WAIT («lasciate», «dopo») do not say. */
const REST = /^(?:(?:ripos|lievit|raffredd|intiepid|rassod|rapprend|marin|macer|ammoll|frigo|congelator|rinven)\p{L}*|bagno|freezer)$/u;
const NO_PHASE = /^(?:(?:lasci|attend|aspett|prosegu|vorr|occorr)\p{L}*|dopo)$/u;

/** Where food cooks, not that it is cooking: «dal forno», «a fuoco spento» are off the heat. */
const HEAT_PLACE = /^(?:forno|grill|microonde|fiamma|fuoco|vapore)$/;
const OFF_HEAT = /(?<!\p{L})(?:spegn|spent|dal(?:la|l')?\s*(?:forno|grill|microonde|fiamma|fuoco|vapore))/u;

type Phase = "cook" | "rest" | null;
/** The phase said by the word that makes the duration a wait; null when it does not say. */
const phaseOf = (word: string | undefined, segment: string): Phase => {
  if (word === undefined || cueOf(word) !== "wait" || NO_PHASE.test(word)) return null;
  if (REST.test(word)) return "rest";
  return HEAT_PLACE.test(word) && OFF_HEAT.test(segment) ? null : "cook";
};

/** «negli ultimi 5 minuti», «ogni 10 minuti», «a 5 minuti dalla fine»: part of another wait, not one. */
const NOT_A_WAIT_BEFORE = /(?:ultim[ie]|ogni)\s+(?:circa\s+)?$/;
const NOT_A_WAIT_AFTER = /^\s*(?:dalla fine|prima della fine|prima del termine)/;

type Cue = "wait" | "action" | null;
const cueOf = (word: string): Cue => (ACTION.test(word) ? "action" : WAIT.test(word) ? "wait" : null);

function words(segment: string): string[] {
  return segment.match(/[\p{L}']+/gu)?.map((w) => w.replace(/^.*'/, "")) ?? [];
}

/**
 * The durations of a step worth a timer: waits only («cuocete per 10 minuti», «lasciate
 * riposare 1 ora», «ci vorranno circa 15 minuti» after «cuocete»), never the length of an
 * action («tritate in 2 minuti», «impastate per 10 minuti») or a time that is not a wait
 * («pronto in 20 minuti», «negli ultimi 5 minuti»). A timer the user wants anyway is still
 * one tap away in cook mode (spec §16.1: explicit durations or typed by the user).
 */
export function stepTimers(text: string): StepDuration[] {
  return findWaits(text).map(({ seconds, label }) => ({ seconds, label }));
}

/**
 * Cooking and resting minutes as the steps say them: the waits of each phase, summed. Only
 * a proposal for the recipe form (steps may overlap, and a wait whose phase is unclear is left
 * out); null when the steps say nothing, never zero. Preparation is not a wait: no guess.
 */
export function minutesFromSteps(steps: readonly string[]): { cookMinutes: number | null; restMinutes: number | null } {
  const waits = steps.flatMap(findWaits);
  const sum = (phase: Phase) => {
    const own = waits.filter((w) => w.phase === phase);
    return own.length ? Math.min(MAX_RECIPE_MINUTES, own.reduce((m, w) => m + w.seconds / 60, 0)) : null;
  };
  return { cookMinutes: sum("cook"), restMinutes: sum("rest") };
}

function findWaits(text: string): Array<StepDuration & { phase: Phase }> {
  const t = text.toLowerCase().replace(/’/g, "'");
  // Sentence ends: «.», «!» or «?» before a capital letter or at the end, so «ca. 10 minuti»
  // stays one sentence.
  const stops = [...text.matchAll(/[.!?](?=\s+\p{Lu}|\s*$)/gu)].map((m) => m.index);
  const found = findDurations(text);
  const out: Array<StepDuration & { phase: Phase }> = [];
  let sentenceCue: { end: number; cue: Cue; phase: Phase } | null = null;
  found.forEach((d, i) => {
    const sentenceStart = Math.max(-1, ...stops.filter((s) => s < d.start)) + 1;
    const sentenceEnd = stops.find((s) => s >= d.end) ?? t.length;
    const prev = found[i - 1];
    const next = found[i + 1];
    const before = t.slice(Math.max(sentenceStart, prev?.end ?? 0), d.start);
    const after = t.slice(d.end, Math.min(sentenceEnd, next && next.start > d.end ? next.start : sentenceEnd));
    if (NOT_A_WAIT_BEFORE.test(before) || NOT_A_WAIT_AFTER.test(after)) return;
    const word = words(before).reverse().find(cueOf) ?? words(after).find(cueOf);
    let cue = word === undefined ? null : cueOf(word);
    let phase = phaseOf(word, `${before} ${after}`);
    // «Infornate per 20 minuti e poi altri 10 minuti»: a duration with no verb of its own
    // goes with the one before it in the same sentence.
    if (cue === null && sentenceCue && sentenceCue.end > sentenceStart) ({ cue, phase } = sentenceCue);
    sentenceCue = { end: d.end, cue, phase };
    if (cue === "wait") out.push({ seconds: d.seconds, label: d.label, phase });
  });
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
