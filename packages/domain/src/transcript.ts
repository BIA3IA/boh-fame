import type { DraftRecipeInput, IngredientLineInput, StepInput, TranscriptField } from "@boh/contracts";
import { normalizeIngredientName } from "./ingredient-line.ts";
import { parseIngredientsText } from "./recipe-text.ts";
import { parseYield } from "./scaling.ts";

/**
 * Reading of the words said in a recipe video, transcribed by whisper.cpp
 * (docs/algoritmi/import.md §7.2–7.3). Pure, like caption.ts: no network, no model.
 *
 * A transcript is a listening, and it can get a digit wrong. So it only proposes:
 * the merge below fills the fields the caption left empty, never overwrites one,
 * and the caller marks everything it took as heard, not confirmed.
 */

export interface ParsedTranscript {
  /** Ingredient lines in the form's text format, one per line. */
  ingredientLines: string[];
  /** One step per sentence after the ingredient list, in order. */
  steps: string[];
  /** "2 persone", only from «per N persone». */
  yieldRaw: string | null;
  /** Only from a sentence about the whole recipe («pronta in 20 minuti»), never from a cooking step. */
  totalMinutes: number | null;
  /** «Un consiglio…», «se non avete… va bene anche…»: notes, never ingredients. */
  tips: string[];
}

const TRANSCRIPT_MAX_CHARS = 20_000;
const MAX_LINES = 40;
const MAX_STEPS = 40;

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

/** Lines between brackets: «[Musica]», «(applausi)», «♪». The small model writes them over music. */
const BRACKETED = /\[[^\]\n]{0,60}\]|\([^)\n]{0,40}\)|[♪♫♬]+/gu;

/**
 * Sentences whisper makes up over silence, from its training subtitles. A closed list:
 * the best known for Italian is the Amara.org credit.
 */
const HALLUCINATIONS = [
  /\bsottotitoli\s+(?:creati|e\s+revisione|a\s+cura|realizzati|di)\b/iu,
  /\bamara\.org\b/iu,
  /\bqtss\b/iu,
];

