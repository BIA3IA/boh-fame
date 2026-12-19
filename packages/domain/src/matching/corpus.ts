import { ALLERGEN_KEYS, type Allergen } from "@boh/contracts";
import { allergensInName } from "../dietary/allergens.ts";
import { D } from "../decimal.ts";
import { unitByKey } from "../units.ts";

/**
 * The matching corpus (docs/algoritmi/alimenti.md §9): synthetic Italian
 * ingredient lines, written by us, each with the answer the matcher should
 * give. Two files: `corpus.it.json` (development: rules may be fitted to it)
 * and `corpus.held-out.it.json` (written before any matcher rule, never
 * looked at while writing rules; the §9.2 targets are judged on it).
 *
 * This module is pure: it validates rows and scores any reader against them.
 * The reader of today and, from step 6, the matcher both plug in as `Reader`.
 */

export const CORPUS_TYPES = [
  "misure",
  "pezzi",
  "cucina",
  "qb",
  "intervalli",
  "confezioni",
  "doppie",
  "refusi",
  "trappole",
  "non-alimenti",
] as const;
export type CorpusType = (typeof CORPUS_TYPES)[number];

/** §9.1: rows per type, held-out part included. */
export const TYPE_QUOTAS: Record<CorpusType, number> = {
  misure: 60,
  pezzi: 50,
  cucina: 50,
  qb: 30,
  intervalli: 20,
  confezioni: 30,
  doppie: 30,
  refusi: 30,
  trappole: 60,
  "non-alimenti": 40,
};
export const MIN_ROWS = 400;
export const MIN_HELD_OUT = 100;

/**
 * One food with its quantity. `unit` is a key of the unit catalogue
 * (`units.ts`), "qb" for q.b., or null when the line has no quantity.
 * `min`/`max` are decimal strings in that unit, null for q.b. and no quantity.
 */
export interface ExpectedItem {
  food: string | null;
  unit: string | null;
  min: string | null;
  max: string | null;
}

export interface CorpusRow extends Partial<ExpectedItem> {
  id: string;
  type: CorpusType;
  text: string;
  /** A line that holds two foods («sale e pepe q.b.»): one item each, in order. */
  split?: ExpectedItem[];
  /** Words the note should hold (informational: no target in §9.2). */
  note?: string;
  optional?: boolean;
  /** Whether the matcher should ask the person to confirm (§6.5). */
  ask: boolean;
  /**
   * Allergens the line must carry beyond those of the catalogue (its allergens
   * and «may contain»). Required when an expected food is not in the catalogue
   * yet (step 7 adds it); optional for a line with no food, whose words carry
   * them (§7.1).
   */
  allergens?: Allergen[];
}

export interface CorpusFile {
  corpus: string;
  rows: CorpusRow[];
}

/**
 * What a reader makes of one line. `items` is empty for a line it skips (a
 * heading). With `ask`, the foods are only proposed: the line is not matched
 * until the person confirms, so it carries only the allergens of its words.
 */
export interface ReadItem extends ExpectedItem {
  note: string | null;
  optional: boolean;
}
export interface ReadResult {
  items: ReadItem[];
  ask: boolean;
}
export type Reader = (text: string) => ReadResult;

export interface CatalogFood {
  key: string;
  allergens?: Allergen[];
  mayContain?: Allergen[];
}

export function expectedItems(row: CorpusRow): ExpectedItem[] {
  if (row.split) return row.split;
  return [{ food: row.food ?? null, unit: row.unit ?? null, min: row.min ?? null, max: row.max ?? null }];
}

