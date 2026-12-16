import type { IngredientLineInput, ScalingStrategy, StepInput } from "@boh/contracts";
import { parseIngredientLine } from "./ingredient-line.ts";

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
      name: p.name || p.rawText,
      ingredientId: null,
      quantityKind: p.quantityKind,
      quantityMin: p.quantityMin,
      quantityMax: p.quantityMax,
      unit: p.unit,
      unitText: p.unitText,
      preparationNote: p.preparationNote,
      optional: p.optional,
      alternativeGroup,
      scaling: row.scaling ?? defaultScaling(p.quantityKind),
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
