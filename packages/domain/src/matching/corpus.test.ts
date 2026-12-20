import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import baselineFile from "./corpus.baseline.json" with { type: "json" };
import heldOutFile from "./corpus.held-out.it.json" with { type: "json" };
import developmentFile from "./corpus.it.json" with { type: "json" };
import { parseIngredientsText } from "../recipe-text.ts";
import {
  CORPUS_TYPES,
  type CatalogFood,
  type CorpusFile,
  formatScore,
  formatTotals,
  MIN_HELD_OUT,
  MIN_ROWS,
  type Reader,
  rates,
  type Score,
  scoreCorpus,
  type Tally,
  TYPE_QUOTAS,
  validateRows,
} from "./corpus.ts";
import { buildMatcherIndex, MATCHER_VERSION, matchLine } from "./matcher.ts";

/**
 * The §9.2 targets, all enforced: asks and quantities since step 6, precision
 * and rows matched without asking since the catalogue of step 7
 * (docs/decisions.md, «Catalogo, passo 7»).
 */
const TARGETS = {
  precision: { min: 0.99 },
  autoRate: { min: 0.85 },
  askRate: { max: 0.15 },
  quantity: { min: 0.97 },
} as const;

/**
 * The corpus of docs/algoritmi/alimenti.md §9, measured on the matcher
 * (`matchLine`, step 6 of §10) over the catalogue of the seed file.
 *
 * The domain must not import the ORM, so the catalogue is the same seed file
 * the database is filled from, read as JSON: each ingredient and its public
 * aliases, the name plus `aliases`, as `seedIngredients` inserts them
 * (docs/decisions.md, «Catalogo, passo 5»).
 *
 * The test fails on a malformed corpus, on a regression below the recorded
 * baseline (`corpus.baseline.json`), when the rows differ from those the
 * baseline was measured on, and below the §9.2 targets (`TARGETS`;
 * docs/decisions.md, «Catalogo, passo 6» and «Catalogo, passo 7»). After an intended change, record the new numbers:
 * `CORPUS_BASELINE=update pnpm --filter @boh/domain test corpus` prints the
 * JSON to paste into `corpus.baseline.json`.
 *
 * The held-out part is printed only as totals: its rows, one by one or by
 * type, must never guide a rule (§9.1).
 */

// The domain has no Node types (tsconfig `types: []`): only what this test uses.
declare const process: { stdout: { write(text: string): unknown }; env: Record<string, string | undefined> };

interface SeedFood extends CatalogFood {
  name: string;
  plural?: string;
  parent?: string;
  aliases: string[];
  plurals?: string[];
  regional?: string[];
  abbreviations?: string[];
  varieties?: string[];
}
const seed = seedFile as SeedFood[];
const catalog = new Map<string, CatalogFood>(seed.map((f) => [f.key, f]));

const development = developmentFile as CorpusFile;
const heldOut = heldOutFile as CorpusFile;
type Part = "sviluppo" | "tenute-da-parte";
interface Baseline {
  recorded: string;
  reader: string;
  /** The rows the numbers were measured on: a changed corpus needs a new baseline, visibly. */
  fingerprints: Record<Part, string>;
  parts: Record<Part, Tally>;
}

/** FNV-1a over the rows as JSON: enough to notice that a part changed. */
function fingerprint(rows: unknown): string {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify(rows)) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * The catalogue as `seedIngredients` writes it, as plain data: each ingredient
 * (its key as id, its parent, plural and varieties) and its public aliases of
 * every kind (§4.3). Private aliases do not exist here: the corpus reads for nobody.
 */
const kinds = [["aliases", "sinonimo"], ["plurals", "plurale"], ["regional", "regionale"], ["abbreviations", "abbreviazione"]] as const;
const index = buildMatcherIndex({
  ingredients: seed.map((f) => ({
    id: f.key, name: f.name, parentId: f.parent ?? null, allergens: f.allergens ?? null, mayContain: f.mayContain ?? [], plural: f.plural ?? null,
    varieties: f.varieties ?? null,
  })),
  aliases: seed.flatMap((f) =>
    kinds.flatMap(([field, kind]) => (f[field] ?? []).map((alias) => ({ alias: alias.toLowerCase().trim(), ingredientId: f.key, kind, source: "seed" as const }))),
  ),
});

const unitKey = (it: { quantityKind: string; unit: string | null; unitText: string | null }) =>
  it.quantityKind === "to_taste" ? "qb" : it.quantityKind === "unspecified" ? null : it.unit === "piece" ? "pezzo" : it.unit ?? it.unitText;

/**
 * The matcher (step 6): `parseIngredientsText` (headings and blank lines are
 * skipped, as in the review), then `matchLine`. A line that asks shows its
 * proposal, if it has one: it is not matched until the person confirms, so
 * the scoring gives it only the allergens of its words.
 */
const matcherReader: Reader = (text) => {
  const line = parseIngredientsText([text])[0];
  if (!line) return { items: [], ask: false };
  const m = matchLine(index, line);
  return {
    items: m.items.map((it) => ({
      food: it.ingredientId ?? it.proposed,
      unit: unitKey(it),
      min: it.quantityMin,
      max: it.quantityMax,
      note: it.preparationNote,
      optional: it.optional,
    })),
    ask: m.items.some((it) => it.ask),
  };
};

