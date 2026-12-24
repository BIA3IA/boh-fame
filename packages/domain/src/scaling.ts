import type { RecipeYield, Unit, YieldKind } from "@boh/contracts";
import { D, parseDecimalString, parseItalianNumber, toDecimalString } from "./decimal.ts";
import type { QuantityKind } from "./ingredient-line.ts";
import { unitLabel } from "./units.ts";

export type ScalingStrategy = "linear" | "fixed" | "to_taste" | "manual";

/**
 * Yield parsing (spec §7.4). "12 biscotti" stays 12 pieces and never becomes 12
 * people; ranges and unclear text keep a null value instead of a guess.
 */
export function parseYield(raw: string | null | undefined): RecipeYield {
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  if (text === "") return { raw: null, kind: "unknown", value: null };

  const lower = text.toLowerCase().replace(/^dosi\s+(?:per\s*:?\s*)?/, "per ");
  const people = /^(?:per\s+)?(\d+)\s*(?:persone|persona|porzioni|porzione|coperti|commensali)?$/.exec(lower);
  if (people) return { raw: text, kind: "servings", value: people[1]! };
  if (/^(?:per\s+)?\d+\s*(?:-|–|a|o)\s*\d+\s*(?:persone|porzioni)?$/.test(lower)) {
    return { raw: text, kind: "servings", value: null };
  }
  const weight = /^(\d+(?:[.,]\d+)?)\s*(g|gr|grammi|kg)\b/.exec(lower);
  if (weight) {
    const n = parseItalianNumber(weight[1]!);
    if (n) return { raw: text, kind: "weight", value: toDecimalString(weight[2] === "kg" ? n.times(1000) : n) };
  }
  const pieces = /^(?:circa\s+)?(\d+)\s+([a-zàèéêìòù'’ ]+)$/.exec(lower);
  // «4 o più persone» and «6 persone abbondanti» are not four or six of something.
  if (pieces && !/circa|più|\b(?:person[ae]|porzion[ei]|coperti|commensali)\b/.test(lower)) return { raw: text, kind: "pieces", value: pieces[1]! };
  return { raw: text, kind: "unknown", value: null };
}

export interface YieldTarget {
  kind: YieldKind;
  value: string;
}

/**
 * Scaling factor k = target / original. null when the yield is unknown or of a
 * different kind: pieces are never scaled by a number of people.
 */
export function scaleFactor(original: RecipeYield, target: YieldTarget): D | null {
  if (original.kind === "unknown" || original.value === null) return null;
  if (original.kind !== target.kind) return null;
  const base = parseDecimalString(original.value);
  if (base.isZero()) return null;
  return parseDecimalString(target.value).div(base);
}

export interface ScalableLine {
  quantityKind: QuantityKind;
  quantityMin: string | null;
  quantityMax: string | null;
  unit: Unit | null;
  unitText: string | null;
  scaling: ScalingStrategy;
}

export type ScaledQuantity =
  | { kind: "scaled"; min: string; max: string; unit: Unit | null; unitText: string | null; rounding: RoundingSuggestion | null }
  | { kind: "fixed"; min: string; max: string; unit: Unit | null; unitText: string | null }
  | { kind: "manual"; min: string; max: string; unit: Unit | null; unitText: string | null; theoreticalMin: string; theoreticalMax: string }
  | { kind: "to_taste" }
  | { kind: "unspecified" };

/** Indivisible quantity after scaling: the user picks, nothing is rounded silently. */
export interface RoundingSuggestion {
  theoretical: string;
  options: string[];
}

function isIndivisible(line: ScalableLine): boolean {
  return line.unit === "piece" || (line.unit === null && line.unitText !== null);
}

export function scaleLine(line: ScalableLine, factor: D): ScaledQuantity {
  if (line.quantityKind === "to_taste") return { kind: "to_taste" };
  if (line.quantityKind === "unspecified" || line.quantityMin === null || line.quantityMax === null) {
    return { kind: "unspecified" };
  }
  const min = parseDecimalString(line.quantityMin);
  const max = parseDecimalString(line.quantityMax);
  if (line.scaling === "fixed") {
    return { kind: "fixed", min: line.quantityMin, max: line.quantityMax, unit: line.unit, unitText: line.unitText };
  }
  const sMin = toDecimalString(min.times(factor));
  const sMax = toDecimalString(max.times(factor));
  if (line.scaling === "manual" || line.scaling === "to_taste") {
    return {
      kind: "manual",
      min: line.quantityMin,
      max: line.quantityMax,
      unit: line.unit,
      unitText: line.unitText,
      theoreticalMin: sMin,
      theoreticalMax: sMax,
    };
  }
  let rounding: RoundingSuggestion | null = null;
  if (isIndivisible(line) && line.quantityKind === "exact") {
    const theoretical = min.times(factor);
    if (!theoretical.isInteger()) {
      const floor = theoretical.floor();
      const ceil = theoretical.ceil();
      const options = [floor, ceil].filter((v) => v.gt(0)).map((v) => toDecimalString(v));
      rounding = { theoretical: toDecimalString(theoretical), options };
    }
  }
  return { kind: "scaled", min: sMin, max: sMax, unit: line.unit, unitText: line.unitText, rounding };
}

const UNIT_LABEL: Record<Unit, string> = { mg: "mg", g: "g", kg: "kg", ml: "ml", cl: "cl", l: "l", piece: "" };

/**
 * Italian display of a decimal: comma separator; grams and millilitres above 10
 * are shown whole, smaller values with up to two decimals. `approx` says the
 * display differs from the exact value.
 */
export function formatNumberIt(value: string, unit: Unit | null): { text: string; approx: boolean } {
  const exact = parseDecimalString(value);
  const places = (unit === "g" || unit === "ml" || unit === "mg") && exact.gte(10) ? 0 : 2;
  const shown = exact.toDecimalPlaces(places, D.ROUND_HALF_UP);
  const fixed = shown.toFixed(places);
  const text = (places > 0 ? fixed.replace(/\.?0+$/, "") : fixed).replace(".", ",");
  return { text: text === "" ? "0" : text, approx: !shown.eq(exact) };
}

/** "250 g", "1,5 kg", "2", "2 cucchiai", "200–250 g". Returns null for q.b./unspecified. */
export function formatQuantityIt(min: string, max: string, unit: Unit | null, unitText: string | null): string {
  const a = formatNumberIt(min, unit);
  const b = formatNumberIt(max, unit);
  const approx = a.approx || b.approx ? "≈ " : "";
  const number = min === max ? a.text : `${a.text}–${b.text}`;
  let label = unit ? UNIT_LABEL[unit] : "";
  if (!unit && unitText) {
    label = unitLabel(unitText, parseDecimalString(max).gt(1));
  }
  return `${approx}${number}${label ? ` ${label}` : ""}`;
}

/**
 * Total time (spec §7.5): a declared total wins; otherwise it is derived only
 * when the caller knows the phases are sequential and every phase is known.
 */
export function deriveTotalMinutes(times: {
  prepMinutes: number | null;
  cookMinutes: number | null;
  restMinutes: number | null;
  totalMinutes: number | null;
}, phasesAreSequential: boolean): { totalMinutes: number | null; totalIsDerived: boolean } {
  if (times.totalMinutes !== null) return { totalMinutes: times.totalMinutes, totalIsDerived: false };
  if (!phasesAreSequential) return { totalMinutes: null, totalIsDerived: false };
  const parts = [times.prepMinutes, times.cookMinutes, times.restMinutes];
  if (parts.some((p) => p === null)) return { totalMinutes: null, totalIsDerived: false };
  return { totalMinutes: parts.reduce<number>((s, p) => s + (p ?? 0), 0), totalIsDerived: true };
}
