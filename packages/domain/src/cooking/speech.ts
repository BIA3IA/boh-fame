/**
 * A step as a voice should say it: units, fractions and ranges in words («200 g» → «200 grammi»,
 * «3-4 min» → «3 o 4 minuti», «q.b.» → «quanto basta»). Only for listening: the text on screen
 * never changes. What is not recognised stays as written, since steps also come from other
 * people's sites and a wrong guess about a quantity is worse than a clumsy reading.
 */

interface Unit {
  /** «un grammo», «un'ora»: a voice reads a bare «1» as «uno». */
  one: string;
  many: string;
  /** After «mezzo» and «un quarto»: «mezzo litro», «mezz'ora», «un quarto d'ora». */
  half: string;
  of: string;
  /** «un litro e mezzo», «un'ora e mezza». */
  feminine?: boolean;
}

const unit = (name: string, plural: string): Unit => ({ one: `un ${name}`, many: plural, half: `mezzo ${name}`, of: `di ${name}` });
const measure = (name: string, plural: string): Unit =>
  name.endsWith("a") ? { one: `una ${name}`, many: plural, half: `mezza ${name}`, of: `di ${name}`, feminine: true } : unit(name, plural);

const GRAM = unit("grammo", "grammi");
const MINUTE = unit("minuto", "minuti");
const DEGREE = unit("grado", "gradi");

/** Abbreviations, lower case and without their full stop. */
const UNITS: Record<string, Unit> = {
  mg: unit("milligrammo", "milligrammi"),
  g: GRAM,
  gr: GRAM,
  kg: unit("chilo", "chili"),
  ml: unit("millilitro", "millilitri"),
  cl: unit("centilitro", "centilitri"),
  dl: unit("decilitro", "decilitri"),
  l: unit("litro", "litri"),
  mm: unit("millimetro", "millimetri"),
  cm: unit("centimetro", "centimetri"),
  min: MINUTE,
  h: { one: "un'ora", many: "ore", half: "mezz'ora", of: "d'ora", feminine: true },
  "°c": DEGREE,
  "°": DEGREE,
};

/** Measures written in full: they need nothing, except next to a fraction («1 1/2 cucchiai»). */
const MEASURES: Record<string, Unit> = {};
for (const [one, many] of [
  ["cucchiaio", "cucchiai"],
  ["cucchiaino", "cucchiaini"],
  ["bicchiere", "bicchieri"],
  ["bicchierino", "bicchierini"],
  ["tazza", "tazze"],
  ["tazzina", "tazzine"],
  ["litro", "litri"],
  ["chilo", "chili"],
  ["bustina", "bustine"],
] as const) {
  MEASURES[one] = MEASURES[many] = measure(one, many);
}
MEASURES.ora = MEASURES.ore = UNITS.h!;

const NUM = String.raw`\d+(?:[.,]\d+)?`;
/** Not in the middle of a word, a longer number, a fraction, a date or a code. */
const BEFORE = String.raw`(?<![\p{L}\p{N}.,/–—-])`;
const ABBR = String.raw`(?:mg|kg|gr|g|ml|cl|dl|mm|cm|min|h|l(?!['’])|°\s?C|°)(?![\p{L}\p{N}/])`;
/** The full stop of «10 min. a fuoco basso», not the one that closes a sentence. (No «i» flag: it would make \p{Ll} match capitals.) */
const ABBR_STOP = /(\d\s?)(\p{L}{1,3}|°\s?[Cc]?)\.(?=\s*[\p{Ll},;:)])/gu;

const unitKey = (written: string) => written.toLowerCase().replace(/\s/g, "");
const decimal = (n: string) => Number(n.replace(",", "."));

/** The number as said before `key`, or null when it is not clear which number it is. */
function spokenNumber(n: string, key: string): string | null {
  // «1.500 g» is one thousand five hundred; «1.500 kg» could be either, so nobody decides.
  if (/^\d{1,3}\.\d{3}$/.test(n)) return key === "g" || key === "gr" || key === "ml" ? n.replace(".", "") : null;
  return n.replace(".", ",");
}

function quantity(n: string, key: string): string | null {
  const u = UNITS[key]!;
  const said = spokenNumber(n, key);
  if (said === null) return null;
  return said === "1" ? u.one : `${said} ${u.many}`;
}

const GLYPHS: Record<string, string> = { "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅛": "1/8" };
const PARTS: Record<string, string> = { "1/3": "un terzo", "2/3": "due terzi", "1/4": "un quarto", "3/4": "tre quarti", "1/8": "un ottavo" };

