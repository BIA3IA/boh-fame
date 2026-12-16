import type { Unit } from "@boh/contracts";
import { D, parseItalianNumber, toDecimalString } from "./decimal.ts";

/**
 * Ingredient line parser (spec §9.2): Italian decimal comma, fractions, Unicode
 * halves/quarters, ranges, unitless counts, "q.b." and common plurals.
 *
 * The parser never invents a quantity: a line without a number stays
 * "unspecified", "q.b." stays "to_taste". The raw text is always kept by the
 * caller, so nothing here has to be lossless.
 */

export type QuantityKind = "exact" | "range" | "to_taste" | "unspecified";

export interface ParsedIngredientLine {
  rawText: string;
  quantityKind: QuantityKind;
  quantityMin: string | null;
  quantityMax: string | null;
  /** Measurable unit when known (g/ml/piece...). null with a unitText means a culinary unit. */
  unit: Unit | null;
  /** Culinary unit as written, singular form ("cucchiaio", "spicchio"). */
  unitText: string | null;
  /** Ingredient name as written, without quantity, unit and notes. */
  name: string;
  preparationNote: string | null;
  optional: boolean;
}

const METRIC: Record<string, { unit: Unit; factor: string }> = {
  mg: { unit: "mg", factor: "1" },
  g: { unit: "g", factor: "1" },
  gr: { unit: "g", factor: "1" },
  grammo: { unit: "g", factor: "1" },
  grammi: { unit: "g", factor: "1" },
  kg: { unit: "kg", factor: "1" },
  chilo: { unit: "kg", factor: "1" },
  chili: { unit: "kg", factor: "1" },
  chilogrammo: { unit: "kg", factor: "1" },
  chilogrammi: { unit: "kg", factor: "1" },
  ml: { unit: "ml", factor: "1" },
  millilitro: { unit: "ml", factor: "1" },
  millilitri: { unit: "ml", factor: "1" },
  cl: { unit: "cl", factor: "1" },
  centilitro: { unit: "cl", factor: "1" },
  centilitri: { unit: "cl", factor: "1" },
  // No "dl" in the unit table: decilitres are converted exactly to millilitres.
  dl: { unit: "ml", factor: "100" },
  decilitro: { unit: "ml", factor: "100" },
  decilitri: { unit: "ml", factor: "100" },
  l: { unit: "l", factor: "1" },
  lt: { unit: "l", factor: "1" },
  litro: { unit: "l", factor: "1" },
  litri: { unit: "l", factor: "1" },
};

/** Culinary units: singular → plural. Recognized only before "di"/"d'"/"da" to avoid "4 noci". */
export const CULINARY_UNITS: Record<string, string> = {
  cucchiaio: "cucchiai",
  cucchiaino: "cucchiaini",
  tazza: "tazze",
  tazzina: "tazzine",
  bicchiere: "bicchieri",
  spicchio: "spicchi",
  foglia: "foglie",
  rametto: "rametti",
  ciuffo: "ciuffi",
  pizzico: "pizzichi",
  fetta: "fette",
  fettina: "fettine",
  mazzetto: "mazzetti",
  bustina: "bustine",
  busta: "buste",
  confezione: "confezioni",
  barattolo: "barattoli",
  scatola: "scatole",
  vasetto: "vasetti",
  noce: "noci",
  panetto: "panetti",
  cubetto: "cubetti",
  manciata: "manciate",
  goccio: "gocci",
  filo: "fili",
  costa: "coste",
  gambo: "gambi",
  foglio: "fogli",
  rotolo: "rotoli",
  lattina: "lattine",
  pezzo: "pezzi",
  dado: "dadi",
  bicchierino: "bicchierini",
  cespo: "cespi",
  mestolo: "mestoli",
};
const CULINARY_LOOKUP = new Map<string, string>();
for (const [singular, plural] of Object.entries(CULINARY_UNITS)) {
  CULINARY_LOOKUP.set(singular, singular);
  CULINARY_LOOKUP.set(plural, singular);
}