/** Problems with the rows themselves; empty when the corpus is well formed. */
export function validateRows(rows: readonly CorpusRow[], catalog: ReadonlyMap<string, CatalogFood>): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const texts = new Map<string, string>();
  const isDecimal = (v: string | null) => v === null || /^\d+(\.\d+)?$/.test(v);
  const keys = new Set(["id", "type", "text", "food", "unit", "min", "max", "split", "note", "optional", "ask", "allergens"]);
  const itemKeys = ["food", "unit", "min", "max"] as const;
  for (const r of rows) {
    const at = `${r.id} «${r.text}»`;
    for (const k of Object.keys(r)) if (!keys.has(k)) problems.push(`${at}: campo sconosciuto ${k}`);
    // Every expected value is written, null included: a forgotten key must not read as «nessuno».
    for (const it of r.split ?? [r]) for (const k of itemKeys) if (!(k in it)) problems.push(`${at}: manca ${k}`);
    if (ids.has(r.id)) problems.push(`${at}: id ripetuto`);
    ids.add(r.id);
    const key = r.text.trim().toLowerCase();
    if (key !== "") {
      if (texts.has(key)) problems.push(`${at}: stessa riga di ${texts.get(key)}`);
      texts.set(key, r.id);
    }
    if (!CORPUS_TYPES.includes(r.type)) problems.push(`${at}: tipo ${r.type}`);
    if (typeof r.ask !== "boolean") problems.push(`${at}: manca ask`);
    if (r.split && r.split.length < 2) problems.push(`${at}: split con meno di due alimenti`);
    if (r.split && (r.food !== undefined || r.unit !== undefined)) problems.push(`${at}: split e food insieme`);
    for (const a of r.allergens ?? []) if (!ALLERGEN_KEYS.includes(a)) problems.push(`${at}: allergene ${a}`);
    for (const it of expectedItems(r)) {
      if (it.unit !== null && it.unit !== "qb" && !unitByKey(it.unit)) problems.push(`${at}: unità ${it.unit}`);
      if (!isDecimal(it.min) || !isDecimal(it.max)) problems.push(`${at}: quantità ${it.min}–${it.max}`);
      if (it.min !== null && new D(it.min).isZero()) problems.push(`${at}: una quantità attesa non è mai zero`);
      if ((it.min === null) !== (it.max === null)) problems.push(`${at}: minimo e massimo`);
      if (it.min !== null && it.max !== null && new D(it.min).gt(it.max)) problems.push(`${at}: minimo > massimo`);
      if ((it.unit === "qb" || it.unit === null) && it.min !== null) problems.push(`${at}: q.b. con un numero`);
      if (it.unit !== null && it.unit !== "qb" && it.min === null) problems.push(`${at}: unità senza quantità`);
      if (it.food !== null && !catalog.has(it.food) && !r.allergens) problems.push(`${at}: ${it.food} non è nel catalogo e la riga non dice i suoi allergeni`);
    }
    if (r.type === "non-alimenti" && expectedItems(r).some((it) => it.food !== null)) problems.push(`${at}: non-alimento con un alimento`);
  }
  return problems;
}

/** Measures become grams or millilitres, exactly, so «1,5 kg» equals «1500 g». */
function normalized(item: ExpectedItem): { unit: string | null; min: D | null; max: D | null } {
  const def = item.unit ? unitByKey(item.unit) : null;
  const toBase: Record<string, [string, string]> = { mg: ["g", "0.001"], g: ["g", "1"], kg: ["g", "1000"], ml: ["ml", "1"], cl: ["ml", "10"], l: ["ml", "1000"] };
  if (def?.kind === "misura") {
    const [base, k] = toBase[def.dbUnit!]!;
    const f = new D(def.factor!).times(k);
    return { unit: base, min: item.min === null ? null : new D(item.min).times(f), max: item.max === null ? null : new D(item.max).times(f) };
  }
  return { unit: item.unit, min: item.min === null ? null : new D(item.min), max: item.max === null ? null : new D(item.max) };
}

const sameDecimal = (a: D | null, b: D | null) => (a === null ? b === null : b !== null && a.eq(b));

export function sameQuantity(a: ExpectedItem, b: ExpectedItem): boolean {
  const x = normalized(a);
  const y = normalized(b);
  return x.unit === y.unit && sameDecimal(x.min, y.min) && sameDecimal(x.max, y.max);
}

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);

/** Loose: every expected word is in the note. Informational only. */
function noteMatches(expected: string | undefined, actual: string | null): boolean {
  if (!expected) return !actual;
  const have = new Set(words(actual ?? ""));
  return words(expected).every((w) => have.has(w));
}

export interface Tally {
  rows: number;
  /** Rows whose expected answer has a food. */
  foodRows: number;
  /** Rows given at least one food without asking. */
  auto: number;
  /** …and with exactly the expected foods. */
  autoCorrect: number;
  /** Rows on which the reader asks. */
  asks: number;
  /** Rows on which the reader asks exactly when it should. */
  askCorrect: number;
  /** Rows that should ask (fuzzy, ambiguous, allergen warning) but were matched without asking. */
  missedAsks: number;
  /** Rows whose foods are all right, whether asked or not. */
  foodCorrect: number;
  /** Rows with every unit, minimum and maximum right. */
  quantityCorrect: number;
  /** §9.2, blocking: an allergen of the expected food missing from the line. */
  allergenErrors: number;
  /** §9.2, blocking: a quantity that became zero. */
  zeroErrors: number;
  notesCorrect: number;
  optionalCorrect: number;
}

export interface RowResult {
  row: CorpusRow;
  read: ReadResult;
  auto: boolean;
  autoCorrect: boolean;
  missedAsk: boolean;
  foodCorrect: boolean;
  quantityCorrect: boolean;
  missingAllergens: Allergen[];
  zero: boolean;
}

const emptyTally = (): Tally => ({
  rows: 0, foodRows: 0, auto: 0, autoCorrect: 0, asks: 0, askCorrect: 0, missedAsks: 0, foodCorrect: 0, quantityCorrect: 0,
  allergenErrors: 0, zeroErrors: 0, notesCorrect: 0, optionalCorrect: 0,
});

function foodAllergens(catalog: ReadonlyMap<string, CatalogFood>, key: string | null): Allergen[] {
  const f = key ? catalog.get(key) : undefined;
  return f ? [...(f.allergens ?? []), ...(f.mayContain ?? [])] : [];
}

