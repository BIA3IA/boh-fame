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
for (const w of ["dozzina", "dozzine"]) ITALIAN.set(w, 12);
for (const w of ["paio", "coppia"]) ITALIAN.set(w, 2);

/** English and Romanian, without accents: here a number can be several words («two hundred fifty»). */
const FOREIGN: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  half: 0.5, quarter: 0.25, dozen: 12, couple: 2, pair: 2,
  doi: 2, doua: 2, trei: 3, patru: 4, cinci: 5, sase: 6, sapte: 7, opt: 8, noua: 9, zece: 10, unsprezece: 11, doisprezece: 12, douasprezece: 12,
  cincisprezece: 15, douazeci: 20, treizeci: 30, patruzeci: 40, cincizeci: 50, saizeci: 60, saptezeci: 70, optzeci: 80, nouazeci: 90,
  jumatate: 0.5, sfert: 0.25, duzina: 12, duzini: 12, pereche: 2,
};
const HUNDRED = new Set(["hundred", "suta", "sute"]);
const JOINERS = new Set(["and", "si"]);

/** «Un litro e mezzo», «two and a half cups», «un'ora e un quarto»: what is added to the number before. */
const PARTS: Record<string, number> = { mezzo: 0.5, mezza: 0.5, half: 0.5, jumatate: 0.5, quarto: 0.25, quarter: 0.25, sfert: 0.25 };
const SUM_JOINERS = new Set(["e", ...JOINERS]);
/** «Tre quarti di litro», «two thirds of a cup». */
const DIVIDED: Record<string, number> = { quarto: 4, quarti: 4, quarter: 4, quarters: 4, sfert: 4, sferturi: 4, terzo: 3, terzi: 3, third: 3, thirds: 3, treime: 3, treimi: 3 };
const DOZENS = new Set(["dozzina", "dozzine", "dozen", "duzina", "duzini"]);

const ARTICLES: Record<CaptionLanguage, ReadonlySet<string>> = {
  it: new Set(["un", "uno", "una"]),
  en: new Set(["a", "an", "one"]),
  ro: new Set(["un", "o", "una", "unu"]),
};
/** «Un pizzico», «un filo»: a way of saying it, not a count anyone could have made up. */
const VAGUE = new Set(["pizzico", "pizzichino", "filo", "goccio", "goccia", "po", "manciata", "manciatina", "ciuffo", "ciuffetto", "spolverata", "presa", "punta", "noce", "paio", "coppia", "dozzina"]);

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

const DIGITS = /(\d+)\s+(?:(?:e|and|si)\s+)?(\d)\s*\/\s*(\d{1,2})(?!\d)|(\d+)\s*\/\s*(\d+)|(?:(\d+)\s*(?:(?:e|and|si)\s+)?)?([½¼¾⅓⅔⅛])|\d+(?:[.,]\d+)*/gu;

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

interface Word {
  text: string;
  start: number;
  end: number;
}
const wordsOf = (text: string): Word[] => [...text.matchAll(/\d+(?:[.,]\d+)?|\p{L}+|[^\s\p{L}\d]/gu)].map((m) => ({ text: m[0], start: m.index, end: m.index + m[0].length }));
const isArticle = (word: string | undefined) => word !== undefined && Object.values(ARTICLES).some((set) => set.has(word));
function valuesOf(word: string): number[] {
  if (/^\d/.test(word)) return readings(word);
  const value = ITALIAN.get(word) ?? FOREIGN[word] ?? (isArticle(word) ? 1 : undefined);
  return value === undefined ? [] : [value];
}

/** The amounts said in two pieces, with the two words that say them: the unit may be in between. */
function sums(text: string): { value: number; words: [Word, Word] }[] {
  const words = wordsOf(text);
  const out: { value: number; words: [Word, Word] }[] = [];
  for (const [i, last] of words.entries()) {
    const part = PARTS[last.text];
    if (part === undefined) continue;
    let j = i - 1;
    if (isArticle(words[j]?.text)) j--;
    if (!SUM_JOINERS.has(words[j]?.text ?? "")) continue;
    for (let k = j - 1; k >= Math.max(0, j - 3); k--) {
      const first = words[k]!;
      if (/^[^\p{L}\d]/u.test(first.text)) break;
      const values = valuesOf(first.text);
      for (const v of values) out.push({ value: round(v + part), words: [first, last] });
      if (values.length) break;
    }
  }
  return out;
}

