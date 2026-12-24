import type { Unit } from "@boh/contracts";
import { isCountableFood } from "./countable.ts";
import { D, parseItalianNumber, toDecimalString } from "./decimal.ts";
import { A_FEW_RE, findUnit, INDEFINITE_RE, SOME_LEADING_RE, SOME_TRAILING_RE, type UnitDef, UNITS_NOT_YET_READ } from "./units.ts";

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
/** Words after the quantity: «latte di cocco 250 ml non zuccherato». No digits: a second number is another amount. */
const TRAILING_WORDS = String.raw`\s+(?!(?:e|ed|o|oppure|più)\s)(tipo\s+(?:0?0|[12])|w\s*\d{2,3}|\p{L}[^(),+\d]*?)`;
const TRAILING_MEASURE_WORDS_RE = new RegExp(
  String.raw`^${TRAILING_NAME}((?:da\s+)?${NUM}(?:${RANGE_SEPARATOR}${NUM})?\s*[a-z]+\.?)${TRAILING_WORDS}${TRAILING_NOTE}`,
  "iu",
);
/** A number without a unit after the name: «cipolle 1», «uova 2-3 medie», «limone 1/2», «burro 80». */
const TRAILING_NUMBER_RE = new RegExp(
  String.raw`^${TRAILING_NAME}((?:da\s+)?(?!\d{5})${NUM}(?:${RANGE_SEPARATOR}(?!\d{5})${NUM})?)(?:${TRAILING_WORDS})?${TRAILING_NOTE}`,
  "iu",
);
/** Above this a bare number is more likely grams somebody forgot to write: «carote 80», «scalogno 20». */
const MAX_COUNT = 12;
/**
 * A number after these words belongs to the name: «tipo 1», «spaghetti n. 5», «W 260», «cioccolato al 55»,
 * and a number after a flour is its grade («farina 1»). After these pasta shapes it stays in the name
 * too («spaghetti 5»); after any other shape it goes to the note: pasta is not counted.
 */
const NUMBER_OF_NAME_RE = /(?:^|\s)(?:tipo|tipi|n\.?|n°|nr\.?|num\.?|numero|cat\.?|categoria|formato|calibro|misura|taglia|grado|gradi|al|allo|alla|da|dal|di|per|con|[a-z])$/iu;
const GRADED_FOOD_RE = /^(?:farin[ae]|semol[ae]|pasta|spaghett[io]n?i?|linguine|bucatini|penne|pennette|rigatoni|fusilli|maccheroni|tagliatelle|fettuccine|vermicelli|capellini|ditali|ditalini|sedani|coca|acqua|vino)(?=\s|$)/i;
/**
 * What is written after the quantity and never makes another food: how it is cut, its size, its
 * state. It becomes the note. Anything else («burro 50 g salato», «tonno 80 g al naturale») goes
 * back to the name, where the matcher reads it. The matcher reads these with the name too
 * (`nameWithTextAfter`): «pasta 250 g fresca» is not dried pasta.
 */
const AFTER_WORD = [
  String.raw`fresc(?:o|a|hi|he)`, String.raw`matur[oaie]`, String.raw`medi[oaei]?`, String.raw`grand[ei]`, String.raw`grosso|grossa|grossi|grosse`, String.raw`piccol[oaie]`,
  String.raw`inter[oaie]`, String.raw`tritat[oaie]`, String.raw`grattugiat[oaie]`, String.raw`schiacciat[oaie]`, String.raw`affettat[oaie]`, String.raw`tagliat[oaie]`,
  String.raw`spezzettat[oaie]`, String.raw`sminuzzat[oaie]`, String.raw`sbucciat[oaie]`, String.raw`pelat[oaie]`, String.raw`pulit[oaie]`, String.raw`lavat[oaie]`, String.raw`mondat[oaie]`,
  String.raw`setacciat[oaie]`, String.raw`fus[oaie]`, String.raw`morbid[oaie]`, String.raw`ammorbidit[oaie]`, String.raw`fredd[oaie]`, String.raw`tiepid[oaie]`, String.raw`cald[oaie]`,
  String.raw`sgocciolat[oaie]`, String.raw`ras[oaie]`, String.raw`colm[oaie]`, String.raw`abbondant[ei]`, String.raw`scars[oaie]`, "circa",
  String.raw`non\s+(?:zuccherat|salat|trattat)[oaie]`, String.raw`a\s+temperatura\s+ambiente`,
  String.raw`a\s+(?:cubetti|dadini|dadi|fette|fettine|rondelle|pezzetti|pezzi|listarelle|julienne|spicchi|striscioline)`, String.raw`in\s+(?:pezzi|foglie)`,
  // «lime 1 il succo»: the part of a counted food that is used.
  String.raw`(?:il\s+|la\s+|solo\s+(?:il\s+|la\s+)?)?(?:succo|scorza|buccia|zest)`,
].join("|");
const AFTER_NOTE_RE = new RegExp(String.raw`^(?:(?:finemente|molto|ben|appena|e|ed)\s+|(?:${AFTER_WORD})(?=\s|$)\s*)+$`, "iu");
/** After a count, a colour and «secco» go back to the name: «cipolla 1 rossa» is a red onion, «peperoncino 1 secco» a dried one. */
const AFTER_KIND_RE = /^(?:ross|giall|bianc|ner|dorat|ramat|secc)(?:o|a|i|e|hi|he)$|^(?:verd|viol)(?:e|i|a)$/i;
/** A second amount in the name: «burro 30 g più 10 g». Which one is the dose is the cook's call. */
const AMOUNT_IN_NAME_RE = /\d\s*(?:mg|gr?|hg|kg|ml|cl|dl|lt?)\b/i;
/** Pieces the unit catalogue does not have: one piece, with the word kept in the note («anice stellato 1 bacca»). */
const PIECE_WORD_RE = /^(?:bacc(?:a|he)|baccell[oi]|stecc(?:a|he)|stell(?:a|e)|gran[oi]|chicc(?:o|hi)|pallin[ae]|cuor[ei]|tranc(?:io|i)|ciuffett[oi]|fogliolin[ae]|gheriglio|gherigli)$/i;

