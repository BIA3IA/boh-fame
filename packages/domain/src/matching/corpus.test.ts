import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import baselineFile from "./corpus.baseline.json" with { type: "json" };
import heldOutFile from "./corpus.held-out.it.json" with { type: "json" };
import developmentFile from "./corpus.it.json" with { type: "json" };
import { normalizeIngredientName } from "../ingredient-line.ts";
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

/**
 * The corpus of docs/algoritmi/alimenti.md §9, measured on the reader and
 * resolver of today (step 5 of §10: the baseline, before the matcher).
 *
 * The resolver of today (`packages/db/src/recipes/resolve.ts`) is an exact
 * lookup of approved aliases in the database. The domain must not import the
 * ORM, so here it is rebuilt from the same seed file, read as JSON: the
 * public aliases are the food's name plus its `aliases`, as `seedIngredients`
 * inserts them (docs/decisions.md, «Catalogo, passo 5»).
 *
 * The test fails on a malformed corpus and on a regression below the recorded
 * baseline (`corpus.baseline.json`), and when the rows differ from those the
 * baseline was measured on. It does not fail on the §9.2 targets yet:
 * they apply from step 6, the matcher. After an intended change, record the
 * new numbers: `CORPUS_BASELINE=update pnpm --filter @boh/domain test corpus` prints
 * the JSON to paste into `corpus.baseline.json`.
 */

// The domain has no Node types (tsconfig `types: []`): only what this test uses.
declare const process: { stdout: { write(text: string): unknown }; env: Record<string, string | undefined> };

interface SeedFood extends CatalogFood {
  name: string;
  aliases: string[];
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

/** Public aliases → food keys, as `seedIngredients` writes them and `resolveIngredientNames` reads them. */
const byAlias = new Map<string, string[]>();
for (const f of seed) {
  for (const alias of new Set([f.name, ...f.aliases].map((a) => a.toLowerCase().trim()))) {
    const list = byAlias.get(alias) ?? [];
    if (!list.includes(f.key)) list.push(f.key);
    byAlias.set(alias, list);
  }
}

/**
 * Today: `parseIngredientsText` (headings and blank lines are skipped), then
 * one exact alias lookup on the name. One food is `inferred` (no question);
 * several stay `unresolved` with candidates, and the person is asked (§6.5,
 * «nessuna… sì, se ci sono candidati»); none stays unresolved, unasked.
 */
const todayReader: Reader = (text) => {
  const line = parseIngredientsText([text])[0];
  if (!line) return { items: [], ask: false };
  const candidates = byAlias.get(normalizeIngredientName(line.name)) ?? [];
  const unit =
    line.quantityKind === "to_taste" ? "qb" : line.quantityKind === "unspecified" ? null : line.unit === "piece" ? "pezzo" : line.unit ?? line.unitText;
  return {
    items: [
      {
        food: candidates.length === 1 ? candidates[0]! : null,
        unit,
        min: line.quantityMin,
        max: line.quantityMax,
        note: line.preparationNote,
        optional: line.optional,
      },
    ],
    ask: candidates.length > 1,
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

  it("does not fall below the recorded baseline of today's reader", () => {
    const scores: Record<Part, Score> = {
      sviluppo: scoreCorpus(development.rows, todayReader, catalog),
      "tenute-da-parte": scoreCorpus(heldOut.rows, todayReader, catalog),
    };
    const report: string[] = [];
    // The held-out part shows only its totals: its rows, one by one or by type, must never guide a rule (§9.1).
    const dev = scores.sviluppo;
    report.push(formatScore(`Corpus, sviluppo (${dev.total.rows} righe)`, dev));
    for (const r of dev.results) {
      if (r.missingAllergens.length) report.push(`  allergeni mancanti ${r.row.id} «${r.row.text}»: ${r.missingAllergens.join(", ")}`);
      if (r.zero) report.push(`  quantità zero ${r.row.id} «${r.row.text}»`);
    }
    report.push(formatTotals(`Corpus, tenute da parte (${scores["tenute-da-parte"].total.rows} righe, solo i totali)`, scores["tenute-da-parte"].total));
    const missingFoods = new Set(all.flatMap((r) => (r.split ?? [r]).map((i) => i.food)).filter((f): f is string => !!f && !catalog.has(f)));
    report.push(`Alimenti attesi non ancora nel catalogo (passo 7): ${missingFoods.size}`);
    // Vitest hides console output of passing tests; the numbers are meant to be seen (§9.2).
    process.stdout.write(`${report.join("\n\n")}\n`);

    if (process.env.CORPUS_BASELINE === "update") {
      const baseline: Baseline = {
        recorded: new Date().toISOString().slice(0, 10),
        reader: "parseIngredientsText + sinonimi esatti di packages/db/seed-data/ingredients.json",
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
    }
  });
});