/** «Tre quarti», «mezza dozzina», «two dozen»: a number that changes the word after it. */
function products(text: string): number[] {
  const words = wordsOf(text);
  return words.flatMap(({ text: word }, i) => {
    const before = isArticle(words[i - 1]?.text) && valuesOf(words[i - 2]?.text ?? "").length ? words[i - 2] : words[i - 1];
    const values = before ? valuesOf(before.text) : [];
    if (DOZENS.has(word)) return values.map((v) => round(v * 12));
    const by = DIVIDED[word];
    return by === undefined ? [] : [...values, 1].map((v) => round(v / by));
  });
}

const HOUR_WORD = String.raw`(?:ore|ora|orett[ae]|h|hrs?|hours?)(?!\p{L})`;
const HOUR = new RegExp(String.raw`(?<!\p{L})${HOUR_WORD}`, "gu");
/**
 * «Uova 3,1 ora» is a list: 3 eggs, 1 hour. Before the hours a comma and one digit are a decimal only
 * for the half («1,5 ore») and after a zero («0,3 h»). Otherwise both readings stay («1,2 ore»).
 */
const LIST_COMMA = new RegExp(String.raw`(?<=\d)(?<!(?<!\d)0),(?=[0-46-9][^\S\n]*${HOUR_WORD})`, "gu");
const COMMA_HOURS = new RegExp(String.raw`(?<![\d.,])(\d{1,2}),([0-46-9])(?=[^\S\n]*${HOUR_WORD})`, "gu");
const HOUR_PART = /^\s*(?:e|and|si)\s+(?:(?:a|un|o)\s+)?(?:mezz[oa]|half|jumatate|quarto|quarter|sfert)(?!\p{L})/u;
/** «2 ore e 1/2», «2 ore e ½», «un'ora e tre quarti»: a fraction of an hour said after the word. */
const HOUR_FRACTION = /^[^\S\n]*(?:e|and|si)[^\S\n]+(?:([½¼¾⅓⅔⅛])|([1-3])[^\S\n]*\/[^\S\n]*([234])(?!\d)|(?:tre|three|trei)[^\S\n]+(?:quarti|quarters|sferturi)(?!\p{L}))/u;
/** «Tre quarti d'ora», «three quarters of an hour»: not a quarter, one or three. */
const FRACTION_OF_HOUR =
  /(?<!(?:^|\s)(?:e|and|si)\s+)(?<![\p{L}\d])([\p{L}\d]+)[^\S\n]+(quart[oi]|quarters?|sfert(?:uri)?|terz[oi]|thirds?|treim[ei])[^\S\n]+(?:(?:di?|of|de|din)[^\S\n]+)?(?:(?:an?|un|o)[^\S\n]+)?$/u;
/** «Two and a half hours», «due e mezza ore»: the sum, not its pieces. */
const HOURS_AND_PART = /(?<![\p{L}\d.,])([\p{L}\d]+)[^\S\n]+(?:e|and|si)[^\S\n]+(?:(?:an?|un|o)[^\S\n]+)?(mezz[oa]|half|jumatate|quarto|quarter|sfert)[^\S\n]+$/u;
/** The last three words before the hours: a comma or a colon ends them, unless it is inside a number («1,5 ore», «1:30 h»). */
const BEFORE_HOUR = /(?:(?:[^\s,;:]|(?<=\d),(?=\d))+[^\S\n]+){0,2}(?:[^\s,;:]|(?<=\d),(?=\d)|(?<=\d):(?=[0-5]\d(?!\d)))*[^\S\n]*$/u;
/** «1.30 h», «1,30 ore», «1:30 h», also in a range («1.30-2 ore»): two digits up to 59 are minutes. One digit is a decimal («1.3 ore» is 78 minutes). */
const HOURS_AND_MINUTES = /(?<![\d.,:])(\d{1,2})([.,:])([0-5]\d)(?=[^\S\n]*(?:[-–].*)?$)/gu;

