/**
 * Heuristic reading of a recipe written in a social video caption (TikTok).
 *
 * Captions are messy: emojis used as bullets, hashtags, everything on one line,
 * quantities after the name ("Farina: 250 g"), keycap numbers for steps. This
 * parser only *proposes* a structure for the review screen: it never invents a
 * quantity, keeps what it cannot place in the caption shown next to the form,
 * and says when the recipe is evidently only in the video.
 *
 * Pure: no network, no model. The output feeds the same text format as the
 * manual form (section lines ending with ":", one ingredient per line).
 *
 * Italian, English and Romanian captions are read (docs/decisions.md, «Didascalie
 * TikTok», 20/12/2026): their headings, times, servings and kitchen units.
 * Ingredient names are never translated here; the review says so.
 */

import { type CaptionLanguage, detectLanguage, localizeIngredientLine } from "./caption-language.ts";

export interface CaptionStep {
  section: string | null;
  text: string;
}

export interface ParsedCaption {
  /** First meaningful line, cleaned; null when the caption has none (only hashtags, only "ricetta nel video"). */
  title: string | null;
  /** "4 persone" when the caption says how many people; for parseYield. */
  yieldRaw: string | null;
  /** Ingredient lines in the form's text format: "Per il sugo:" opens a section. */
  ingredientLines: string[];
  steps: CaptionStep[];
  prepMinutes: number | null;
  cookMinutes: number | null;
  totalMinutes: number | null;
  hashtags: string[];
  /** An explicit "Ingredienti"/"Procedimento" heading was found. */
  hasIngredientHeading: boolean;
  hasStepHeading: boolean;
  /** The caption points to the video for the recipe ("ricetta nel video", "guarda il video"). */
  recipeInVideo: boolean;
  /** it, en, ro; null when too short or another language. */
  language: CaptionLanguage | null;
}

// ---------------------------------------------------------------------------
// Text cleanup
// ---------------------------------------------------------------------------

