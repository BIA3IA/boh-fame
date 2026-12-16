import Decimal from "decimal.js";

/**
 * Dedicated Decimal constructor so the engine's precision and rounding never
 * depend on global state set by another module.
 */
export const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export type D = InstanceType<typeof D>;

const DECIMAL_RE = /^\d{1,14}(\.\d{1,6})?$/;

/** Serialize to the API decimal string format: no exponent, at most 6 decimals, trimmed. */
export function toDecimalString(value: D): string {
  if (value.isNegative()) throw new RangeError("Le quantità non possono essere negative");
  const fixed = value.toDecimalPlaces(6, D.ROUND_HALF_UP).toFixed(6);
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed === "" ? "0" : trimmed;
}

export function parseDecimalString(value: string): D {
  if (!DECIMAL_RE.test(value)) throw new RangeError(`Quantità decimale non valida: ${value}`);
  return new D(value);
}

/**
 * Parse a number as Italians write it: "1,5", "1.5", "1.000,5" (thousands dot)
 * and Unicode fractions like "½". Returns null when the text is not a plain number.
 */
export function parseItalianNumber(text: string): D | null {
  const fractions: Record<string, string> = { "½": "0.5", "¼": "0.25", "¾": "0.75", "⅓": "0.333333", "⅔": "0.666667" };
  const t = text.trim();
  const unicode = /^(\d+)?\s*([½¼¾⅓⅔])$/.exec(t);
  if (unicode) {
    const whole = unicode[1] ? new D(unicode[1]) : new D(0);
    return whole.plus(fractions[unicode[2]!]!);
  }
  const frac = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (frac) {
    const den = new D(frac[2]!);
    if (den.isZero()) return null;
    return new D(frac[1]!).div(den);
  }
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) return new D(t.replace(/\./g, "").replace(",", "."));
  if (/^\d+(,\d+)?$/.test(t)) return new D(t.replace(",", "."));
  if (/^\d+\.\d+$/.test(t)) return new D(t);
  return null;
}