/** The numbers said right before a word for hours: «1.5 hours», «mezz'ora», «un'ora e mezza», «tre quarti d'ora». */
export function hoursInText(source: string, language: CaptionLanguage | null = null): Set<number> {
  const said = plain(source);
  const text = said.replace(LIST_COMMA, ", ");
  const found = new Set<number>();
  for (const m of said.matchAll(COMMA_HOURS)) found.add(+`${m[1]}.${m[2]}`);
  for (const m of text.matchAll(HOUR)) {
    const head = text.slice(Math.max(0, m.index - 60), m.index);
    const tail = text.slice(m.index + m[0].length);
    const of = FRACTION_OF_HOUR.exec(head);
    const counted = of ? valuesOf(of[1]!) : [];
    if (of && counted.length) {
      for (const n of counted) found.add(round(n / DIVIDED[of[2]!]!));
      continue;
    }
    const sum = HOURS_AND_PART.exec(head);
    const whole = sum ? valuesOf(sum[1]!) : [];
    if (sum && whole.length) {
      for (const n of whole) found.add(round(n + PARTS[sum[2]!]!));
      continue;
    }
    const before = (BEFORE_HOUR.exec(head)?.[0] ?? "").replace(HOURS_AND_MINUTES, (all, hours: string, mark: string, minutes: string) => {
      found.add(round(+hours + +minutes / 60));
      // «1.25 hours» and «1,50 ore» are as often a quarter and a half: both readings stay.
      if (mark !== ":") return minutes === "25" || minutes === "50" ? all : " ";
      // «Giorno 1:12 ore di lievitazione» is a label and 12 hours: only the usual quarters are surely minutes.
      return /^(?:00|15|30|45)$/.test(minutes) ? " " : ` ${minutes}`;
    });
    const numbers = numbersInText(before + m[0] + (HOUR_PART.exec(tail)?.[0] ?? ""), language);
    for (const n of numbers) found.add(n);
    const more = HOUR_FRACTION.exec(tail);
    if (more) {
      const part = more[1] ? FRACTIONS[more[1]]! : more[2] ? +more[2] / +more[3]! : 0.75;
      for (const n of numbers) found.add(round(n + part));
    }
  }
  return found;
}

/** Every number the source text may be saying. */
export function numbersInText(source: string, language: CaptionLanguage | null = null): Set<number> {
  // Fractions are read before NFD, which would leave them alone anyway; accents only matter to words.
  const text = plain(source);
  const found = new Set<number>();
  // «Uova 3,1 ora» may say 3 and 1 as well as 3,1.
  for (const n of [...digitNumbers(text), ...digitNumbers(text.replace(LIST_COMMA, ", "))]) for (const v of [...n.readings, ...n.parts]) if (Number.isFinite(v)) found.add(v);
  for (const { value } of sums(text)) found.add(value);
  for (const value of products(text)) found.add(value);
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

/**
 * The first number of an AI's Italian text that the source does not have; null when all are there.
 * `dose`: the text is an ingredient, where an article that opens it counts something («un uovo»). In a
 * passage it does not («Una volta cotta la pasta», «Uno alla volta»).
 */
export function unknownNumber(text: string, known: ReadonlySet<number>, { dose = false }: { dose?: boolean } = {}): string | null {
  let t = plain(text);
  // «Un litro e mezzo» for «1,5 l»: the sum is there, its two pieces need not be.
  for (const sum of sums(t)) {
    if (known.has(sum.value)) for (const w of sum.words) t = t.slice(0, w.start) + "_".repeat(w.end - w.start) + t.slice(w.end);
  }
  for (const n of digitNumbers(t)) {
    // «Farina 00» is a name, not a dose.
    if (/^0+$/.test(n.raw)) continue;
    if (!n.readings.some((v) => known.has(v))) return n.raw;
  }
  const words = t.match(/\p{L}+|_+/gu) ?? [];
  for (const [i, word] of words.entries()) {
    if (ARTICLES.it.has(word)) {
      if (dose && i === 0 && !VAGUE.has(words[1] ?? "") && !known.has(1)) return word;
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
  const unknown = (text: string) => unknownNumber(text, known, { dose: true }) !== null;
  if (!unknown(line)) return { line, dropped: false };
  let name = line;
  // Until nothing in what is left reads as a dose: neither a number of the AI's nor a piece of one.
  for (let i = 0; i < 4; i++) {
    const parsed = parseIngredientLine(name);
    if (i > 0 && parsed.quantityMin === null && !unknown(name)) break;
    name = parsed.name.trim() || name;
    if (unknown(name)) name = withoutDigits(name);
  }
  return { line: name || withoutDigits(line), dropped: true };
}

const withoutDigits = (text: string) =>
  text
    .replace(/[\d½¼¾⅓⅔⅛][\d.,/]*/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^ed?\s+/i, "");
