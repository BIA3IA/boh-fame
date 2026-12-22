import type { Unit } from "@boh/contracts";
import { D, parseItalianNumber, toDecimalString } from "./decimal.ts";
import { findUnit, INDEFINITE_RE, SOME_LEADING_RE, SOME_TRAILING_RE, type UnitDef, UNITS_NOT_YET_READ } from "./units.ts";

/**
 * Ingredient line parser (spec §9.2): Italian decimal comma, fractions, Unicode
 * halves/quarters, ranges, unitless counts, "q.b." and common plurals.
 * Units come from the catalogue in `units.ts` (docs/algoritmi/alimenti.md §5).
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
  /** Any other unit: its catalogue key, the singular ("cucchiaio", "spicchio", "testa"). */
  unitText: string | null;
  /** Ingredient name as written, without quantity, unit and notes. */
  name: string;
  preparationNote: string | null;
  optional: boolean;
}

/** A written unit the reader recognises: catalogue words, minus the units not read yet. */
function readableUnit(word: string): UnitDef | null {
  const u = findUnit(word);
  return u && !UNITS_NOT_YET_READ.has(u.key) ? u : null;
}

/** A measure written as `word`, with its enum unit and exact factor. */
function measureUnit(word: string): { unit: Unit; factor: string } | null {
  const u = findUnit(word);
  return u?.kind === "misura" ? { unit: u.dbUnit!, factor: u.factor! } : null;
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

/**
 * «2 1/2», «2 e 1/2», «2 e ½»: one amount, not two of a half. «Tipo 1 1/2 kg» is half a kilo of flour
 * type 1.
 */
const MIXED = String.raw`(?<!tipo\s+)[1-9]\d*\s+(?:e\s+)?(?:1\s*\/\s*[2-8]|2\s*\/\s*3|3\s*\/\s*4|[½¼¾⅓⅔])(?!\d)`;
const NUM = String.raw`(?:${MIXED}|\d+\s*\/\s*\d+|\d+(?:[.,]\d+)*(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔])`;
const NUM_RE = new RegExp(`^(${NUM})`);
const RANGE_SEPARATOR = String.raw`\s*(?:-|–|—|a|o)\s*`;
const RANGE_RE = new RegExp(`^(?:da\\s+)?(${NUM})${RANGE_SEPARATOR}(${NUM})(?=\\s|$|[a-zA-Z])`, "i");
const TRAILING_NAME = String.raw`((?:[^(),]|\([^()]*\))+?)\s+`;
const TRAILING_NOTE = String.raw`(\s*(?:\([^()]*\)\s*)*(?:,.*)?)$`;
const TRAILING_MEASURE_RE = new RegExp(
  String.raw`^${TRAILING_NAME}((?:da\s+)?${NUM}(?:${RANGE_SEPARATOR}${NUM})?\s*[a-z]+\.?)${TRAILING_NOTE}`,
  "i",
);
const TRAILING_FRACTION_RE = new RegExp(String.raw`^${TRAILING_NAME}([½¼¾⅓⅔])${TRAILING_NOTE}`, "i");

const OPTIONAL_RE = /\(?\b(?:facoltativ[oaie]|opzional[ei])\b\)?/i;

function normalizeSpaces(s: string): string {
  return s.replace(/[’`´]/g, "'").replace(/\s+/g, " ").trim();
}

function parseNumberToken(token: string): D | null {
  const word = NUMBER_WORDS[token.toLowerCase()];
  if (word) return new D(word);
  const mixed = /^(\d+)\s+(?:e\s+)?(\d\s*\/\s*\d|[½¼¾⅓⅔])$/i.exec(token);
  if (mixed) return new D(mixed[1]!).plus(parseItalianNumber(mixed[2]!)!);
  return parseItalianNumber(token);
}

interface Leading {
  min: D;
  max: D;
  rest: string;
  unitless?: boolean;
  /** «2/3» as written: a fraction, or a range of a counted food (§6.1). */
  slash?: [number, number];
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
      const slash = /^(\d+)\s*\/\s*(\d+)$/.exec(num[1]!);
      return slash ? { min: n, max: n, rest, slash: [Number(slash[1]), Number(slash[2])] } : { min: n, max: n, rest };
    }
  }
  const word = /^(un'|[a-zà]+)\s*/i.exec(text);
  if (word) {
    const w = word[1]!.toLowerCase();
    const value = NUMBER_WORDS[w];
    if (value) {
      const rest = text.slice(word[0].length).trim();
      if (rest === "") return null;
      // "due e mezzo cucchiai"
      const half = /^e\s+mezz[oa]\b/i.exec(rest);
      if (half) return { min: new D(value).plus("0.5"), max: new D(value).plus("0.5"), rest: rest.slice(half[0].length).trim() };
      // "mezzo limone", "un uovo", "un cucchiaio di"
      return { min: new D(value), max: new D(value), rest };
    }
  }
  return null;
}

/** A measured amount or an explicit fraction can follow the name. Bare numbers can be part of a name. */
function readTrailingQuantity(text: string): Leading | null {
  const measured = TRAILING_MEASURE_RE.exec(text);
  if (measured) {
    const [, name, measure, note] = measured;
    const amount = readLeadingQuantity(measure!);
    const def = amount && readableUnit(amount.rest.replace(/\.$/, ""));
    if (amount && def && !def.alsoFood) return { ...amount, rest: `${amount.rest} di ${name}${note}` };
  }
  const fraction = TRAILING_FRACTION_RE.exec(text);
  if (!fraction) return null;
  const amount = parseItalianNumber(fraction[2]!);
  return amount ? { min: amount, max: amount, rest: `${fraction[1]}${fraction[3]}`, unitless: true } : null;
}

function stripOf(rest: string): string {
  return rest.replace(/^(?:di|d')\s*/i, "").trim();
}

/**
 * "(16 g)" or "da 16 g" right after a unit: a weight written in the line.
 * `each` is true for "da 16 g" (a jar «da 400 g» is one jar of 400 g); a
 * weight in brackets may be per unit or for all of them.
 */
function readPackageSize(rest: string): { size: D; unit: Unit; written: string; each: boolean; rest: string } | null {
  const m = /^(?:(\(\s*)|da\s+)(\d+(?:[.,]\d+)?)\s*([a-z]+)\s*\)?\s*/i.exec(rest);
  if (!m) return null;
  const metric = measureUnit(m[3]!);
  const n = parseItalianNumber(m[2]!);
  if (!metric || !n) return null;
  return { size: n.times(metric.factor), unit: metric.unit, written: `${m[2]} ${m[3]}`, each: !m[1], rest: rest.slice(m[0].length).trim() };
}

/**
 * A weight written next to a unit becomes the quantity only when it is
 * unambiguous: per package («2 scatole di pelati (400 g)», packages have a
 * format), after «da», or with exactly one unit («1 bicchiere (200 ml)»).
 * Otherwise («2 spicchi d'aglio (10 g)»: each or both?) it stays in the note
 * and the unit stays as written (§5.1, §6.1).
 */
function weightIsQuantity(def: UnitDef, count: { min: D; max: D }, each: boolean): boolean {
  return each || def.kind === "confezione" || (count.min.eq(1) && count.max.eq(1));
}

const HALF_RE = /^e\s+mezz[oa]\b\s*/i;
/** How full the spoon is: kept as a note, never as a quantity (§2, «un cucchiaio raso»). */
const LEVEL_RE = /^(ras[oaie]|colm[oaie]|abbondant[ei]|scars[oaie])\b\s*/i;
/** «1 cucchiaino da caffè di sale»: which spoon, kept as a note. */
const SPOON_SIZE_RE = /^(da\s+(?:tavola|minestra|t(?:h)?[eèé]|caff[eèé]|dessert|frutta|colazione))(?=\s|$)\s*/i;

/**
 * What may follow a unit word: «e mezzo», «raso», «da caffè». With a range
 * («2-3 cucchiai e mezzo») the half is not added to either end: it stays in
 * the note, and the unit is kept.
 */
function readUnitTail(after: string, exact: boolean): { half: boolean; notes: string[]; rest: string } {
  let rest = after;
  let half = false;
  const notes: string[] = [];
  for (let i = 0; i < 3; i++) {
    const h = !half ? HALF_RE.exec(rest) : null;
    if (h) {
      half = true;
      if (!exact) notes.push("e mezzo");
      rest = rest.slice(h[0].length);
      continue;
    }
    const level = LEVEL_RE.exec(rest) ?? SPOON_SIZE_RE.exec(rest);
    if (level) {
      notes.push(level[1]!.toLowerCase());
      rest = rest.slice(level[0].length);
      continue;
    }
    break;
  }
  return { half: half && exact, notes, rest: rest.trim() };
}

/**
 * «2/3 uova», «6/8 foglie di salvia»: with a counted food, a slash between two
 * whole numbers is a range, not two thirds of an egg (§2, §6.1). Only when the
 * first number is at least 2 and smaller than the second, and the food is
 * counted: no unit, or a piece, kitchen or package unit written in the plural.
 * «1/2 cipolla», «3/4 di litro», «2/3 di tazza» stay fractions.
 */
function slashRange(lead: Leading, def: UnitDef | null, unitWord: string | null): Leading {
  const [a, b] = lead.slash ?? [0, 0];
  if (a < 2 || b <= a) return lead;
  if (def ? def.kind === "misura" || unitWord?.toLowerCase() !== def.plural : /^(?:di\b|d')/i.test(lead.rest)) return lead;
  return { ...lead, min: new D(a), max: new D(b), slash: undefined };
}

/** «un uovo e mezzo»: the half after the name of a counted food (§2, §6.1). */
const NAME_HALF_RE = /^(.+?)\s+e\s+mezz[oa](?=$|\s*[,(])\s*/i;

/** «1 confezione di mozzarella da 125 g»: the weight of each package, after the name. */
const NAME_PACKAGE_RE = /^(.+?)\s+da\s+(\d+(?:[.,]\d+)?)\s*([a-z]+)\.?(?=$|\s*[,(])\s*/i;

/**
 * Parts of a citrus fruit (§5.4): «il succo di mezzo limone», «la scorza
 * grattugiata di 1 arancia». The food stays the fruit, the part goes to the
 * note. Only citrus: «succo di mela» is a drink, not a part of an apple.
 */
const PART_RE = /^(?:(?:il|la|lo)\s+|l')?(succo|scorza(?:\s+grattugiata)?|buccia(?:\s+grattugiata)?)\s+(?:di\s+|d')/i;
const CITRUS_RE = /^(?:(?:un|uno|una|un'|mezz[oa]|\d+(?:[.,]\d+)?|(?:\d+\s+(?:e\s+)?)?(?:[½¼¾⅓⅔]|\d+\s*\/\s*\d+))\s*)?(?:(?:il|la|lo|i|le)\s+|l')?(?:limon[ei]|arance?|arancia|lime|pompelm[oi]|mandarin[oi]|clementin[ae]|cedr[oi]|bergamott[oi])\b/i;
const SQUEEZED_RE = /\s+(?:appena\s+)?spremut[oaie]\b/i;

function readPart(text: string): { part: string; rest: string } | null {
  const m = PART_RE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length).trim();
  return CITRUS_RE.test(rest) ? { part: m[1]!.toLowerCase().replace(/\s+/g, " "), rest } : null;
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
  if (INDEFINITE_RE.test(text)) {
    toTaste = true;
    text = stripOf(normalizeSpaces(text.replace(INDEFINITE_RE, " ").replace(/\s+([,.;])/g, "$1")));
  } else if (SOME_LEADING_RE.test(text) || (SOME_TRAILING_RE.test(text) && !readLeadingQuantity(text))) {
    toTaste = true;
    text = normalizeSpaces(text.replace(SOME_LEADING_RE, "").replace(SOME_TRAILING_RE, ""));
  }

  // «il succo di mezzo limone»: the part leads, the quantity follows it.
  const partNotes: string[] = [];
  const leadingPart = readPart(text);
  if (leadingPart) {
    partNotes.push(leadingPart.part);
    text = leadingPart.rest;
  }

  let quantityKind: QuantityKind = toTaste ? "to_taste" : "unspecified";
  let min: D | null = null;
  let max: D | null = null;
  let unit: Unit | null = null;
  let unitText: string | null = null;

  const unitNotes: string[] = [];
  const read = toTaste ? null : readLeadingQuantity(text) ?? readTrailingQuantity(text);
  if (read) {
    let rest = read.rest;
    // "3/4 di litro di latte", "mezzo bicchiere di vino": skip the "di" before a unit.
    const ofUnit = /^di\s+([a-zA-Zà']+)/i.exec(rest);
    if (ofUnit && readableUnit(ofUnit[1]!)) rest = rest.slice(3).trim();
    const unitMatch = /^([a-zA-Zà']+)\.?(?=\s|$|[(,])/.exec(rest);
    const def = unitMatch && !read.unitless ? readableUnit(unitMatch[1]!) : null;
    const lead = slashRange(read, def, unitMatch?.[1] ?? null);
    const tail = def ? readUnitTail(rest.slice(unitMatch![0].length).trim(), lead.min.eq(lead.max)) : null;
    const count = tail?.half ? { min: lead.min.plus("0.5"), max: lead.max.plus("0.5") } : lead;

    if (def?.kind === "misura") {
      min = count.min.times(def.factor!);
      max = count.max.times(def.factor!);
      unit = def.dbUnit!;
      unitNotes.push(...tail!.notes);
      rest = stripOf(tail!.rest);
    } else if (def && tail && /^(?:di\b|d'|da\b|\()/i.test(tail.rest)) {
      const pkg = readPackageSize(tail.rest);
      // For a word that is also a food, "da" names a unit only before a weight:
      // «1 dado da brodo» is the food, «1 dado da 10 g» is not.
      const isUnit = pkg !== null || !def.alsoFood || !/^da\b/i.test(tail.rest);
      if (!isUnit) {
        min = lead.min;
        max = lead.max;
        unit = "piece";
        rest = stripOf(rest);
      } else {
        unitNotes.push(...tail.notes);
        if (pkg && weightIsQuantity(def, count, pkg.each)) {
          // "1 bustina di lievito (16 g)" is resolved to 16 g; the raw text keeps the package.
          min = count.min.times(pkg.size);
          max = count.max.times(pkg.size);
          unit = pkg.unit;
          rest = stripOf(pkg.rest);
        } else {
          min = count.min;
          max = count.max;
          unitText = def.key;
          if (pkg) unitNotes.push(pkg.written);
          rest = stripOf(pkg ? pkg.rest : tail.rest);
          const trailingPkg = /\(\s*(\d+(?:[.,]\d+)?)\s*([a-z]+)\s*\)/i.exec(rest);
          const m = trailingPkg ? measureUnit(trailingPkg[2]!) : null;
          const n = trailingPkg ? parseItalianNumber(trailingPkg[1]!) : null;
          // Otherwise the bracket stays in the name and becomes the note below.
          if (trailingPkg && m && n && weightIsQuantity(def, count, false)) {
            min = count.min.times(n).times(m.factor);
            max = count.max.times(n).times(m.factor);
            unit = m.unit;
            unitText = null;
            rest = normalizeSpaces(rest.replace(trailingPkg[0], " "));
          } else if (def.kind === "confezione") {
            // «1 confezione di mozzarella da 125 g»: «da» is the weight of each package.
            const after = NAME_PACKAGE_RE.exec(rest);
            const am = after ? measureUnit(after[3]!) : null;
            const an = after ? parseItalianNumber(after[2]!) : null;
            if (after && am && an) {
              min = count.min.times(an).times(am.factor);
              max = count.max.times(an).times(am.factor);
              unit = am.unit;
              unitText = null;
              rest = normalizeSpaces(`${after[1]} ${rest.slice(after[0].length)}`);
            }
          }
        }
      }
    } else {
      min = lead.min;
      max = lead.max;
      unit = "piece";
      rest = stripOf(rest);
      const half = lead.min.eq(lead.max) ? NAME_HALF_RE.exec(rest) : null;
      if (half) {
        min = max = lead.min.plus("0.5");
        rest = normalizeSpaces(`${half[1]} ${rest.slice(half[0].length)}`);
      }
    }
    quantityKind = min!.eq(max!) ? "exact" : "range";
    text = rest;
  }

  // «2 cucchiai di succo di limone appena spremuto»: the part after the unit.
  const laterPart = leadingPart ? null : readPart(text);
  if (laterPart) {
    partNotes.push(laterPart.part);
    text = laterPart.rest;
  }
  if (partNotes.includes("succo")) {
    const squeezed = SQUEEZED_RE.exec(text);
    if (squeezed) {
      unitNotes.push(squeezed[0].trim().toLowerCase());
      text = normalizeSpaces(text.replace(squeezed[0], " "));
    }
  }

  let name = text;
  let preparationNote: string | null = [...partNotes, ...unitNotes].join(", ") || null;
  const paren = /\s*\(([^)]*)\)\s*/.exec(name);
  if (paren) {
    preparationNote = [preparationNote, paren[1]!.trim()].filter(Boolean).join(", ") || null;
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