/** Containers the unit catalogue does not have: «savoiardi 1 pacco» is one packet, not one biscuit. Kept as the unit, as written. */
const CONTAINER_RE = /^(?:vaschett[ae]|bottigli[ae]|bottigliett[ae]|pacc(?:o|hi)|pacchett[oi])$/i;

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
  /** Words after a trailing quantity, for the note («peperoncino 1 fresco»). */
  after?: string | null;
  /** «savoiardi 1 pacco»: the container, which becomes the unit. */
  container?: string;
}

/** A number after the name that is not an amount we know («burro 80»): out of the name, kept in the note. */
interface Uncounted {
  uncounted: string;
  rest: string;
  after: string | null;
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

/** An amount in brackets is a note about the food: «carciofi (530 g puliti) 1,5 kg». */
const withoutBrackets = (name: string) => name.replace(/\([^()]*\)/g, " ").trim();

const isNumberOfName = (name: string) => NUMBER_OF_NAME_RE.test(name) || GRADED_FOOD_RE.test(name);

/** «pasta sfoglia 1 rotolo rettangolare 230 g»: one package with its weight; the package goes to the note. */
export function namePackage(name: string): { name: string; pack: string } | null {
  const m = /^([^\d]+?)\s+(1\s+([a-z]+)(?:\s+\p{L}+)*)$/iu.exec(name);
  return m && (readableUnit(m[3]!)?.kind === "confezione" || CONTAINER_RE.test(m[3]!)) ? { name: m[1]!, pack: m[2]! } : null;
}

/** «scorza di limone 1 q.b.»: «q.b.» wins, and the count is not part of the name. */
function withoutTrailingCount(name: string): string {
  const m = /^([^\d]+?)\s+(?:\d{1,2}|[½¼¾⅓⅔])$/.exec(name);
  return m && !isNumberOfName(m[1]!) ? m[1]! : name;
}

/**
 * The quantity after the name: a measured amount («aglio 10 g»), a count («cipolle 1») or a
 * fraction («limone ½»), with a note in brackets or words after it. A bare number is a count only
 * for a food that is counted (`isCountableFood`): for any other («burro 80», «farfalle 65») it is an
 * `Uncounted`. A number that belongs to the name stays there («farina tipo 1»); with words after it, only
 * when they say how the food is or which piece («peperoncino 1 fresco», «anice stellato 1 bacca»):
 * «pane 5 cereali» stays a name. In doubt nothing is read (§6.1).
 */
function readTrailingQuantity(text: string): Leading | Uncounted | null {
  const measured = TRAILING_MEASURE_RE.exec(text) ?? TRAILING_MEASURE_WORDS_RE.exec(text);
  if (measured) {
    const words = measured.length > 4 ? measured[3]!.trim() : null;
    const pack = namePackage(measured[1]!);
    const name = pack?.name ?? measured[1]!;
    const note = `${pack ? ` (${pack.pack})` : ""}${measured[measured.length - 1]!}`;
    const amount = readLeadingQuantity(measured[2]!);
    const written = amount?.rest.replace(/\.$/, "") ?? "";
    const def = readableUnit(written);
    // «brodo 1 dado» is not a measure of broth; «burro 1 noce» is one of butter.
    // «acciughe 3 filetti»: a unit not read yet leads the name, as in «3 filetti di acciughe».
    const known = def ? !def.alsoFood || def.key === "noce" : UNITS_NOT_YET_READ.has(findUnit(written)?.key ?? "");
    if (amount && known && !AMOUNT_IN_NAME_RE.test(withoutBrackets(name))) {
      const after = words !== null && AFTER_NOTE_RE.test(words) ? words : null;
      const whole = words !== null && after === null ? `${name} ${words}` : name;
      return { ...amount, rest: `${amount.rest} di ${whole}${note}`, after };
    }
  }
  const numbered = TRAILING_NUMBER_RE.exec(text);
  if (!numbered) return null;
  const [, name, number, written, note] = numbered as unknown as [string, string, string, string | undefined, string];
  if (/^0(?![.,])/.test(number)) return null;
  const bare = withoutBrackets(name);
  // «carote 2, sedano 1», «latte 1,5 %»: another number after the comma, so not a count with its note.
  if (NUMBER_OF_NAME_RE.test(name) || /\d/.test(bare) || /,.*\d/.test(note)) return null;
  const words = written?.trim() ?? null;
  const amount = readLeadingQuantity(number);
  if (!amount || amount.rest !== "") return null;
  if (words !== null && CONTAINER_RE.test(words)) return { ...amount, rest: `${name}${note}`, container: words.toLowerCase() };
  if (GRADED_FOOD_RE.test(name)) return null;
  if (words !== null && PIECE_WORD_RE.test(words)) return { ...amount, rest: `${name}${note}`, after: words };
  const kind = words !== null && AFTER_KIND_RE.test(words);
  if (words !== null && !kind && !AFTER_NOTE_RE.test(words)) return null;
  const rest = kind ? `${name} ${words}${note}` : `${name}${note}`;
  const after = kind ? null : words;
  // A decimal is a weight without its unit («zafferano 0,3», «patate 1,5»), not pieces.
  const counted = isCountableFood(normalizeIngredientName(bare)) && amount.max.lte(MAX_COUNT) && !/\d[.,]\d/.test(number);
  return counted ? { ...amount, rest, after } : { uncounted: number, rest, after };
}

/** Words after the quantity that never say which food it is: size, cleaning, cut, state, the part used. */
const NEVER_DECIDES_RE = new RegExp(
  String.raw`(?:^|\s)(?:finemente|molto|ben|appena|e|ed|circa|a\s+temperatura\s+ambiente|non\s+trattat[oaie]|` +
    String.raw`matur[oaie]|medi[oaei]?|grand[ei]|gross[oaie]|piccol[oaie]|schiacciat[oaie]|affettat[oaie]|tagliat[oaie]|spezzettat[oaie]|sminuzzat[oaie]|` +
    String.raw`sbucciat[oaie]|pulit[oaie]|lavat[oaie]|mondat[oaie]|setacciat[oaie]|fus[oaie]|morbid[oaie]|ammorbidit[oaie]|fredd[oaie]|tiepid[oaie]|cald[oaie]|` +
    String.raw`sgocciolat[oaie]|ras[oaie]|colm[oaie]|abbondant[ei]|scars[oaie]|a\s+(?:cubetti|dadini|dadi|fettine|rondelle|pezzetti|pezzi|listarelle|julienne|spicchi|striscioline)|in\s+pezzi|` +
    String.raw`(?:solo\s+)?(?:il\s+|la\s+)?(?:succo|scorza|buccia|zest))(?=\s|$)`,
  "giu",
);

/**
 * The name of a line together with the words written after its quantity that may say which food it is
 * («fresca», «pelati», «grattugiato»), which the reader put in the note: «pasta fresca» for «pasta 250 g
 * fresca». Null when there are none («lime 1 il succo» is learnt as «lime»), or when the name is not
 * the one read from the text (somebody rewrote it). The matcher looks for this first, and an alias
 * learnt from the line is learnt under it, so a word that does change the food is never lost.
 */
export function nameWithTextAfter(line: Pick<ParsedIngredientLine, "rawText" | "name">): string | null {
  const read = readLine(line.rawText);
  if (!read.after || read.line.name !== line.name) return null;
  const words = normalizeSpaces(read.after.replace(NEVER_DECIDES_RE, " "));
  return words ? `${line.name} ${words}` : null;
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

/** The same for food sold or cooked by the piece: «1 cotechino da 500 g», «2 petti di pollo da 200 g l'uno». */
const EACH_WEIGHT_RE = /^(.+?)\s+da\s+(\d+(?:[.,]\d+)?)\s*([a-z]+)\.?(?:\s+(?:l'un[oa]|ciascun[oa]|cadaun[oa]))?(?=$|\s*[,(])\s*/i;

/** The weight after two foods or after a half is not of each piece counted: «2 orate da 400 g o 2 branzini da 400 g». */
const NOT_EACH_RE = /\d|\be\s+mezz[oa]\b/i;

/** Eggs are counted even when their size is given in grams: «4 uova da 60 g» are four eggs. */
const COUNTED_RE = /^uov[ao]\b/i;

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
  return readLine(input).line;
}

/**
 * The line as past readers left it when they did not understand the amount after the name: the
 * number stays in the name, or in the note after a comma. Until 20/12/2026 the reader did not know
 * the parts of a citrus fruit either («scorza di limone 1» was the whole name), and until 24/12/2026
 * neither «qualche foglia di» nor the weight of each piece («1 cotechino da 500 g»): both stayed in
 * the name. `rereadLine` compares a saved line with these.
 */
export function readAsBefore(input: string): ParsedIngredientLine[] {
  const old = { few: false, eachWeight: false };
  return [readLine(input, { trailing: false, ...old }).line, readLine(input, { trailing: false, parts: false, ...old }).line, readLine(input, old).line];
}

function readLine(input: string, { trailing = true, parts = true, few = true, eachWeight = true } = {}): { line: ParsedIngredientLine; after: string | null } {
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
  } else if (few && A_FEW_RE.test(text)) {
    toTaste = true;
    text = normalizeSpaces(text.replace(A_FEW_RE, ""));
  }

  // «il succo di mezzo limone»: the part leads, the quantity follows it.
  const partNotes: string[] = [];
  const leadingPart = parts ? readPart(text) : null;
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
  const found = toTaste ? null : readLeadingQuantity(text) ?? (trailing ? readTrailingQuantity(text) : null);
  const read = found && !("uncounted" in found) ? found : null;
  if (found && "uncounted" in found) {
    unitNotes.push(found.uncounted);
    text = found.rest;
  }
  if (read?.container) {
    ({ min, max } = read);
    unitText = read.container;
    quantityKind = min.eq(max) ? "exact" : "range";
    text = read.rest;
  } else if (read) {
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
      // «1 cotechino da 500 g», «4 hamburger da 150 g»: the weight of each piece is written, no need to guess it.
      const each = eachWeight && !half ? EACH_WEIGHT_RE.exec(rest) : null;
      const em = each && !NOT_EACH_RE.test(each[1]!) ? measureUnit(each[3]!) : null;
      const en = each ? parseItalianNumber(each[2]!) : null;
      // «4 pomodori da 1 kg» may be the weight of all four: several pieces of a kilo or more stay a question.
      if (each && em && en && (max.eq(1) || en.times(em.factor).lt(em.unit === "kg" || em.unit === "l" ? 1 : 1000))) {
        const counted = COUNTED_RE.test(each[1]!);
        const count = min.eq(max) ? min.toString() : `${min.toString()}-${max.toString()}`;
        if (counted || count !== "1") unitNotes.push(`${counted ? "" : `${count.replaceAll(".", ",")} `}da ${each[2]} ${each[3]}`);
        if (!counted) {
          min = min.times(en).times(em.factor);
          max = max.times(en).times(em.factor);
          unit = em.unit;
        }
        rest = normalizeSpaces(`${each[1]} ${rest.slice(each[0].length)}`);
      }
    }
    quantityKind = min!.eq(max!) ? "exact" : "range";
    text = rest;
  }

  // «2 cucchiai di succo di limone appena spremuto»: the part after the unit.
  const laterPart = leadingPart || !parts ? null : readPart(text);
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
  const after = found?.after ?? null;
  if (after) unitNotes.push(after);
  let preparationNote: string | null = [...partNotes, ...unitNotes].join(", ") || null;
  const paren = /\s*\(([^)]*)\)\s*/.exec(name);
  if (paren) {
    preparationNote = [preparationNote, paren[1]!.trim()].filter(Boolean).join(", ") || null;
    name = normalizeSpaces(name.replace(paren[0], " "));
  }
  // A comma inside a number is not the start of a note.
  const comma = trailing ? name.search(/(?<!\d),|,(?!\d)/) : name.indexOf(",");
  if (comma >= 0) {
    const note = name.slice(comma + 1).trim();
    name = name.slice(0, comma).trim();
    preparationNote = [preparationNote, note].filter(Boolean).join(", ") || null;
  }
  name = name.replace(/[.;:]+$/, "").trim();
  if (toTaste && trailing) name = withoutTrailingCount(name);

  const line: ParsedIngredientLine = {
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
  return { line, after };
}

/** Lowercase, apostrophes and spaces normalized, leading articles dropped: the alias key. */
export function normalizeIngredientName(name: string): string {
  return normalizeSpaces(name.toLowerCase().normalize("NFC"))
    .replace(/^(?:(?:il|lo|la|i|gli|le)\s+|l')/, "")
    .replace(/[.,;:]+$/, "")
    .trim();
}
