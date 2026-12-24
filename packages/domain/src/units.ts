import type { Unit } from "@boh/contracts";

/**
 * The unit catalogue (docs/algoritmi/alimenti.md §5.1). Units are few and rarely
 * change, so they live here, with tests, and change with a PR: nobody adds a
 * unit from the site.
 *
 * Kinds:
 * - `misura`: mg…l, always convertible with an exact factor (dl → 100 ml);
 * - `pezzo`: a piece of a food (spicchio, testa…), convertible only with a
 *   conversion of that food;
 * - `cucina`: kitchen measures (cucchiaio, pizzico…); cucchiaio and cucchiaino
 *   also have a general estimate (decision 12), the others only per food;
 * - `confezione`: packages, convertible only with a weight written in the line
 *   or a common format of the food;
 * - `indefinita`: q.b. and friends, never convertible and never a number.
 *
 * In the database the `unit` enum stays as it is (the measures and `piece`):
 * a measure carries `dbUnit` and an exact `factor` towards it. Every other
 * unit is stored as text (`unit_text`) with its catalogue key.
 */

export type UnitKind = "misura" | "pezzo" | "cucina" | "confezione" | "indefinita";

export interface UnitDef {
  /** Stable key, the value stored in `unit_text` (the singular for non-measures). */
  key: string;
  kind: UnitKind;
  singular: string;
  plural: string;
  /** Other written forms: abbreviations ("gr", "cucch") and variants ("chilo"). */
  abbreviations: readonly string[];
  /** Measures only: the enum unit it becomes, and the exact factor towards it. */
  dbUnit?: Unit;
  factor?: string;
  /** cucchiaio/cucchiaino only: the general estimate (decision 12), towards ml. */
  generalMl?: string;
  /** The word is also a food («noce», «dado»): the food wins if the whole phrase is an alias (§5.1). */
  alsoFood?: true;
  /**
   * The word names what a shop sells as one package: «1 rotolo di pasta sfoglia» is one to buy. Not
   * a «bustina», a «dado» or a «cubetto»: a package on the shelf usually holds several.
   */
  wholePackage?: true;
}

const measure = (key: string, singular: string, plural: string, abbreviations: string[], dbUnit: Unit, factor = "1"): UnitDef => ({
  key, kind: "misura", singular, plural, abbreviations, dbUnit, factor,
});
const unit = (kind: Exclude<UnitKind, "misura">, singular: string, plural: string, extra: Partial<UnitDef> = {}): UnitDef => ({
  key: singular, kind, singular, plural, abbreviations: [], ...extra,
});

export const UNITS: readonly UnitDef[] = [
  measure("mg", "milligrammo", "milligrammi", ["mg"], "mg"),
  measure("g", "grammo", "grammi", ["g", "gr", "grammo", "grammi"], "g"),
  // «2 etti di prosciutto»: an etto is exactly 100 g, and the enum has no hg.
  measure("hg", "etto", "etti", ["hg"], "g", "100"),
  measure("kg", "chilogrammo", "chilogrammi", ["kg", "chilo", "chili"], "kg"),
  measure("ml", "millilitro", "millilitri", ["ml"], "ml"),
  measure("cl", "centilitro", "centilitri", ["cl"], "cl"),
  // No dl in the enum: decilitres become millilitres, exactly.
  measure("dl", "decilitro", "decilitri", ["dl"], "ml", "100"),
  measure("l", "litro", "litri", ["l", "lt"], "l"),

  unit("pezzo", "pezzo", "pezzi", { abbreviations: ["pz"] }),
  unit("pezzo", "spicchio", "spicchi"),
  unit("pezzo", "testa", "teste"),
  unit("pezzo", "foglia", "foglie"),
  unit("pezzo", "costa", "coste"),
  unit("pezzo", "rametto", "rametti"),
  unit("pezzo", "fetta", "fette"),
  unit("pezzo", "fettina", "fettine"),
  unit("pezzo", "filetto", "filetti"),
  unit("pezzo", "gambo", "gambi"),
  unit("pezzo", "cespo", "cespi"),
  unit("pezzo", "mazzetto", "mazzetti"),
  unit("pezzo", "foglio", "fogli"),

  unit("cucina", "cucchiaio", "cucchiai", { abbreviations: ["cucch"], generalMl: "15" }),
  unit("cucina", "cucchiaino", "cucchiaini", { generalMl: "5" }),
  unit("cucina", "tazza", "tazze"),
  unit("cucina", "tazzina", "tazzine"),
  unit("cucina", "bicchiere", "bicchieri"),
  unit("cucina", "bicchierino", "bicchierini"),
  unit("cucina", "mestolo", "mestoli"),
  unit("cucina", "pizzico", "pizzichi"),
  unit("cucina", "noce", "noci", { alsoFood: true }),
  unit("cucina", "goccio", "gocci"),
  unit("cucina", "filo", "fili"),
  unit("cucina", "manciata", "manciate"),
  unit("cucina", "ciuffo", "ciuffi"),

  unit("confezione", "bustina", "bustine"),
  unit("confezione", "busta", "buste", { wholePackage: true }),
  unit("confezione", "barattolo", "barattoli", { wholePackage: true }),
  unit("confezione", "lattina", "lattine", { wholePackage: true }),
  unit("confezione", "scatola", "scatole", { wholePackage: true }),
  unit("confezione", "vasetto", "vasetti", { wholePackage: true }),
  unit("confezione", "panetto", "panetti", { wholePackage: true }),
  unit("confezione", "cubetto", "cubetti"),
  unit("confezione", "dado", "dadi", { alsoFood: true }),
  unit("confezione", "rotolo", "rotoli", { wholePackage: true }),
  unit("confezione", "confezione", "confezioni", { abbreviations: ["conf"], wholePackage: true }),

  unit("indefinita", "q.b.", "q.b.", { key: "qb", abbreviations: ["qb", "quanto basta", "a piacere", "un po'"] }),
];