/** Greetings and calls to follow, dropped as whole sentences (closed list). */
const CLOSERS =
  /^(?:se\s+(?:vi|ti)\s+(?:è|e'|e)\s+piaciut[oaie]|seguit[ei]mi|seguimi|seguite(?:ci)?\b|iscrivetevi|iscrivete|iscriviti|lasciate(?:mi)?\s+un\s+like|lascia(?:mi)?\s+un\s+like|mettete\s+(?:un\s+)?(?:mi\s+piace|like)|metti\s+(?:un\s+)?(?:mi\s+piace|like)|condividete|condividi\b|salvate\s+(?:questo|il)\s+video|salva\s+(?:questo|il)\s+video|alla\s+prossima|ci\s+vediamo|grazie\s+(?:per\s+la\s+visione|per\s+aver\s+guardato|a\s+tutti)|fatemi\s+sapere|scrivetemi|buon\s+appetito)\b/iu;

/** A greeting at the start of a sentence is cut, the rest kept («Ciao a tutti, oggi… per due persone»). */
const GREETING_PREFIX = /^(?:ciao\s+(?:a\s+tutti|ragazzi|amici|ragazze)|ciao|bentornat[ie]|benvenut[ie]|eccoci(?:\s+qua)?|buongiorno(?:\s+a\s+tutti)?|buonasera(?:\s+a\s+tutti)?)\b[\s,!.]*/iu;

const TIP = /^(?:un\s+(?:piccolo\s+)?consiglio|consiglio|il\s+mio\s+consiglio|se\s+non\s+(?:avete|hai|trovate|trovi)|in\s+alternativa|potete\s+anche|potete\s+usare|se\s+volete|se\s+preferite)\b|\bva\s+bene\s+anche\b/iu;

/** The transcript as kept in the draft: no bracketed noise, no invented credits, one space between words. */
export function cleanTranscript(raw: string): string {
  const text = raw.normalize("NFC").replace(/\r\n?/g, "\n").slice(0, TRANSCRIPT_MAX_CHARS * 2);
  const sentences = splitSentences(text.replace(BRACKETED, " "))
    .filter((s) => !HALLUCINATIONS.some((re) => re.test(s)))
    .filter((s) => /\p{L}/u.test(s));
  return sentences.join(" ").replace(/\s+/g, " ").trim().slice(0, TRANSCRIPT_MAX_CHARS);
}

function splitSentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?…])\s+/u)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** The first sentences heard, for «È questo video?». */
export function transcriptPreview(text: string, max = 220): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/u, "")}…`;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const SMALL_NUMBERS: Record<string, number> = {
  una: 1,
  un: 1,
  uno: 1,
  due: 2,
  tre: 3,
  quattro: 4,
  cinque: 5,
  sei: 6,
  sette: 7,
  otto: 8,
  nove: 9,
  dieci: 10,
  undici: 11,
  dodici: 12,
  quindici: 15,
  venti: 20,
  venticinque: 25,
  trenta: 30,
  quaranta: 40,
  quarantacinque: 45,
  cinquanta: 50,
  sessanta: 60,
  novanta: 90,
  cento: 100,
  centoventi: 120,
  duecento: 200,
  duecentocinquanta: 250,
  trecento: 300,
  quattrocento: 400,
  cinquecento: 500,
  mille: 1000,
};
const NUMBER_WORD = Object.keys(SMALL_NUMBERS)
  .sort((a, b) => b.length - a.length)
  .join("|");

function readNumber(token: string): number | null {
  if (/^\d{1,4}$/.test(token)) return Number.parseInt(token, 10);
  return SMALL_NUMBERS[token.toLowerCase()] ?? null;
}

const SERVINGS = new RegExp(String.raw`\bper\s+(\d{1,2}|${NUMBER_WORD})\s+(?:persone|persona|porzioni|porzione)\b`, "iu");
const TOTAL_TIME = new RegExp(
  String.raw`\b(?:pront[oaie]|si\s+prepar(?:a|ano)|la\s+(?:prepariamo|facciamo)|li\s+(?:prepariamo|facciamo)|tutto|in\s+tavola|ricetta)\s+in\s+(?:soli\s+|circa\s+|appena\s+|meno\s+di\s+)?(?:(\d{1,3}|${NUMBER_WORD})\s+minuti|(mezz'ora|mezzora|un'ora|un\s+quarto\s+d'ora))\b`,
  "iu",
);

/** Where the list starts: «vi servono», «ci servono», «occorrono», «gli ingredienti sono»… */
const LIST_START =
  /\b(?:(?:vi|ci|ti|mi)\s+(?:servono|serviranno|serve|occorrono|occorre|vogliono)|servono|occorrono|ci\s+vogliono|gli\s+ingredienti\s+sono|ingredienti\s*:|useremo|utilizzeremo)\b\s*[:,]?\s*/iu;

const FILLER_START = /^(?:e\s+poi|poi|e|anche|inoltre|infine|ancora|naturalmente|ovviamente|chiaramente|ovviamente)\s+/iu;
const TO_TASTE = /\b(?:q\.?\s?b\.?|quanto\s+basta|a\s+piacere)(?=\s|$|[,.;])/iu;
const HAS_NUMBER = new RegExp(String.raw`(?:^|\s)(?:\d|½|¼|¾|mezz[oa]\b|${NUMBER_WORD}\b)`, "iu");

/** «cento grammi» → «100 grammi»: only a number word at the start of an item, where the parser looks. */
function digitsFirst(item: string): string {
  const m = new RegExp(String.raw`^(${NUMBER_WORD})(?=\s+(?:grammi|g|gr|chili|kg|millilitri|ml|litri?|etti|cucchiai|cucchiaini|bicchieri)\b)`, "iu").exec(item);
  if (!m) return item;
  const n = SMALL_NUMBERS[m[1]!.toLowerCase()];
  return n === undefined ? item : `${n}${item.slice(m[1]!.length)}`;
}

/** One spoken item as a form line. Never adds a number that was not said. */
function cleanItem(raw: string): string | null {
  let s = raw.replace(/(?<!\bq\.\s?b)[.!?…]+$/iu, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 3 && FILLER_START.test(s); i++) s = s.replace(FILLER_START, "");
  // «un po' di parmigiano» is an amount nobody measured: to taste, not «1 pezzo».
  const bit = /^(?:un\s+po'|un\s+pochino|un\s+pizzico)\s+(?:di\s+|d')(.+)$/iu.exec(s);
  if (bit) s = `${bit[1]} q.b.`;
  s = digitsFirst(s);
  if (!/\p{L}{2}/u.test(s) || s.length > 120) return null;
  return s;
}

/** Splits the list on commas and «e»; «sale e pepe quanto basta» gives two lines to taste (alimenti.md §6.1). */
function splitList(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/\s*[,;]\s*/u)) {
    const pieces = part.split(/\s+e\s+(?!mezz[oa]\b)/iu).map((p) => p.trim()).filter(Boolean);
    const last = pieces[pieces.length - 1] ?? "";
    const toTaste = pieces.length > 1 && TO_TASTE.test(last);
    pieces.forEach((p, i) => {
      const item = cleanItem(toTaste && i < pieces.length - 1 && !HAS_NUMBER.test(p) && !TO_TASTE.test(p) ? `${p} q.b.` : p);
      if (item) out.push(item);
    });
  }
  return out;
}

