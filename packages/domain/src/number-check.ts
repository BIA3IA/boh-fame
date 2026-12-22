import type { CaptionLanguage } from "./caption-language.ts";
import { parseIngredientLine } from "./ingredient-line.ts";

/**
 * «Il controllo dei numeri» (docs/algoritmi/import.md §5.3): every number an AI writes must be in
 * the text it was given, in digits or in words. Rules only, no other AI. Reading the source is
 * generous (a number too many there only lets a right dose pass); reading the AI's line is strict.
 */

const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75, "⅓": 0.333, "⅔": 0.667, "⅛": 0.125 };

const IT_UNITS = ["", "uno", "due", "tre", "quattro", "cinque", "sei", "sette", "otto", "nove"];
const IT_TEENS = ["dieci", "undici", "dodici", "tredici", "quattordici", "quindici", "sedici", "diciassette", "diciotto", "diciannove"];
const IT_TENS = ["", "", "venti", "trenta", "quaranta", "cinquanta", "sessanta", "settanta", "ottanta", "novanta"];

function italianBelowHundred(n: number): string {
  if (n < 10) return IT_UNITS[n]!;
  if (n < 20) return IT_TEENS[n - 10]!;
  const ten = IT_TENS[Math.floor(n / 10)]!;
  const unit = n % 10;
  // «ventuno», «trentotto»: the ten loses its last vowel before uno and otto.
  return unit === 1 || unit === 8 ? ten.slice(0, -1) + IT_UNITS[unit]! : ten + IT_UNITS[unit]!;
}

/** Italian writes a number as one word: every one up to 999, then the round thousands. */
const ITALIAN = new Map<string, number>();
for (let n = 2; n < 1000; n++) {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const head = hundreds === 0 ? "" : hundreds === 1 ? "cento" : `${IT_UNITS[hundreds]}cento`;
  ITALIAN.set(head + italianBelowHundred(rest), n);
  // «centottanta» is what people write, «centoottanta» what the plain rule gives.
  if (hundreds && rest >= 80 && rest < 90) ITALIAN.set(head.slice(0, -1) + italianBelowHundred(rest), n);
  if (hundreds && rest === 8) ITALIAN.set(`${head.slice(0, -1)}otto`, n);
}
ITALIAN.set("mille", 1000);
for (let n = 2; n < 10; n++) ITALIAN.set(`${IT_UNITS[n]}mila`, n * 1000);
for (const w of ["mezzo", "mezza", "mezz", "meta"]) ITALIAN.set(w, 0.5);
ITALIAN.set("dozzina", 12);

/** English and Romanian, without accents: here a number can be several words («two hundred fifty»). */
const FOREIGN: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  half: 0.5, quarter: 0.25, dozen: 12,
  doi: 2, doua: 2, trei: 3, patru: 4, cinci: 5, sase: 6, sapte: 7, opt: 8, noua: 9, zece: 10, unsprezece: 11, doisprezece: 12, douasprezece: 12,
  cincisprezece: 15, douazeci: 20, treizeci: 30, patruzeci: 40, cincizeci: 50, saizeci: 60, saptezeci: 70, optzeci: 80, nouazeci: 90,
  jumatate: 0.5, sfert: 0.25, duzina: 12,
};
const HUNDRED = new Set(["hundred", "suta", "sute"]);
const JOINERS = new Set(["and", "si"]);

const ARTICLES: Record<CaptionLanguage, ReadonlySet<string>> = {
  it: new Set(["un", "uno", "una"]),
  en: new Set(["a", "an", "one"]),
  ro: new Set(["un", "o", "una", "unu"]),
};
/** «Un pizzico», «un filo»: a way of saying it, not a count anyone could have made up. */
const VAGUE = new Set(["pizzico", "pizzichino", "filo", "goccio", "goccia", "po", "manciata", "manciatina", "ciuffo", "ciuffetto", "spolverata", "presa", "punta", "noce"]);