/**
 * The indefinite unit as the reader finds it anywhere in a line: «Sale q.b.»,
 * «q.b. di pepe», «Parmigiano a piacere». It never becomes a number (spec
 * §9.4). «Per friggere» is a purpose, not a quantity: the line already has no
 * quantity, and «olio per friggere» is an alias.
 */
export const INDEFINITE_RE = /\b(?:q\.\s?b\.?|qb|quanto\s+basta|a\s+piacere)(?=\s|$|[,.;)])/i;

/**
 * «Un po'» is indefinite only as the whole quantity: at the start («un po' di
 * prezzemolo», «un pò di sale», «un po di pepe») or at the end («prezzemolo,
 * un po'»). In the middle it is an adverb («500 g di farina (più un po' per
 * spolverare)», «pomodori un po' maturi») and the line keeps its quantity.
 */
export const SOME_LEADING_RE = /^un\s+p(?:o'?|ò)(?=\s|$)(?:\s+(?:di\b|d'))?\s*/i;
export const SOME_TRAILING_RE = /[\s,]*\bun\s+p(?:o'?|ò)[.]?$/i;

/**
 * Units the line reader does not recognise yet. «Filetto» comes with the alias
 * «acciuga» (§6.1, step 7 of §10): today «filetti di acciuga» and «filetti di
 * merluzzo» are aliases, and reading «filetti» as a unit would break them.
 */
export const UNITS_NOT_YET_READ: ReadonlySet<string> = new Set(["filetto"]);

/**
 * «Qualche foglia di basilico», «alcune foglie di menta», «qualche oliva»: an amount nobody
 * counted, so q.b. The words before the food go with it; a unit only when «di» follows, since
 * «qualche noce» is the food.
 */
const A_FEW_UNITS = UNITS.filter((u) => u.kind !== "misura" && u.kind !== "indefinita" && !UNITS_NOT_YET_READ.has(u.key)).flatMap((u) => [u.singular, u.plural]);
export const A_FEW_RE = new RegExp(String.raw`^(?:qualche|alcun[ie])\s+(?:(?:${A_FEW_UNITS.join("|")})\s+(?:di\s+|d'))?(?=[^\s\d])`, "i");

/**
 * Foods sold rolled up one per package: «2 pezzi di pasta sfoglia» are two packages, while two pieces of
 * another food may be anything. Names of the catalogue, lower case; a test keeps them true. Not «pasta
 * fillo»: a piece of it is one of the many sheets of a package.
 */
export const ONE_PIECE_PER_PACKAGE: ReadonlySet<string> = new Set(["pasta sfoglia", "pasta brisée", "pasta frolla"]);

const BY_KEY = new Map(UNITS.map((u) => [u.key, u]));
const BY_WORD = new Map<string, UnitDef>();
for (const u of UNITS) {
  if (u.kind === "indefinita") continue; // phrases, read by the q.b. rule, not as a word
  for (const w of [u.singular, u.plural, ...u.abbreviations]) {
    const word = w.toLowerCase();
    const seen = BY_WORD.get(word);
    if (seen && seen !== u) throw new Error(`unit word «${word}» belongs to ${seen.key} and ${u.key}`);
    BY_WORD.set(word, u);
  }
}

/** The unit written as `word` (singular, plural or abbreviation, any case, no trailing dot). */
export function findUnit(word: string): UnitDef | null {
  return BY_WORD.get(word.toLowerCase()) ?? null;
}

export function unitByKey(key: string): UnitDef | null {
  return BY_KEY.get(key) ?? null;
}

/**
 * The label to show after a quantity of a text unit: plural when it is more
 * than one. Measures and unknown text (typed by hand) are shown as written.
 */
export function unitLabel(key: string, plural: boolean): string {
  const u = BY_KEY.get(key);
  if (!u || u.kind === "misura") return key;
  return plural ? u.plural : u.singular;
}
