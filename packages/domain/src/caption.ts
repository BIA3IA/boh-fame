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
 */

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
}

// ---------------------------------------------------------------------------
// Text cleanup
// ---------------------------------------------------------------------------

const EMOJI = /(?:[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}][\u{FE0F}\u{200D}\u{20E3}]*)+[\u{FE0F}\u{200D}]*/gu;
const KEYCAP = /(\d{1,2})️?⃣/gu;
const INVISIBLE = /[​-‌⁠﻿­]/g;
const BULLET = /^[\s\-–—•*·▪▫◦►▶︎✓✔→>|]+/u;
const HASHTAG = /#([\p{L}\p{N}_]+)/gu;
const TRAILING_TAGS = /(?:\s*[#@][\p{L}\p{N}_.]+)+\s*$/u;

const squash = (s: string) => s.replace(/[ \t ]+/g, " ").trim();

/** Removes hashtag/mention runs at the end, keeps inline hashtag words, drops emojis and bullets. */
function cleanLine(line: string): string {
  let s = line.replace(TRAILING_TAGS, "");
  s = s.replace(HASHTAG, "$1");
  s = s.replace(EMOJI, " ");
  s = squash(s).replace(BULLET, "");
  return squash(s);
}

function isOnlyTags(line: string): boolean {
  return squash(line.replace(EMOJI, " ")).replace(/[#@][\p{L}\p{N}_.]+/gu, "").replace(/[\s.,!|·-]+/g, "") === "";
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const ING_HEAD =
  /^(?:gli\s+)?(ingredienti|ingredients|occorrente|cosa\s+(?:vi|ti)\s+serve|(?:vi|ti)\s+servono|serve|lista della spesa)\b\s*(.*)$/iu;
const STEP_HEAD = /^(procedimento|preparazione|istruzioni|come si fa|come farla|come farli|come prepararla|metodo|passaggi|steps?)\b\s*[:\-–.]?\s*(.*)$/iu;
const TIME_LINE = /^(?:tempo(?:\s+totale)?|preparazione|cottura|riposo)\s*(?:[:\-–]\s*)?(?:circa\s+)?\d/iu;
const SERVINGS = /(?:\b(?:per|x|dosi\s+per)\s*(\d{1,2})\s*(?:persone|persona|porzioni|porzione|pers\.?|coperti)\b|\b(\d{1,2})\s*(?:porzioni|persone)\b)/iu;
const IN_VIDEO = /\b(?:ricetta|recipe|procedimento|dosi|tutto|trovate tutto)\b[^.!\n]{0,30}\b(?:nel|in|nei)\s+(?:video|commenti)\b|\bguarda(?:te)?\s+il\s+video\b|\blink\s+in\s+bio\b/iu;
const STEP_MARKER = /(?:^|\s)(?:(\d{1,2})\s*[.)]|step\s*(\d{1,2})\s*[:.)]?|passo\s*(\d{1,2})\s*[:.)]?)\s+(?=\p{L})/giu;
const SUBSECTION = /^(?:per\s+(?:il|lo|la|l'|i|gli|le)\b.{0,50}|[^\d:]{2,40}):$/iu;
const QTY_START = /^(?:\d|½|¼|¾|un\b|una\b|mezz[oa]\b|qualche\b)/iu;
const TO_TASTE = /\bq\.?\s?b\.?(?=\s|$|[,;])|quanto basta/iu;
const NAME_THEN_QTY = /^(.{2,60}?)\s*[:\-–]?\s+(\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?)\s*(kg|g|gr|grammi|ml|cl|dl|l|lt|litri?|pz|pezzi)?\.?$/iu;

function minutes(n: string, unit: string): number | null {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v) || v <= 0) return null;
  const total = /^(?:h|ora|ore)$/i.test(unit) ? v * 60 : v;
  return total > 0 && total <= 10_080 ? total : null;
}

const DURATION = String.raw`(\d{1,3})\s*(min|minuti|minuto|h|ora|ore)\b`;

function readTimes(line: string, out: Pick<ParsedCaption, "prepMinutes" | "cookMinutes" | "totalMinutes">) {
  const total =
    new RegExp(String.raw`(?:tempo(?:\s+totale)?|pront[oaie]\s+in|in\s+soli|totale)\s*[:\-–]?\s*(?:circa\s+)?${DURATION}`, "iu").exec(line) ??
    new RegExp(String.raw`^[⏱⏰⌛⏲]️?\s*(?:circa\s+)?${DURATION}`, "u").exec(line);
  if (total && out.totalMinutes === null) out.totalMinutes = minutes(total[1]!, total[2]!);
  const prep = new RegExp(String.raw`preparazione\s*[:\-–]?\s*(?:circa\s+)?${DURATION}`, "iu").exec(line);
  if (prep && out.prepMinutes === null) out.prepMinutes = minutes(prep[1]!, prep[2]!);
  const cook = new RegExp(String.raw`cottura\s*[:\-–]?\s*(?:circa\s+)?${DURATION}`, "iu").exec(line);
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
    .map((p) => p.replace(/^e\s+/i, "").replace(/(?<!\bq\.\s?b)\.$/iu, "").trim())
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
  };
  const text = (caption ?? "").normalize("NFC").replace(/\r\n?/g, "\n").replace(INVISIBLE, "").slice(0, 10_000);
  if (!text.trim()) return out;

  out.hashtags = [...new Set([...text.matchAll(HASHTAG)].map((m) => m[1]!.toLowerCase()))];
  out.recipeInVideo = IN_VIDEO.test(text);

  // Keycaps (1️⃣) become "1." markers; headings written mid-line start a new line.
  const prepared = text
    .replace(KEYCAP, (_m, n: string) => `\n${n}. `)
    .replace(/(\S)[ \t]*(?=(?:ingredienti|procedimento|preparazione|istruzioni|come si fa)\b\s*(?:per\s+\d+\s*\p{L}+\s*)?[:\-–])/giu, "$1\n");

  type Mode = "intro" | "ingredients" | "steps";
  let mode: Mode = "intro";
  let section: string | null = null;
  let stepSection: string | null = null;
  const introIngredients: string[] = [];
  const introSteps: string[] = [];
  const stepTexts: CaptionStep[] = [];

  const takeServings = (line: string): string => {
    const m = SERVINGS.exec(line);
    if (m && !out.yieldRaw) out.yieldRaw = `${m[1] ?? m[2]} persone`;
    return m ? squash(line.replace(m[0], " ")).replace(/^[:\-–\s]+|[:\-–\s]+$/g, "") : line;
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

    const ing = TIME_LINE.test(line) ? null : ING_HEAD.exec(line);
    if (ing && (ing[2]!.startsWith(":") || ing[2] === "" || /^(?:per|x|dosi)\b/i.test(ing[2]!) || /^[-–]/.test(ing[2]!))) {
      mode = "ingredients";
      out.hasIngredientHeading = true;
      section = null;
      const rest = takeServings(ing[2]!).replace(/^[:\-–\s]+/, "");
      // Keep the raw text after the heading so emoji bullets still split items.
      const rawRest = rawLine.slice(rawLine.search(/[:\-–]/u) + 1);
      if (rest) addIngredientText(/[:\-–]/u.test(rawLine) ? takeServings(rawRest) : rest);
      continue;
    }
    const st = TIME_LINE.test(line) ? null : STEP_HEAD.exec(line);
    if (st && (/[:\-–]/u.test(line.slice(st[1]!.length, st[1]!.length + 3)) || st[2] === "")) {
      mode = "steps";
      out.hasStepHeading = true;
      if (st[2]) addStepText(st[2]);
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
    const quick = /\bin\s+(\d{1,3})\s*(minuti|min)\b/iu.exec(line);
    if (quick && out.totalMinutes === null) out.totalMinutes = minutes(quick[1]!, quick[2]!);
    const withoutServings = takeServings(line);
    if (!out.title && !IN_VIDEO.test(line) && !TIME_LINE.test(line) && !looksLikeIngredient(line) && !/^\d{1,2}\s*[.)]\s/.test(line)) {
      const t = withoutServings.replace(/^(?:ricetta|recipe)\s*[:\-–]\s*/i, "").replace(/[\s:,.!-]+$/u, "");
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
  return out;
}