const NUMBER_WORDS: Record<string, string> = {
  un: "1",
  uno: "1",
  una: "1",
  "un'": "1",
  mezzo: "0.5",
  mezza: "0.5",
  due: "2",
  tre: "3",
  quattro: "4",
  cinque: "5",
  sei: "6",
  sette: "7",
  otto: "8",
  nove: "9",
  dieci: "10",
  dodici: "12",
};

const NUM = String.raw`(?:\d+\s*\/\s*\d+|\d+(?:[.,]\d+)*(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔])`;
const NUM_RE = new RegExp(`^(${NUM})`);
const RANGE_RE = new RegExp(`^(?:da\\s+)?(${NUM})\\s*(?:-|–|—|a|o)\\s*(${NUM})(?=\\s|$|[a-zA-Z])`, "i");

const TO_TASTE_RE = /\b(?:q\.\s?b\.?|qb|quanto\s+basta|a\s+piacere)(?=\s|$|[,.;)])/i;
const OPTIONAL_RE = /\(?\b(?:facoltativ[oaie]|opzional[ei])\b\)?/i;

function normalizeSpaces(s: string): string {
  return s.replace(/[’`´]/g, "'").replace(/\s+/g, " ").trim();
}

function parseNumberToken(token: string): D | null {
  const word = NUMBER_WORDS[token.toLowerCase()];
  if (word) return new D(word);
  return parseItalianNumber(token);
}

interface Leading {
  min: D;
  max: D;
  rest: string;
}

function readLeadingQuantity(text: string): Leading | null {
  const range = RANGE_RE.exec(text);
  if (range) {
    const a = parseNumberToken(range[1]!);
    const b = parseNumberToken(range[2]!);
    if (a && b && a.lte(b)) return { min: a, max: b, rest: text.slice(range[0].length).trim() };
  }
  const num = NUM_RE.exec(text);
  if (num) {
    const n = parseNumberToken(num[1]!);
    if (n) {
      let rest = text.slice(num[0].length).trim();
      // "1 e mezzo cucchiaio", "1 e 1/2"
      const half = /^e\s+mezz[oa]\b/i.exec(rest);
      if (half) return { min: n.plus("0.5"), max: n.plus("0.5"), rest: rest.slice(half[0].length).trim() };
      return { min: n, max: n, rest };
    }
  }
  const word = /^(un'|[a-zà]+)\s*/i.exec(text);
  if (word) {
    const w = word[1]!.toLowerCase();
    const value = NUMBER_WORDS[w];
    if (value) {
      const rest = text.slice(word[0].length).trim();
      if (rest === "") return null;
      // "mezzo limone", "un uovo", "un cucchiaio di"
      return { min: new D(value), max: new D(value), rest };
    }
  }
  return null;
}

function stripOf(rest: string): string {
  return rest.replace(/^(?:di|d')\s*/i, "").trim();
}

/** "(16 g)" or "da 16 g" right after a culinary unit: the package size. */
function readPackageSize(rest: string): { size: D; unit: Unit; rest: string } | null {
  const m = /^(?:\(\s*|da\s+)(\d+(?:[.,]\d+)?)\s*([a-z]+)\s*\)?\s*/i.exec(rest);
  if (!m) return null;
  const metric = METRIC[m[2]!.toLowerCase()];
  const n = parseItalianNumber(m[1]!);
  if (!metric || !n) return null;
  return { size: n.times(metric.factor), unit: metric.unit, rest: rest.slice(m[0].length).trim() };
}

export function parseIngredientLine(input: string): ParsedIngredientLine {
  const rawText = normalizeSpaces(input);
  let text = rawText.replace(/^[-•*·]\s*/, "");

  let optional = false;
  if (OPTIONAL_RE.test(text)) {
    optional = true;
    text = normalizeSpaces(text.replace(OPTIONAL_RE, " "));
  }

  let toTaste = false;
  if (TO_TASTE_RE.test(text)) {
    toTaste = true;
    text = stripOf(normalizeSpaces(text.replace(TO_TASTE_RE, " ").replace(/\s+([,.;])/g, "$1")));
  }

  let quantityKind: QuantityKind = toTaste ? "to_taste" : "unspecified";
  let min: D | null = null;
  let max: D | null = null;
  let unit: Unit | null = null;
  let unitText: string | null = null;

  const lead = toTaste ? null : readLeadingQuantity(text);
  if (lead) {
    let rest = lead.rest;
    // "3/4 di litro di latte", "mezzo bicchiere di vino": skip the "di" before a unit.
    const ofUnit = /^di\s+([a-zA-Zà']+)/i.exec(rest);
    if (ofUnit && (METRIC[ofUnit[1]!.toLowerCase()] || CULINARY_LOOKUP.has(ofUnit[1]!.toLowerCase()))) {
      rest = rest.slice(3).trim();
    }
    const unitMatch = /^([a-zA-Zà']+)\.?(?=\s|$|[(,])/.exec(rest);
    const token = unitMatch?.[1]?.toLowerCase() ?? "";
    const metric = METRIC[token];
    const culinary = CULINARY_LOOKUP.get(token);
    const afterToken = unitMatch ? rest.slice(unitMatch[0].length).trim() : rest;

    if (metric) {
      min = lead.min.times(metric.factor);
      max = lead.max.times(metric.factor);
      unit = metric.unit;
      rest = stripOf(afterToken);
    } else if (culinary && /^(?:di\b|d'|da\b|\()/i.test(afterToken)) {
      const pkg = readPackageSize(afterToken);
      if (pkg) {
        // "1 bustina di lievito (16 g)" is resolved to 16 g; the raw text keeps the package.
        min = lead.min.times(pkg.size);
        max = lead.max.times(pkg.size);
        unit = pkg.unit;
        rest = stripOf(pkg.rest);
      } else {
        min = lead.min;
        max = lead.max;
        unitText = culinary;
        rest = stripOf(afterToken);
        const trailingPkg = /\(\s*(\d+(?:[.,]\d+)?)\s*([a-z]+)\s*\)/i.exec(rest);
        if (trailingPkg) {
          const m = METRIC[trailingPkg[2]!.toLowerCase()];
          const n = parseItalianNumber(trailingPkg[1]!);
          if (m && n) {
            min = lead.min.times(n).times(m.factor);
            max = lead.max.times(n).times(m.factor);
            unit = m.unit;
            unitText = null;
            rest = normalizeSpaces(rest.replace(trailingPkg[0], " "));
          }
        }
      }
    } else {
      min = lead.min;
      max = lead.max;
      unit = "piece";
      rest = stripOf(rest);
    }
    quantityKind = min!.eq(max!) ? "exact" : "range";
    text = rest;
  }

  let name = text;
  let preparationNote: string | null = null;
  const paren = /\s*\(([^)]*)\)\s*/.exec(name);
  if (paren) {
    preparationNote = paren[1]!.trim() || null;
    name = normalizeSpaces(name.replace(paren[0], " "));
  }
  const comma = name.indexOf(",");
  if (comma >= 0) {
    const note = name.slice(comma + 1).trim();
    name = name.slice(0, comma).trim();
    preparationNote = [preparationNote, note].filter(Boolean).join(", ") || null;
  }
  name = name.replace(/[.;:]+$/, "").trim();

  return {
    rawText,
    quantityKind,
    quantityMin: min ? toDecimalString(min) : null,
    quantityMax: max ? toDecimalString(max) : null,
    unit,
    unitText,
    name,
    preparationNote,
    optional,
  };
}

/** Lowercase, apostrophes and spaces normalized, leading articles dropped: the alias key. */
export function normalizeIngredientName(name: string): string {
  return normalizeSpaces(name.toLowerCase().normalize("NFC"))
    .replace(/^(?:(?:il|lo|la|i|gli|le)\s+|l')/, "")
    .replace(/[.,;:]+$/, "")
    .trim();
}