const EMOJI = /(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}][\u{FE0F}\u{200D}\u{20E3}]*)+[\u{FE0F}\u{200D}]*/gu;
const KEYCAP = /(\d{1,2})️?⃣/gu;
const INVISIBLE = /[​-‌⁠﻿­]/g;
const BULLET = /^[\s\-–—•*·▪▫◦►▶︎✓✔→>|]+/u;
const TRAILING_BULLET = /[\s\-–—•*·▪▫◦►▶︎✓✔→>|]+$/u;
/** Bullets used between items of a list written on one line: «• 3 uova • 200 g farina». Not «-», which is also a hyphen. */
const INLINE_BULLET = /[ \t]*[•●▪▫◦‣■□►▸➤○·][ \t]*/gu;
const HASHTAG = /#([\p{L}\p{N}_]+)/gu;
const TRAILING_TAGS = /(?:\s*[#@][\p{L}\p{N}_.]+)+\s*$/u;

const squash = (s: string) => s.replace(/[ \t ]+/g, " ").trim();

/** Removes hashtag/mention runs at the end, keeps inline hashtag words, drops emojis and bullets. */
function cleanLine(line: string): string {
  let s = line.replace(TRAILING_TAGS, "");
  s = s.replace(HASHTAG, "$1");
  s = s.replace(EMOJI, " ");
  s = squash(s).replace(BULLET, "").replace(TRAILING_BULLET, "");
  return squash(s);
}

function isOnlyTags(line: string): boolean {
  return squash(line.replace(EMOJI, " ")).replace(/[#@][\p{L}\p{N}_.]+/gu, "").replace(/[\s.,!|·-]+/g, "") === "";
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

// Headings in Italian, English and Romanian. Every alternative ends with an ASCII letter, so \b closes it.
const ING_WORDS = String.raw`ingredienti|ingredients|ingredientele|ingrediente|occorrente|cosa\s+(?:vi|ti)\s+serve|(?:vi|ti)\s+servono|lista\s+della\s+spesa|what\s+you(?:'|’)?ll\s+need|you(?:'|’)?ll\s+need|you\s+need|shopping\s+list|ave(?:ț|ţ|t)i\s+nevoie\s+de|ai\s+nevoie\s+de`;
const STEP_WORDS = String.raw`procedimento|preparazione|istruzioni|come\s+si\s+fa|come\s+farla|come\s+farli|come\s+prepararla|metodo|passaggi|steps?|method|directions|instructions|preparation|how\s+to\s+make(?:\s+it)?|mod(?:ul)?\s+de\s+preparare|preparare|instruc(?:ț|ţ|t)iuni|pa(?:ș|ş|s)i`;
/** What may follow a heading before its colon: «per 4 persone», «(for 2)». */
const HEAD_SERVINGS = String.raw`(?:(?:per|for|pentru|x)\s+\d+\s*\p{L}*\.?\s*|\([^)\n]{1,30}\)\s*)?`;

// «Serve:» alone is a heading only at the start of a line, with its colon («Serve 🍽️ with…» is a step).
const ING_HEAD = new RegExp(String.raw`^(?:gli\s+|the\s+)?(${ING_WORDS}|serve(?=\s*:))\b\s*(.*)$`, "iu");
const STEP_HEAD = new RegExp(String.raw`^(${STEP_WORDS})\b(?!\s*\d)\s*[:\-–.]?\s*(.*)$`, "iu");
/**
 * A heading written mid-line, followed by a colon, a dash or an emoji: it starts a new line.
 * Before an emoji only a capitalised heading counts: «Ingredients 🛒» is one, «my method 🔥» is not.
 */
const MID_HEADING = new RegExp(
  String.raw`(\S)[ \t]*(?=(?<![\p{L}])(?<!\bde\s+)(${ING_WORDS}|${STEP_WORDS})\b\s*${HEAD_SERVINGS}([:\-–]|\p{Extended_Pictographic}))`,
  "giu",
);
/** «Ingredienti 🛒 200 g pasta»: an emoji right after a (capitalised) heading stands for its colon. */
const HEADING_THEN_EMOJI = new RegExp(
  String.raw`^([^\S\n]*(?:\p{Extended_Pictographic}[\u{FE0F}\u{200D}]*[^\S\n]*)*)(${ING_WORDS}|${STEP_WORDS})\b[^\S\n]*${HEAD_SERVINGS}(?=\p{Extended_Pictographic})`,
  "gimu",
);
const capitalised = (word: string) => /^\p{Lu}/u.test(word);
/** Romanian headings that are also Italian words («un ingrediente», «facile da preparare»): headings only in a Romanian caption. */
const RO_ONLY = /^(?:ingrediente|preparare|pa(?:ș|ş|s)i)$/iu;
/** Ordinary words that are headings only at the start of a line, or capitalised mid-line («Tre passaggi – e…» is not one). */
const WEAK = /^(?:metodo|passaggi|steps?|method|preparation|you\s+need)$/iu;

/** Whether a heading word found by the regexes really opens a section here. */
function headingAllowed(word: string, language: CaptionLanguage | null, midLine: boolean, emoji: boolean): boolean {
  const w = word.replace(/\s+/g, " ").trim();
  if (RO_ONLY.test(w) && language !== "ro") return false;
  if ((emoji || (midLine && WEAK.test(w))) && !capitalised(w)) return false;
  return true;
}
const TIME_LINE =
  /^(?:tempo(?:\s+totale)?|preparazione|cottura|riposo|prep(?:aration)?(?:\s+time)?|cook(?:ing)?\s+time|bake\s+time|total\s+time|timp(?:\s+(?:de\s+)?(?:preparare|g(?:ă|a)tire|coacere|total))?|preparare|g(?:ă|a)tire|coacere)\s*(?:[:\-–]\s*)?(?:circa\s+|about\s+|approx\.?\s+|aproximativ\s+)?\d/iu;
/** Servings, each with the number in group 1. */
const SERVINGS = [
  /(?:\b(?:per|x|dosi\s+per)\s*(\d{1,2})\s*(?:persone|persona|porzioni|porzione|pers\.?|coperti)\b)/iu,
  /\b(\d{1,2})\s*(?:porzioni|persone)\b/iu,
  /\b(?:serves|for)\s+(\d{1,2})\s*(?:people|persons|servings|portions)?\b(?![-–])/iu,
  /\b(\d{1,2})\s+(?:servings|portions)\b/iu,
  /(?<![\p{L}])pentru\s+(\d{1,2})\s*(?:persoane|por(?:ț|ţ|t)ii|persoan(?:ă|a))(?![\p{L}])/iu,
  /\b(\d{1,2})\s+(?:persoane|por(?:ț|ţ|t)ii)(?![\p{L}])/iu,
];
const IN_VIDEO = new RegExp(
  [
    String.raw`\b(?:ricetta|recipe|procedimento|dosi|tutto|trovate\s+tutto|full\s+recipe|ingredients)\b[^.!\n]{0,30}\b(?:nel|in|nei|on)\s+(?:the\s+|my\s+)?(?:video|commenti|comments|bio)\b`,
    String.raw`\bguarda(?:te)?\s+il\s+video\b|\bwatch\s+the\s+(?:full\s+)?video\b|\blink\s+in\s+(?:my\s+)?bio\b`,
    String.raw`(?<![\p{L}])re(?:ț|ţ|t)et(?:a|ă)[^.!\n]{0,30}(?<![\p{L}])(?:(?:î|i)n|la)\s+(?:video|clip|comentarii|descriere|bio)(?![\p{L}])|(?<![\p{L}])link\s+(?:î|i)n\s+bio(?![\p{L}])`,
  ].join("|"),
  "iu",
);
const STEP_MARKER = /(?:^|\s)(?:(\d{1,2})\s*[.)]|step\s*(\d{1,2})\s*[:.)]?|passo\s*(\d{1,2})\s*[:.)]?|pasul\s*(\d{1,2})\s*[:.)]?)\s+(?=\p{L})/giu;
const SUBSECTION = /^(?:per\s+(?:il|lo|la|l'|i|gli|le)\b.{0,50}|[^\d:]{2,40}):$/iu;
const QTY_START = /^(?:\d|½|¼|¾|un\b|una\b|mezz[oa]\b|qualche\b)/iu;
const TO_TASTE = /\bq\.?\s?b\.?(?=\s|$|[,;])|quanto basta|\bto\s+taste\b|(?<![\p{L}])dup(?:ă|a)\s+gust(?![\p{L}])/iu;
const NAME_THEN_QTY = /^(.{2,60}?)\s*[:\-–]?\s+(\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?)\s*(kg|g|gr|grammi|ml|cl|dl|l|lt|litri?|pz|pezzi|oz|lbs?|cups?|tbsp|tsp)?\.?$/iu;
/**
 * «200 g pasta 50 g basilico 30 g parmigiano»: a list whose line breaks were lost.
 * A new item starts at a number (not 0…, not after «da», «x», «tipo»…) that follows
 * a word and is followed by a unit or a word.
 */
const RUN_ON_ITEM =
  /(?<=[\p{L})'’])(?<![\s(](?:da|x|per|di|circa|o|or|to|e|and|si|și|de|about|of|from|tipo|nr|n|ca|la|a|in|al|at|con|più|piu|with|plus|cu|lb|lbs|lattina|lattine|barattolo|barattoli|confezione|confezioni|vasetto|vasetti|scatola|scatole|busta|buste|bustina|bustine|teglia|stampo|can|cans|tin|tins|jar|jars|pack|packs|conservă|cutie|borcan)\s?)\s+(?=[1-9]\d*(?:[.,]\d+)?\s*(?:kg|g|gr|ml|cl|dl|l|oz|lb|tbsp|tsp)?\.?\s+(?!cm\b|mm\b|inch|gradi\b|°)\p{L}{2})/gu;
const WORD_DURATION_UNITS = /^(?:h|hr|hrs|hour|hours|ora|ore|oră|ora)$/iu;

function minutes(n: string, unit: string): number | null {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return null;
  const total = WORD_DURATION_UNITS.test(unit) ? v * 60 : v;
  return total > 0 && total <= 10_080 ? total : null;
}

const DURATION = String.raw`(\d{1,3})\s*(?:de\s+)?(minuti|minuto|minutes|minute|mins|min|hours|hour|hrs|hr|ore|oră|ora|h)(?![\p{L}])`;

function readTimes(line: string, out: Pick<ParsedCaption, "prepMinutes" | "cookMinutes" | "totalMinutes">) {
  const total =
    new RegExp(
      String.raw`(?:tempo(?:\s+totale)?|pront[oaie]\s+in|in\s+soli|totale|total(?:\s+time)?|ready\s+in|timp\s+total|gata\s+(?:î|i)n)\s*[:\-–]?\s*(?:circa\s+|about\s+)?${DURATION}`,
      "iu",
    ).exec(line) ??
    new RegExp(String.raw`^[⏱⏰⌛⏲]️?\s*(?:circa\s+)?${DURATION}`, "u").exec(line);
  if (total && out.totalMinutes === null) out.totalMinutes = minutes(total[1]!, total[2]!);
  const prep = new RegExp(String.raw`(?:preparazione|prep(?:aration)?(?:\s+time)?|timp\s+de\s+preparare|preparare)\s*[:\-–]?\s*(?:circa\s+|about\s+)?${DURATION}`, "iu").exec(line);
  if (prep && out.prepMinutes === null) out.prepMinutes = minutes(prep[1]!, prep[2]!);
  const cook = new RegExp(
    String.raw`(?:cottura|cook(?:ing)?\s+time|bake\s+time|timp\s+de\s+(?:g(?:ă|a)tire|coacere)|g(?:ă|a)tire|coacere)\s*[:\-–]?\s*(?:circa\s+|about\s+)?${DURATION}`,
    "iu",
  ).exec(line);
  if (cook && out.cookMinutes === null) out.cookMinutes = minutes(cook[1]!, cook[2]!);
}

/** "Farina 00: 250 g" → "250 g farina 00"; "Uova: 2" → "2 uova". Other lines unchanged. */
export function quantityFirst(line: string): string {
  if (QTY_START.test(line) || TO_TASTE.test(line)) return line;
  const m = NAME_THEN_QTY.exec(line);
  if (!m) return line;
  const name = m[1]!.replace(/[:\-–]+$/, "").trim();
  if (!/\p{L}/u.test(name)) return line;
  const unit = m[3] && !/^(?:pz|pezzi)$/i.test(m[3]) ? ` ${m[3]}` : "";
  return `${m[2]}${unit} ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

function looksLikeIngredient(text: string): boolean {
  if (text.length > 90) return false;
  if (TO_TASTE.test(text)) return true;
  const q = quantityFirst(text);
  return QTY_START.test(q) && /\p{L}/u.test(q) && !/[.!?]\s+\p{Lu}/u.test(q);
}

/** Splits a list written on one line: "200 g pasta, 2 uova; sale q.b." Comma splits only when the parts look like items. */
function splitItems(text: string): string[] {
  const parts = text
    .split(/\s*;\s*|\s+[-–•·]\s+|\s*\|\s*/u)
    .flatMap((p) => p.split(/,\s*(?=(?:\d|½|¼|¾|un\b|una\b|mezz[oa]\b|\p{L}[^,]{0,40}\bq\.?\s?b))|,\s*(?=\p{L}[^,]{0,25}(?:,|$))/iu))
    .flatMap((p) => (QTY_START.test(p) ? p.split(RUN_ON_ITEM) : [p]))
    .map((p) => p.replace(/^(?:e|and|și|si)\s+/i, "").replace(/(?<!\bq\.\s?b)\.$/iu, "").trim())
    .filter(Boolean);
  return parts;
}

/** Splits a step paragraph on numbered markers ("1. … 2) …"), else on sentence ends when long. */
function splitSteps(text: string): string[] {
  const marked = text.replace(STEP_MARKER, (_m) => "\n").split("\n").map(squash).filter(Boolean);
  if (marked.length > 1) return marked;
  const one = marked[0] ?? "";
  if (one.length <= 220) return one ? [one] : [];
  return one
    .split(/(?<=[.!?])\s+(?=\p{Lu})/u)
    .map(squash)
    .filter(Boolean);
}

const sentenceCase = (s: string) => (s === s.toUpperCase() && /\p{L}{3}/u.test(s) ? s.charAt(0) + s.slice(1).toLowerCase() : s);

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

export function parseRecipeCaption(caption: string | null | undefined): ParsedCaption {
  const out: ParsedCaption = {
    title: null,
    yieldRaw: null,
    ingredientLines: [],
    steps: [],
    prepMinutes: null,
    cookMinutes: null,
    totalMinutes: null,
    hashtags: [],
    hasIngredientHeading: false,
    hasStepHeading: false,
    recipeInVideo: false,
    language: null,
  };
  const text = (caption ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(INVISIBLE, "").slice(0, 10_000);
  if (!text.trim()) return out;

  out.hashtags = [...new Set([...text.matchAll(HASHTAG)].map((m) => m[1]!.toLowerCase()))];
  out.recipeInVideo = IN_VIDEO.test(text);
  out.language = detectLanguage(text);
  const prepared = prepareCaption(text, out.language);

  type Mode = "intro" | "ingredients" | "steps";
  let mode: Mode = "intro";
  let section: string | null = null;
  let stepSection: string | null = null;
  const introIngredients: string[] = [];
  const introSteps: string[] = [];
  const stepTexts: CaptionStep[] = [];

  const takeServings = (line: string): string => {
    const m = servingsIn(line);
    if (m && !out.yieldRaw) out.yieldRaw = `${m[1]} persone`;
    return m ? squash(line.replace(m[0], " ").replace(/\(\s*\)/g, " ")).replace(/^[:\-–\s]+|[:\-–\s]+$/g, "") : line;
  };

  const addIngredientText = (raw: string) => {
    // Emojis between items are bullets: "🥚 3 uova 🧀 50 g parmigiano".
    const segments = raw.split(EMOJI).map(cleanLine).filter(Boolean);
    for (const seg of segments) {
      const sub = SUBSECTION.exec(seg);
      if (sub && !looksLikeIngredient(seg.slice(0, -1))) {
        section = seg.slice(0, -1).trim();
        out.ingredientLines.push(`${section.charAt(0).toUpperCase()}${section.slice(1)}:`);
        continue;
      }
      for (const item of splitItems(seg)) {
        if (TIME_LINE.test(item)) {
          readTimes(item, out);
          continue;
        }
        out.ingredientLines.push(quantityFirst(item));
      }
    }
  };

  const addStepText = (raw: string) => {
    // «Boil the pasta 👉 Fry the garlic»: an emoji before a capital letter separates two steps.
    const parts = raw.split(STEP_EMOJI);
    if (parts.length > 1) {
      for (const p of parts) addStepText(p);
      return;
    }
    const line = cleanLine(raw);
    if (!line) return;
    if (TIME_LINE.test(line) && line.length < 60) {
      readTimes(line, out);
      return;
    }
    const sub = /^([^.!?\d]{2,50}):$/u.exec(line);
    if (sub) {
      stepSection = sub[1]!.trim();
      return;
    }
    for (const s of splitSteps(line)) stepTexts.push({ section: stepSection, text: s });
  };

  for (const rawLine of prepared.split("\n")) {
    if (!rawLine.trim() || isOnlyTags(rawLine)) continue;
    readTimes(rawLine, out);
    const line = cleanLine(rawLine);
    if (!line) continue;

    const ingMatch = TIME_LINE.test(line) ? null : ING_HEAD.exec(line);
    const ing = ingMatch && headingAllowed(ingMatch[1]!, out.language, false, false) ? ingMatch : null;
    if (ing && (ing[2]!.startsWith(":") || ing[2] === "" || /^(?:per|x|dosi|for|pentru)\b/i.test(ing[2]!) || /^[-–(]/.test(ing[2]!))) {
      mode = "ingredients";
      out.hasIngredientHeading = true;
      section = null;
      const rest = takeServings(ing[2]!).replace(/^[:\-–\s]+/, "");
      // Keep the raw text after the heading so emoji bullets still split items.
      const rawRest = rawLine.slice(rawLine.search(/[:\-–]/u) + 1);
      if (rest) addIngredientText(/[:\-–]/u.test(rawLine) ? takeServings(rawRest) : rest);
      continue;
    }
    const stMatch = TIME_LINE.test(line) ? null : STEP_HEAD.exec(line);
    const st = stMatch && headingAllowed(stMatch[1]!, out.language, false, false) ? stMatch : null;
    if (st && (/[:\-–]/u.test(line.slice(st[1]!.length, st[1]!.length + 3)) || st[2] === "")) {
      mode = "steps";
      out.hasStepHeading = true;
      // The raw text after the heading, so emojis between steps still separate them.
      const sep = rawLine.search(/[:\-–]/u);
      if (st[2]) addStepText(sep >= 0 && cleanLine(rawLine.slice(sep + 1)) === squash(st[2]) ? rawLine.slice(sep + 1) : st[2]);
      continue;
    }

    if (mode === "ingredients") {
      // A numbered line or a long sentence ends a list without a "Procedimento" heading.
      if (/^\d{1,2}\s*[.)]\s+\p{L}/u.test(line) || (line.length > 90 && !looksLikeIngredient(line))) {
        mode = "steps";
        addStepText(rawLine);
      } else {
        addIngredientText(rawLine);
      }
      continue;
    }
    if (mode === "steps") {
      addStepText(rawLine);
      continue;
    }

    // Intro: title, servings, times, and lines that only *look* like a recipe.
    // "Pasta al limone in 15 minuti": before any heading, "in N minuti" is the total time.
    const quick = /(?<![\p{L}])(?:in|în)\s+(\d{1,3})\s*(?:de\s+)?(minuti|minutes|minute|mins|min)(?![\p{L}])/iu.exec(line);
    if (quick && out.totalMinutes === null) out.totalMinutes = minutes(quick[1]!, quick[2]!);
    const withoutServings = takeServings(line);
    if (!out.title && !IN_VIDEO.test(line) && !TIME_LINE.test(line) && !looksLikeIngredient(line) && !/^\d{1,2}\s*[.)]\s/.test(line)) {
      const t = firstSentence(takeServings(cleanLine(titlePart(rawLine))) || withoutServings).replace(/^(?:ricetta|recipe|re(?:ț|ţ|t)et(?:a|ă))\s*[:\-–]\s*/iu, "").replace(/[\s:,.!-]+$/u, "");
      if (t.length >= 3) {
        out.title = sentenceCase(t.length > 120 ? `${t.slice(0, 119).trimEnd()}…` : t);
        continue;
      }
    }
    if (/^\d{1,2}\s*[.)]\s+\p{L}/u.test(line)) introSteps.push(...splitSteps(line));
    else if (looksLikeIngredient(line)) introIngredients.push(...splitItems(line).map(quantityFirst));
  }

  // Without headings, only trust a list that is clearly a list.
  if (!out.hasIngredientHeading && introIngredients.length >= 2) out.ingredientLines = introIngredients;
  out.steps = stepTexts.length ? stepTexts : !out.hasStepHeading && introSteps.length >= 2 ? introSteps.map((t) => ({ section: null, text: t })) : [];
  // Section headers with nothing after them are dropped.
  out.ingredientLines = out.ingredientLines.filter((l, i, all) => !l.endsWith(":") || (all[i + 1] !== undefined && !all[i + 1]!.endsWith(":")));
  // English and Romanian units in the app's words; the names stay as written.
  out.ingredientLines = out.ingredientLines.map((l) => (l.endsWith(":") ? l : localizeIngredientLine(l, out.language)));
  return out;
}

const STEP_EMOJI = /[^\S\n]*(?:\p{Extended_Pictographic}[\u{FE0F}\u{200D}\u{20E3}]*)+[^\S\n]*(?=\p{Lu})/u;

/**
 * «Easy pasta 🍝 Ready in 15 minutes!» → «Easy pasta»: an emoji before a capital ends the
 * title only when what follows is a sentence of its own (with a number, punctuation or many
 * words). «Torta 🍫 Cioccolato e pere» stays whole.
 */
function titlePart(rawLine: string): string {
  const parts = rawLine.split(STEP_EMOJI);
  if (parts.length < 2) return rawLine;
  const rest = cleanLine(parts.slice(1).join(" "));
  return /[\d.!?]/u.test(rest) || rest.split(" ").length > 6 ? parts[0]! : rawLine;
}

/** A title ends at a full stop before a new sentence. */
function firstSentence(line: string): string {
  return line.split(/(?<=[.!?])\s+(?=\p{Lu})/u)[0]!;
}

function servingsIn(line: string): RegExpExecArray | null {
  for (const re of SERVINGS) {
    const m = re.exec(line);
    if (m) return m;
  }
  return null;
}

/**
 * The caption cut into lines the way it was meant to be read: keycaps (1️⃣) become
 * «1.» markers, bullets written on one line become line breaks, headings written
 * mid-line («… Ingredienti: …», «… Ingredients 🛒 …») start a new line, and an
 * emoji right after a heading stands for its colon. Captions often arrive with
 * their line breaks collapsed.
 */
function prepareCaption(text: string, language: CaptionLanguage | null): string {
  return (
    text
      // Long runs of spaces make the regexes below slow and mean nothing.
      .replace(/[ \t\u00a0]{2,}/g, " ")
      .replace(KEYCAP, (_m, n: string) => `\n${n}. `)
      .replace(INLINE_BULLET, "\n")
      .replace(MID_HEADING, (m, before: string, word: string, sep: string) =>
        headingAllowed(word, language, true, !/[:\-–]/u.test(sep)) ? `${before}\n` : m,
      )
      .replace(HEADING_THEN_EMOJI, (m, _lead: string, word: string) => (headingAllowed(word, language, false, true) ? `${m.trimEnd()}: ` : m))
  );
}

/**
 * The caption as plain lines, for «Copia negli ingredienti» / «Copia nei passaggi»
 * on the review screen: split like the parser does, without emojis, bullets,
 * hashtag runs and the headings themselves. Nothing is translated or dropped
 * otherwise: the person picks what to keep.
 */
export function captionLines(caption: string | null | undefined): string[] {
  const text = (caption ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(INVISIBLE, "").slice(0, 10_000);
  const language = detectLanguage(text);
  const out: string[] = [];
  for (const raw of prepareCaption(text, language).split("\n")) {
    if (!raw.trim() || isOnlyTags(raw)) continue;
    let line = cleanLine(raw);
    const ingMatch = ING_HEAD.exec(line);
    const stMatch = STEP_HEAD.exec(line);
    const ing = ingMatch && headingAllowed(ingMatch[1]!, language, false, false) ? ingMatch : null;
    const st = stMatch && headingAllowed(stMatch[1]!, language, false, false) ? stMatch : null;
    if (ing && (ing[2] === "" || /^[:\-–(]/.test(ing[2]!) || /^(?:per|x|dosi|for|pentru)\b/i.test(ing[2]!))) {
      line = ing[2]!.replace(/^\(?\s*(?:(?:per|x|dosi\s+per|for|pentru)\s+\d+[^:)]*)?\)?\s*[:\-–]?\s*/iu, "").trim();
    } else if (st && (/[:\-–]/u.test(line.slice(st[1]!.length, st[1]!.length + 3)) || st[2] === "")) {
      line = st[2]!.trim();
    }
    if (line) out.push(line);
  }
  return out;
}
