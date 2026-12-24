import type { IngredientLineInput, ScalingStrategy, StepInput } from "@boh/contracts";
import { type ParsedIngredientLine, parseIngredientLine, readAsBefore } from "./ingredient-line.ts";

/**
 * Plain-text recipe format shared by the manual form and the internal JSON
 * import (spec §M1.1):
 *
 *   Per il sugo:                 ← a line ending with ":" opens a section
 *   200 ml di latte
 *   oppure 200 ml di bevanda di soia   ← "oppure" joins the previous line's choice
 *   sale q.b.
 *
 * Steps: one per line (or paragraph); section headers work the same way.
 */

const SECTION_RE = /^(.{1,80}):$/;
const ALTERNATIVE_RE = /^(?:oppure|o)\s+/i;

export interface IngredientTextLine {
  text: string;
  scaling?: ScalingStrategy;
}

export function defaultScaling(kind: IngredientLineInput["quantityKind"]): ScalingStrategy {
  return kind === "to_taste" || kind === "unspecified" ? "to_taste" : "linear";
}

export type LineReading = Pick<IngredientLineInput, "name" | "quantityKind" | "quantityMin" | "quantityMax" | "unit" | "unitText" | "preparationNote" | "scaling">;

const readingOf = (p: ParsedIngredientLine): LineReading => ({
  name: p.name || p.rawText,
  quantityKind: p.quantityKind,
  quantityMin: p.quantityMin,
  quantityMax: p.quantityMax,
  unit: p.unit,
  unitText: p.unitText,
  preparationNote: p.preparationNote,
  scaling: defaultScaling(p.quantityKind),
});

const sameReading = (a: LineReading, b: LineReading) =>
  a.name === b.name && a.quantityKind === b.quantityKind && a.unit === b.unit && a.unitText === b.unitText &&
  a.quantityMin === b.quantityMin && a.quantityMax === b.quantityMax && a.preparationNote === b.preparationNote && a.scaling === b.scaling;

/**
 * Today's reading of a line saved without its amount, from the text kept with it («cipolle 1» with
 * no quantity → «cipolle», one piece), or with the weight of each piece in its name («cotechino da
 * 500 g» → «cotechino», 500 g); null when there is nothing to correct (alimenti.md §6.8).
 * Only a line that is still exactly what a past reader made of that text: any other value was
 * given by a person or another source, and stays. Once corrected it no longer is, so a second run finds nothing.
 */
export function rereadLine(stored: LineReading & { rawText: string }): LineReading | null {
  const amountless = stored.quantityKind === "unspecified" || stored.quantityKind === "to_taste";
  // The weight of each piece was left in the name: «cotechino da 500 g», one piece.
  if (!amountless && !(stored.unit === "piece" && / da \d/.test(stored.name))) return null;
  if (!readAsBefore(stored.rawText).some((p) => sameReading(stored, readingOf(p)))) return null;
  const now = readingOf(parseIngredientLine(stored.rawText));
  return sameReading(stored, now) ? null : now;
}

export function parseIngredientsText(input: string | Array<string | IngredientTextLine>): IngredientLineInput[] {
  const rows: IngredientTextLine[] = (typeof input === "string" ? input.split(/\r?\n/) : input).map((r) =>
    typeof r === "string" ? { text: r } : r,
  );
  const out: IngredientLineInput[] = [];
  let section: string | null = null;
  let groupCounter = 0;

  for (const row of rows) {
    const text = row.text.trim();
    if (text === "") continue;
    const header = SECTION_RE.exec(text);
    if (header) {
      section = header[1]!.trim();
      continue;
    }
    const alt = ALTERNATIVE_RE.exec(text);
    const lineText = alt ? text.slice(alt[0].length) : text;
    const p = parseIngredientLine(lineText);
    let alternativeGroup: string | null = null;
    if (alt && out.length > 0) {
      const prev = out[out.length - 1]!;
      if (!prev.alternativeGroup) prev.alternativeGroup = `a${++groupCounter}`;
      alternativeGroup = prev.alternativeGroup;
    }
    out.push({
      rawText: p.rawText,
      section,
      ...readingOf(p),
      ingredientId: null,
      optional: p.optional,
      alternativeGroup,
      ...(row.scaling ? { scaling: row.scaling } : {}),
    });
  }
  return out;
}

/** Back to the editable text form: the raw text is kept, so a round trip is stable. */
export function ingredientsToText(lines: ReadonlyArray<Pick<IngredientLineInput, "rawText" | "section" | "alternativeGroup">>): string {
  const out: string[] = [];
  let section: string | null | undefined;
  let prevGroup: string | null | undefined = null;
  for (const l of lines) {
    const s = l.section ?? null;
    if (s !== section) {
      if (s !== null) {
        if (out.length > 0) out.push("");
        out.push(`${s}:`);
      }
      section = s;
      prevGroup = null;
    }
    const joined = l.alternativeGroup && l.alternativeGroup === prevGroup;
    out.push(joined ? `oppure ${l.rawText}` : l.rawText);
    prevGroup = l.alternativeGroup ?? null;
  }
  return out.join("\n");
}

export function parseStepsText(input: string | string[]): StepInput[] {
  const rows = typeof input === "string" ? input.split(/\r?\n/) : input;
  const out: StepInput[] = [];
  let section: string | null = null;
  for (const raw of rows) {
    const text = raw.trim();
    if (text === "") continue;
    const header = SECTION_RE.exec(text);
    if (header && text.length <= 60) {
      section = header[1]!.trim();
      continue;
    }
    out.push({ section, text: text.replace(/^\d+[.)]\s+/, ""), timerSeconds: null });
  }
  return out;
}

export function stepsToText(steps: ReadonlyArray<{ section: string | null; text: string }>): string {
  const out: string[] = [];
  let section: string | null | undefined;
  for (const s of steps) {
    if ((s.section ?? null) !== section) {
      if (s.section) {
        if (out.length > 0) out.push("");
        out.push(`${s.section}:`);
      }
      section = s.section ?? null;
    }
    out.push(s.text);
  }
  return out.join("\n");
}