/**
 * The line's allergens (§7.1): those of the foods read, their «may contain»,
 * and the allergen words of the original text, certain or traces. Words only add.
 */
export function lineAllergens(catalog: ReadonlyMap<string, CatalogFood>, text: string, read: ReadResult): Set<Allergen> {
  const words = allergensInName(text);
  const out = new Set<Allergen>([...words.contains, ...words.mayContain]);
  if (read.ask) return out; // proposed, not matched
  for (const it of read.items) for (const a of foodAllergens(catalog, it.food)) out.add(a);
  return out;
}

export function scoreRow(row: CorpusRow, read: ReadResult, catalog: ReadonlyMap<string, CatalogFood>): RowResult {
  const expected = expectedItems(row);
  const foods = read.items.map((i) => i.food);
  const expectedFoods = expected.map((i) => i.food);
  const foodCorrect =
    read.items.length === 0
      ? expectedFoods.every((f) => f === null)
      : foods.length === expectedFoods.length && foods.every((f, i) => f === expectedFoods[i]);
  const auto = !read.ask && foods.some((f) => f !== null);
  const quantityCorrect =
    read.items.length === 0
      ? expected.every((e) => e.unit === null && e.min === null)
      : read.items.length === expected.length && read.items.every((it, i) => sameQuantity(it, expected[i]!));
  const must = new Set<Allergen>(row.allergens ?? []);
  for (const e of expected) for (const a of foodAllergens(catalog, e.food)) must.add(a);
  const have = lineAllergens(catalog, row.text, read);
  const zero = read.items.some((it) => [it.min, it.max].some((v) => v !== null && new D(v).isZero()));
  return {
    row, read, auto, autoCorrect: auto && foodCorrect, missedAsk: auto && row.ask, foodCorrect, quantityCorrect,
    missingAllergens: [...must].filter((a) => !have.has(a)), zero,
  };
}

export interface Score {
  byType: Record<string, Tally>;
  total: Tally;
  results: RowResult[];
}

export function scoreCorpus(rows: readonly CorpusRow[], reader: Reader, catalog: ReadonlyMap<string, CatalogFood>): Score {
  const byType: Record<string, Tally> = {};
  const total = emptyTally();
  const results: RowResult[] = [];
  for (const row of rows) {
    const read = reader(row.text);
    const r = scoreRow(row, read, catalog);
    results.push(r);
    const first = read.items[0];
    for (const t of [total, (byType[row.type] ??= emptyTally())]) {
      t.rows++;
      if (expectedItems(row).some((e) => e.food !== null)) t.foodRows++;
      if (r.auto) t.auto++;
      if (r.autoCorrect) t.autoCorrect++;
      if (read.ask) t.asks++;
      if (read.ask === row.ask) t.askCorrect++;
      if (r.missedAsk) t.missedAsks++;
      if (r.foodCorrect) t.foodCorrect++;
      if (r.quantityCorrect) t.quantityCorrect++;
      if (r.missingAllergens.length) t.allergenErrors++;
      if (r.zero) t.zeroErrors++;
      if (row.split || noteMatches(row.note, first?.note ?? null)) t.notesCorrect++;
      if ((first?.optional ?? false) === (row.optional ?? false)) t.optionalCorrect++;
    }
  }
  return { byType, total, results };
}

/** The §9.2 rates, as fractions (0–1); null when nothing to divide by. */
export function rates(t: Tally): { precision: number | null; autoRate: number | null; askRate: number | null; quantity: number | null } {
  const div = (a: number, b: number) => (b === 0 ? null : a / b);
  return {
    precision: div(t.autoCorrect, t.auto),
    autoRate: div(t.autoCorrect, t.foodRows),
    askRate: div(t.asks, t.rows),
    quantity: div(t.quantityCorrect, t.rows),
  };
}

const pct = (v: number | null) => (v === null ? "  —  " : `${(v * 100).toFixed(1).padStart(5)}%`);

const HEAD = "tipo           righe  auto  precisione  senza-chiedere  domande  mancate  quantità  allergeni  zeri";

/** A plain text table, one line per type and a total, for the test output. */
export function formatScore(title: string, s: Score): string {
  return [title, HEAD, ...CORPUS_TYPES.filter((ty) => s.byType[ty]).map((ty) => formatTally(ty, s.byType[ty]!)), formatTally("totale", s.total)].join("\n");
}

/** Only the totals: how the held-out part is shown, so its rows never guide a rule (§9.1). */
export function formatTotals(title: string, t: Tally): string {
  return [title, HEAD, formatTally("totale", t)].join("\n");
}

function formatTally(name: string, t: Tally): string {
  const r = rates(t);
  return [
    name.padEnd(14), String(t.rows).padStart(5), String(t.auto).padStart(5), pct(r.precision).padStart(11),
    pct(r.autoRate).padStart(15), pct(r.askRate).padStart(8), String(t.missedAsks).padStart(8), pct(r.quantity).padStart(9),
    String(t.allergenErrors).padStart(10), String(t.zeroErrors).padStart(5),
  ].join(" ");
}