/** «3/4 cucchiai» and «2/3 minuti» often mean «3 or 4»: three quarters only where nothing else fits. */
const SURELY_PART = /^(?:$|[^\p{L}\s]|\s(?:[^\p{L}]|(?:di|del|dello|della|dei|degli|delle|e|o|con|in|a|per)(?!\p{L})|dell['’]))/iu;

const FRACTION = new RegExp(String.raw`${BEFORE}(?:(\d+)\s)?([1-3]/[2348])(?![\p{N}/–—-])(?:\s?(${ABBR})|\s(${Object.keys(MEASURES).join("|")})(?![\p{L}\p{N}]))?`, "giu");

function fractions(text: string): string {
  return text.replace(FRACTION, (all: string, whole: string | undefined, part: string, abbr: string | undefined, word: string | undefined, at: number) => {
    const u = abbr ? UNITS[unitKey(abbr)]! : word ? MEASURES[word.toLowerCase()]! : null;
    const half = part === "1/2";
    if (!half && !PARTS[part]) return all;
    if (whole === undefined && (part === "2/3" || part === "3/4")) {
      const plural = word !== undefined && u!.one.split(/[ ']/)[1] !== word.toLowerCase();
      if (plural || u === MINUTE || (!u && !SURELY_PART.test(text.slice(at + all.length)))) return all;
    }
    if (whole !== undefined) {
      const count = u ? (whole === "1" ? u.one : `${whole} ${u.many}`) : whole;
      return `${count} e ${half ? (u?.feminine ? "mezza" : "mezzo") : PARTS[part]}`;
    }
    if (u) return half ? u.half : `${PARTS[part]} ${u.of}`;
    // «1/2 cipolla»: the ending of the next word is the only hint of the gender.
    return half ? (/^\s\p{L}+a(?!\p{L})/u.test(text.slice(at + all.length)) ? "mezza" : "mezzo") : PARTS[part]!;
  });
}

const RANGE = new RegExp(String.raw`${BEFORE}(${NUM})(?:\s?(${ABBR}))?(\s?)[-–—](\s?)(${NUM})(?![\p{N}/–—-]|[.,]\p{N})(?:\s?(${ABBR}))?`, "giu");
/** After these «da 10 a 15» is not Italian («per da 10 a 15 minuti»): «per 10 o 15 minuti». */
const PREPOSITION = /(?:^|[^\p{L}])(?:a|ai|di|da|in|per|con|su|circa|altri|altre|ogni|i|gli|le|dopo)\s$/iu;

function ranges(text: string): string {
  return text.replace(RANGE, (all: string, from: string, unit1: string | undefined, gap1: string, gap2: string, to: string, unit2: string | undefined, at: number) => {
    const key = unit2 ? unitKey(unit2) : null;
    // «180°-200°C» is a range; «250 g - 3 uova» and «passo 2 - 3 uova» are not.
    if (unit1 && (!key || (unitKey(unit1) !== key && !(unitKey(unit1) === "°" && key === "°c")))) return all;
    if (!key && (gap1 || gap2)) return all;
    if (key === "°" && !isTemperature(to)) return all;
    if (!(decimal(from) < decimal(to))) return all;
    const first = key ? spokenNumber(from, key) : from;
    const last = key ? quantity(to, key) : to;
    if (first === null || last === null) return all;
    const either = decimal(to) - decimal(from) === 1 || PREPOSITION.test(text.slice(0, at));
    return either ? `${first} o ${last}` : `da ${first} a ${last}`;
  });
}

/** «1° impasto» is «primo»: a bare ° is a temperature only from 20 up. */
const isTemperature = (n: string) => decimal(n) >= 20;

/** «1 h 30 min», «1 h e 30 minuti», and «1h30» without a space («1 h 30 g» is something else). */
const HOURS_MINUTES = new RegExp(String.raw`${BEFORE}(\d{1,2})(?:\s?h\s?(?:e\s)?(\d{1,2})\s?min(?:ut[oi])?(?!\p{L})|h([0-5]\d)(?![\p{L}\p{N}/°–—-]|[.,]\p{N}))`, "giu");
const QUANTITY = new RegExp(String.raw`${BEFORE}(${NUM})\s?(${ABBR})`, "giu");
const TO_TASTE = /(?<![\p{L}\p{N}])q\.?\s?b(?:(\.)|(?![\p{L}\p{N}]))/giu;

/** Line breaks, double and non-breaking spaces, invisible characters: leftovers of a web page. */
const tidy = (text: string) =>
  text
    .replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The text to say for a step, a section or a timer. Pure: same text in, same text out. */
export function speakableText(text: string): string {
  let out = tidy(text).replace(/(\d?)([½⅓⅔¼¾⅛])/g, (_, n: string, glyph: string) => `${n}${n ? " " : ""}${GLYPHS[glyph]}`);
  out = out.replace(TO_TASTE, (all: string, dot: string | undefined, at: number) => {
    const closes = dot !== undefined && /^(?:$|\s+[^\p{Ll}\s])/u.test(out.slice(at + all.length));
    return `quanto basta${closes ? "." : ""}`;
  });
  out = out.replace(ABBR_STOP, (all: string, n: string, written: string) => (unitKey(written) in UNITS ? n + written : all));
  out = fractions(out);
  out = ranges(out);
  out = out.replace(HOURS_MINUTES, (_, h: string, spaced: string | undefined, glued: string | undefined) => {
    const minutes = Number(spaced ?? glued);
    return `${quantity(h, "h")}${minutes ? ` e ${quantity(String(minutes), "min")}` : ""}`;
  });
  return out.replace(QUANTITY, (all: string, n: string, written: string) => {
    const key = unitKey(written);
    if (key === "°" && !isTemperature(n)) return all;
    return quantity(n, key) ?? all;
  });
}

/** About 12 seconds of speech: some versions of Chrome go silent after 15 in one go. */
export const MAX_SPOKEN_CHARS = 160;

/** The text in sentences, and a long sentence at its commas (or between words), for a voice to say one by one. */
export function speechSentences(text: string, max = MAX_SPOKEN_CHARS): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[.!?…])\s+(?=[^\p{Ll}\p{N}\s])/u)) {
    let rest = sentence.trim();
    while (rest.length > max) {
      const head = rest.slice(0, max + 1);
      const pause = Math.max(...[", ", "; ", ": ", ". "].map((p) => head.lastIndexOf(p)));
      const cut = pause > 0 ? pause + 1 : head.lastIndexOf(" ");
      if (cut <= 0) break;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}