const plain = (text: string) =>
  text
    // «1️⃣» is the digit 1 with two marks; a thin or non-breaking space is a space.
    .replace(/[\uFE0F\u20E3]/gu, " ")
    .replace(/[⁄∕]/gu, "/")
    .toLowerCase()
    .replace(/[’']/gu, " ")
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
const round = (n: number) => Math.round(n * 1000) / 1000;

const DIGITS = /(\d+)\s+(\d)\s*\/\s*(\d{1,2})(?!\d)|(\d+)\s*\/\s*(\d+)|(\d+)?\s*([½¼¾⅓⅔⅛])|\d+(?:[.,]\d+)*/gu;

/** What one written number may mean: «1.000» is a thousand, or one with three decimals. */
function readings(token: string): number[] {
  const out: number[] = [];
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(token)) out.push(Number(token.replace(/[.,]/g, "")));
  const decimal = Number(token.replace(",", "."));
  if (Number.isFinite(decimal)) out.push(round(decimal));
  return out;
}

/** The numbers written with digits: each entry lists what it may mean. */
function digitNumbers(text: string): { readings: number[]; parts: number[]; raw: string }[] {
  return [...text.matchAll(DIGITS)].map((m) => {
    const raw = m[0].trim();
    if (m[1]) return { raw, readings: [round(+m[1] + +m[2]! / +m[3]!)], parts: [+m[1], round(+m[2]! / +m[3]!)] };
    if (m[4]) return { raw, readings: [round(+m[4] / +m[5]!)], parts: [+m[4], +m[5]!] };
    if (m[7]) return { raw, readings: [round(+(m[6] ?? 0) + FRACTIONS[m[7]]!)], parts: [FRACTIONS[m[7]]!, ...(m[6] ? [+m[6]] : [])] };
    return { raw, readings: readings(raw), parts: [] };
  });
}

/** Every number the source text may be saying. */
export function numbersInText(source: string, language: CaptionLanguage | null = null): Set<number> {
  // Fractions are read before NFD, which would leave them alone anyway; accents only matter to words.
  const text = plain(source);
  const found = new Set<number>();
  for (const n of digitNumbers(text)) for (const v of [...n.readings, ...n.parts]) if (Number.isFinite(v)) found.add(v);
  const articles = language ? ARTICLES[language] : new Set([...ARTICLES.it, ...ARTICLES.en, ...ARTICLES.ro]);
  let run: number | null = null;
  const close = () => {
    if (run !== null) found.add(run);
    run = null;
  };
  for (const word of text.match(/\p{L}+|[.,;:\n]/gu) ?? []) {
    if (articles.has(word)) found.add(1);
    const italian = ITALIAN.get(word);
    if (italian !== undefined) found.add(italian);
    const foreign = FOREIGN[word];
    if (foreign !== undefined) {
      found.add(foreign);
      run = (run ?? 0) + foreign;
    } else if (HUNDRED.has(word)) {
      run = (run || 1) * 100;
      found.add(run);
    } else if (!JOINERS.has(word)) close();
  }
  close();
  return found;
}

/** The first number of an AI's Italian text that the source does not have; null when all are there. */
export function unknownNumber(text: string, known: ReadonlySet<number>): string | null {
  const t = plain(text);
  for (const n of digitNumbers(t)) {
    // «Farina 00» is a name, not a dose.
    if (/^0+$/.test(n.raw)) continue;
    if (!n.readings.some((v) => known.has(v))) return n.raw;
  }
  const words = t.match(/\p{L}+/gu) ?? [];
  for (const [i, word] of words.entries()) {
    if (ARTICLES.it.has(word)) {
      // Only an article that opens the text counts something («un uovo»).
      if (i === 0 && !VAGUE.has(words[1] ?? "") && !known.has(1)) return word;
      continue;
    }
    const value = ITALIAN.get(word);
    if (value !== undefined && !known.has(value)) return word;
  }
  return null;
}

/**
 * An ingredient line written by the AI, checked: the same line when its numbers are in the source,
 * otherwise only the food, without a dose («Questa dose non è nel testo: controllala»).
 */
export function checkedIngredientLine(line: string, known: ReadonlySet<number>): { line: string; dropped: boolean } {
  if (unknownNumber(line, known) === null) return { line, dropped: false };
  const parsed = parseIngredientLine(line);
  let name = parsed.name.trim();
  // A number the reader left in the name goes too («uova grandi 3»).
  if (name && unknownNumber(name, known) !== null) name = name.replace(/[\d½¼¾⅓⅔⅛][\d.,/]*/gu, " ").replace(/\s+/g, " ").trim();
  return { line: name || line.replace(/[\d½¼¾⅓⅔⅛][\d.,/]*/gu, " ").replace(/\s+/g, " ").trim(), dropped: true };
}