describe("matching corpus", () => {
  const all = [...development.rows, ...heldOut.rows];

  it("is well formed, with the §9.1 quotas and a held-out part", () => {
    expect(validateRows(all, catalog)).toEqual([]);
    expect(all.length).toBeGreaterThanOrEqual(MIN_ROWS);
    expect(heldOut.rows.length).toBeGreaterThanOrEqual(MIN_HELD_OUT);
    for (const type of CORPUS_TYPES) {
      expect(all.filter((r) => r.type === type).length, type).toBeGreaterThanOrEqual(TYPE_QUOTAS[type]);
      // Every type is in the held-out part too, so its numbers mean something per type.
      expect(heldOut.rows.some((r) => r.type === type), type).toBe(true);
    }
    expect(development.rows.every((r) => r.id.startsWith("s"))).toBe(true);
    expect(heldOut.rows.every((r) => r.id.startsWith("t"))).toBe(true);
  });

  it("meets the §9.2 targets it can, and does not fall below the recorded baseline", () => {
    const scores: Record<Part, Score> = {
      sviluppo: scoreCorpus(development.rows, matcherReader, catalog),
      "tenute-da-parte": scoreCorpus(heldOut.rows, matcherReader, catalog),
    };
    const report: string[] = [];
    // Held-out rows are never printed, one by one or by type: only their totals (§9.1).
    report.push(formatScore(`Corpus, sviluppo (${scores.sviluppo.total.rows} righe)`, scores.sviluppo));
    for (const r of scores.sviluppo.results) {
      if (r.missingAllergens.length) report.push(`  allergeni mancanti ${r.row.id} «${r.row.text}»: ${r.missingAllergens.join(", ")}`);
      if (r.zero) report.push(`  quantità zero ${r.row.id} «${r.row.text}»`);
    }
    report.push(formatTotals(`Corpus, tenute da parte (${scores["tenute-da-parte"].total.rows} righe, solo i totali)`, scores["tenute-da-parte"].total));
    const missingFoods = new Set(all.flatMap((r) => (r.split ?? [r]).map((i) => i.food)).filter((f): f is string => !!f && !catalog.has(f)));
    report.push(`Alimenti attesi che il catalogo non ha: ${missingFoods.size}`);
    // Vitest hides console output of passing tests; the numbers are meant to be seen (§9.2).
    process.stdout.write(`${report.join("\n\n")}\n`);

    if (process.env.CORPUS_BASELINE === "update") {
      const baseline: Baseline = {
        recorded: new Date().toISOString().slice(0, 10),
        reader: `parseIngredientsText + matchLine v${MATCHER_VERSION} sul catalogo di packages/db/seed-data/ingredients.json`,
        fingerprints: { sviluppo: fingerprint(development.rows), "tenute-da-parte": fingerprint(heldOut.rows) },
        parts: { sviluppo: scores.sviluppo.total, "tenute-da-parte": scores["tenute-da-parte"].total },
      };
      process.stdout.write(`\ncorpus.baseline.json:\n${JSON.stringify(baseline, null, 2)}\n`);
      return;
    }

    const baseline = baselineFile as Baseline;
    const rowsOf: Record<Part, unknown> = { sviluppo: development.rows, "tenute-da-parte": heldOut.rows };
    for (const part of Object.keys(scores) as Part[]) {
      const now = scores[part].total;
      const base = baseline.parts[part];
      // Rows added or answers changed: the numbers are not comparable, record them again on purpose.
      expect(fingerprint(rowsOf[part]), `${part}: corpus cambiato, registra di nuovo il punto di partenza`).toBe(baseline.fingerprints[part]);
      const r = rates(now);
      const b = rates(base);
      const atLeast = (name: string, a: number | null, floor: number | null) => {
        if (floor !== null) expect(a ?? 0, `${part}: ${name}`).toBeGreaterThanOrEqual(floor);
      };
      atLeast("precisione degli abbinamenti automatici", r.precision, b.precision);
      atLeast("righe abbinate senza chiedere", r.autoRate, b.autoRate);
      atLeast("quantità e unità giuste", r.quantity, b.quantity);
      expect(now.allergenErrors, `${part}: errori allergene`).toBeLessThanOrEqual(base.allergenErrors);
      expect(now.zeroErrors, `${part}: quantità diventate zero`).toBeLessThanOrEqual(base.zeroErrors);
      expect(now.missedAsks, `${part}: domande mancate`).toBeLessThanOrEqual(base.missedAsks);

      // §9.2, every target blocks from step 7.
      expect(r.askRate ?? 0, `${part}: domande (obiettivo ≤ 15%)`).toBeLessThanOrEqual(TARGETS.askRate.max);
      expect(r.quantity ?? 0, `${part}: quantità giuste (obiettivo ≥ 97%)`).toBeGreaterThanOrEqual(TARGETS.quantity.min);
      expect(r.precision ?? 0, `${part}: precisione (obiettivo ≥ 99%)`).toBeGreaterThanOrEqual(TARGETS.precision.min);
      expect(r.autoRate ?? 0, `${part}: senza chiedere (obiettivo ≥ 85%)`).toBeGreaterThanOrEqual(TARGETS.autoRate.min);
      expect(now.zeroErrors, `${part}: quantità diventate zero (obiettivo 0, blocca)`).toBe(0);
    }
    // Blocking (§9.2): no allergen of the expected ingredient may be missing, in either part. The
    // held-out error of step 6 went with the catalogue of step 7, found by its total only.
    for (const part of Object.keys(scores) as Part[]) expect(scores[part].total.allergenErrors, `${part}: errori allergene (obiettivo 0, blocca)`).toBe(0);
  });
});