/** «Pronta in 20 minuti.», «Ed è per 4 persone»: already read as time or servings, not a step. */
function onlyTimeOrServings(s: string): boolean {
  if (!TOTAL_TIME.test(s) && !SERVINGS.test(s)) return false;
  const rest = s.replace(TOTAL_TIME, " ").replace(SERVINGS, " ").replace(/[^\p{L}']+/gu, " ").trim();
  return rest.split(" ").filter((w) => w.length > 2).length <= 2;
}

const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function parseTranscript(text: string): ParsedTranscript {
  const out: ParsedTranscript = { ingredientLines: [], steps: [], yieldRaw: null, totalMinutes: null, tips: [] };
  const sentences = splitSentences(text.slice(0, TRANSCRIPT_MAX_CHARS))
    .map((s) => s.replace(GREETING_PREFIX, "").trim())
    .filter((s) => /\p{L}/u.test(s));

  for (const s of sentences) {
    const serving = SERVINGS.exec(s);
    if (serving && !out.yieldRaw) {
      const n = readNumber(serving[1]!);
      if (n && n <= 50) out.yieldRaw = `${n} persone`;
    }
    const time = TOTAL_TIME.exec(s);
    if (time && out.totalMinutes === null) {
      const word = time[2]?.toLowerCase().replace(/\s+/g, " ");
      const n = time[1] ? readNumber(time[1]) : word === "un'ora" ? 60 : word === "un quarto d'ora" ? 15 : 30;
      if (n && n > 0 && n <= 1440) out.totalMinutes = n;
    }
  }

  let listAt = -1;
  for (const [i, s] of sentences.entries()) {
    if (CLOSERS.test(s) || TIP.test(s)) continue;
    const m = LIST_START.exec(s);
    if (!m) continue;
    let rest = s.slice(m.index + m[0].length).trim();
    let end = i;
    // «Ecco cosa vi serve.» with the list in the next sentence.
    if (!/\p{L}{2}/u.test(rest) && sentences[i + 1]) {
      end = i + 1;
      rest = sentences[end]!;
    }
    const items = splitList(rest);
    if (items.length === 0) continue;
    out.ingredientLines = items.slice(0, MAX_LINES);
    listAt = end;
    break;
  }

  for (const [i, s] of sentences.entries()) {
    if (CLOSERS.test(s)) continue;
    if (TIP.test(s)) {
      out.tips.push(capitalize(s));
      continue;
    }
    // The steps are the sentences after the list; without a list nothing is a step.
    if (listAt < 0 || i <= listAt) continue;
    if (onlyTimeOrServings(s)) continue;
    if (out.steps.length < MAX_STEPS) out.steps.push(capitalize(s.replace(/^(?:allora|ok|okay|bene|perfetto)\s*,\s*/iu, "")));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Caption first, then the words heard
// ---------------------------------------------------------------------------

export interface TranscriptMerge {
  recipe: DraftRecipeInput;
  /** Fields that were empty and now come from the video. */
  filled: TranscriptField[];
  /** Heard ingredients that the caption's list lacks: proposals («Forse manca: …»). */
  missing: string[];
  /** Same ingredient, two amounts: the caption's line stays. */
  conflicts: { name: string; caption: string; heard: string }[];
  /** A number heard went into the recipe: it must be checked before saving. */
  numbersUsed: boolean;
}

const STOP = new Set(["di", "del", "della", "dei", "degli", "delle", "con", "per", "da", "il", "lo", "la", "le", "gli", "un", "una", "uno", "d"]);

/** The first meaningful word, without accents and its last vowel: «zucchine medie» ~ «zucchina». */
function nameKey(name: string): string {
  const words = normalizeIngredientName(name)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 2 && !STOP.has(w));
  const first = words[0] ?? "";
  return first.length > 3 ? first.replace(/[aeiou]$/, "") : first;
}

const sameAmount = (a: IngredientLineInput, b: IngredientLineInput) =>
  a.quantityMin === b.quantityMin && a.quantityMax === b.quantityMax && (a.unit ?? null) === (b.unit ?? null) && (a.unitText ?? null) === (b.unitText ?? null);
const hasAmount = (l: IngredientLineInput) => l.quantityMin !== null && l.quantityMin !== undefined;

/**
 * Merges what was heard into the draft as it is now (docs/algoritmi/import.md §7.3):
 * a field the caption (or the user) filled stays; an empty one takes the heard value.
 * With at least 2 ingredients the caption's list stays and the heard extras are only
 * proposed; with fewer, the heard list is used.
 */
export function mergeTranscript(recipe: DraftRecipeInput, heard: ParsedTranscript): TranscriptMerge {
  const next: DraftRecipeInput = {
    ...recipe,
    times: { ...recipe.times },
    ingredients: [...recipe.ingredients],
    steps: [...recipe.steps],
  };
  const filled: TranscriptField[] = [];
  let numbersUsed = false;

  if ((recipe.yield.value === null || recipe.yield.value === undefined) && heard.yieldRaw) {
    const y = parseYield(heard.yieldRaw);
    if (y.value !== null) {
      next.yield = y;
      filled.push("yield");
      numbersUsed = true;
    }
  }
  if ((recipe.times.totalMinutes === null || recipe.times.totalMinutes === undefined) && heard.totalMinutes !== null) {
    next.times = { ...next.times, totalMinutes: heard.totalMinutes, totalIsDerived: false };
    filled.push("times");
    numbersUsed = true;
  }

  const heardLines: IngredientLineInput[] = parseIngredientsText(heard.ingredientLines).map((l) => ({ ...l, ingredientId: null }));
  const missing: string[] = [];
  const conflicts: TranscriptMerge["conflicts"] = [];
  if (recipe.ingredients.length >= 2) {
    for (const h of heardLines) {
      const key = nameKey(h.name);
      const match = key ? recipe.ingredients.find((c) => nameKey(c.name) === key) : undefined;
      if (!match) missing.push(h.rawText);
      else if (hasAmount(h) && hasAmount(match) && !sameAmount(h, match)) conflicts.push({ name: match.name, caption: match.rawText, heard: h.rawText });
    }
  } else if (heardLines.length > 0) {
    const kept = recipe.ingredients.filter((c) => !heardLines.some((h) => nameKey(h.name) === nameKey(c.name)));
    next.ingredients = [...kept, ...heardLines];
    filled.push("ingredients");
    if (heardLines.some(hasAmount)) numbersUsed = true;
  }

  if (recipe.steps.length === 0 && heard.steps.length > 0) {
    next.steps = heard.steps.map((text): StepInput => ({ section: null, text: text.slice(0, 2000), timerSeconds: null }));
    filled.push("steps");
    if (heard.steps.some((s) => /\d/.test(s))) numbersUsed = true;
  }
  if (!recipe.description?.trim() && heard.tips.length > 0) {
    const tips = heard.tips.join(" ");
    next.description = tips.length <= 500 ? tips : `${tips.slice(0, 499).trimEnd()}…`;
    filled.push("description");
    if (/\d/.test(tips)) numbersUsed = true;
  }
  // A «Forse manca» line is one tap from the form: its numbers were heard too.
  if (missing.some((l) => /\d/.test(l))) numbersUsed = true;

  return { recipe: next, filled, missing: [...new Set(missing)].slice(0, 20), conflicts: conflicts.slice(0, 20), numbersUsed };
}
