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
const ABBR_STOP = /(\p{N}\s?)(\p{L}{1,3}|°\s?[Cc]?)\.(?=\s*[\p{Ll},;:)])/gu;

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

/** The words around a match decide what it means, and here most of them are prepositions. */
const words = (list: string) => `(?:${list.replaceAll(" ", "|")})(?!\\p{L})`;

const GLYPHS: Record<string, string> = { "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅛": "1/8" };
const PARTS: Record<string, string> = { "1/2": "mezzo", "1/3": "un terzo", "2/3": "due terzi", "1/4": "un quarto", "3/4": "tre quarti", "1/8": "un ottavo" };

/** «per 3/4 con l'impasto», «1/3 della farina»: a part of something, with no measure after it. */
const SURELY_PART = new RegExp(String.raw`^(?:$|[^\p{L}\s]|\s(?:[^\p{L}]|${words("di del dello della dei degli delle e o con in a per")}|dell['’]))`, "iu");
/** «Parte 1/2: impasto» counts the parts. */
const COUNTED = /(?:^|[^\p{L}])(?:parte|passo|passaggio|fase|step|giorno|foto|pagina|ricetta|turno)\s$/iu;
/** «1/2 cipolla», «1/2 limone»: only -a and -o tell the gender (and a few usual words in -e). «1/2 uova» is one or two, «1/2 alla volta» is neither. */
const HALF_OF = new RegExp(String.raw`^\s(?!${words("a da la alla dalla della nella sulla una sopra senza ancora prima o lo allo dallo dello nello sullo uno sotto dopo quando uova dita paia")})(?:\p{L}+([ao])|(limone|melone|peperone)|(dose))(?!\p{L})`, "iu");

const FRACTION = new RegExp(
  String.raw`${BEFORE}(?:(\d+)(?:\s|(?=[½⅓⅔¼¾⅛])))?([1-3]/[2348]|[½⅓⅔¼¾⅛])(?![\p{N}/–—-])(?:\s?(${ABBR})|\s?(${Object.keys(MEASURES).join("|")})(?![\p{L}\p{N}]))?`,
  "giu",
);

function fractions(text: string): string {
  return text.replace(FRACTION, (all: string, whole: string | undefined, written: string, abbr: string | undefined, word: string | undefined, at: number) => {
    const u = abbr ? UNITS[unitKey(abbr)]! : word ? MEASURES[word.toLowerCase()]! : null;
    const part = GLYPHS[written] ?? written;
    const said = PARTS[part];
    if (!said || COUNTED.test(text.slice(0, at))) return all;
    const half = part === "1/2";
    if (whole !== undefined) {
      // «1½ cipolla» would need the gender and the plural of any noun.
      if (!u) return all;
      return `${whole === "1" ? u.one : `${whole} ${u.many}`} e ${half && u.feminine ? "mezza" : said}`;
    }
    if (u) {
      // «1/2 cucchiai», «3/4 minuti», «1/2 min» often mean «1 or 2», «3 or 4». A «½» cannot.
      const plural = word !== undefined && u.one.split(/[ ']/)[1] !== word.toLowerCase();
      if (written === part && (plural || u === MINUTE)) return all;
      return half ? u.half : `${said} ${u.of}`;
    }
    const rest = text.slice(at + all.length);
    if (!half) return SURELY_PART.test(rest) ? said : all;
    const next = HALF_OF.exec(rest);
    if (!next) return all;
    return next[1]?.toLowerCase() === "a" || next[3] ? "mezza" : "mezzo";
  });
}

const RANGE = new RegExp(String.raw`${BEFORE}(${NUM})(?:\s?(${ABBR}))?(\s?)[-–—](\s?)(${NUM})(?![\p{N}/–—-]|[.,]\p{N})(?:\s?(${ABBR}))?`, "giu");
/** After these «da 10 a 15» is not Italian («per da 10 a 15 minuti»): «per 10, fino a 15 minuti». */
const PREPOSITION = /(?:^|[^\p{L}])(?:a|ai|alle|di|dei|delle|in|nei|nelle|per|con|su|sui|sulle|circa|altri|altre|ogni|i|gli|le|dopo|oltre|almeno)\s$/iu;
/** These already open the interval: «da 10-15» → «da 10 a 15», «tra i 10-15» → «tra i 10 e i 15». */
const OPENED = /(?:^|[^\p{L}])(?:(da|dai|dalle)|(?:tra|fra)(?:\s(i|le|gli))?)\s$/iu;
const CLOSES: Record<string, string> = { da: "a", dai: "ai", dalle: "alle" };

function ranges(text: string): string {
  return text.replace(RANGE, (all: string, from: string, unit1: string | undefined, gap1: string, gap2: string, to: string, unit2: string | undefined, at: number) => {
    const key = unit2 ? unitKey(unit2) : null;
    // «180°-200°C» is a range; «250 g - 3 uova» and «passo 2 - 3 uova» are not.
    if (unit1 && (!key || (unitKey(unit1) !== key && !(unitKey(unit1) === "°" && key === "°c")))) return all;
    if (!key && (gap1 || gap2)) return all;
    if (key === "°" && !isTemperature(to, text, at, at + all.length)) return all;
    const first = spokenNumber(from, key ?? "");
    const end = spokenNumber(to, key ?? "");
    if (first === null || end === null || !(decimal(first) < decimal(end))) return all;
    const last = key ? quantity(to, key)! : end;
    const before = text.slice(0, at);
    const opened = OPENED.exec(before);
    if (opened) return `${first} ${opened[1] ? CLOSES[opened[1].toLowerCase()] : opened[2] ? `e ${opened[2].toLowerCase()}` : "e"} ${last}`;
    // «3 o 4», but never «20 o 40»: what lies between would be lost.
    if (/^\d+$/.test(first) && /^\d+$/.test(end) && Number(end) - Number(first) === 1) return `${first} o ${last}`;
    if (/(?:^|[^\p{L}])fino a\s$/iu.test(before)) return all;
    return PREPOSITION.test(before) ? `${first}, fino a ${last}` : `da ${first} a ${last}`;
  });
}

const AFTER_DEGREES = new RegExp(
  String.raw`^\s?(?:$|[^\p{L}\p{N}\s]|${words("e ed o a ad in con per da di su fino finché poi quindi circa ma mentre quando dopo se senza nel nella sul sulla ventilato ventilata statico statica")})`,
  "iu",
);
const ORDINAL = /(?:^|[^\p{L}])(?:(?:il|al|del|dal|nel|sul|lo|la|alla|ogni)\s|l['’])$/iu;
/** A bare ° also writes «1° impasto» and «al 25° minuto»: a temperature starts at 20, and no noun follows it. */
function isTemperature(n: string, text: string, start: number, end: number): boolean {
  return decimal(n) >= 20 && !ORDINAL.test(text.slice(0, start)) && AFTER_DEGREES.test(text.slice(end));
}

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
  let out = tidy(text);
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
  return out.replace(QUANTITY, (all: string, n: string, written: string, at: number, whole: string) => {
    const key = unitKey(written);
    if (key === "°" && !isTemperature(n, whole, at, at + all.length)) return all;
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
