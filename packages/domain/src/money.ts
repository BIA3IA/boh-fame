import { D } from "./decimal.ts";

/** Round an exact decimal amount of cents to integer cents, half up (spec §12.10). */
export function roundCents(exactCents: D): number {
  if (exactCents.isNegative()) throw new RangeError("Un importo non può essere negativo");
  return exactCents.toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();
}

/** Sum integer cents. A null (unknown price) is never treated as zero: the result is null. */
export function sumKnownCents(values: readonly (number | null)[]): number | null {
  let total = 0;
  for (const v of values) {
    if (v === null) return null;
    if (!Number.isSafeInteger(v) || v < 0) throw new RangeError(`Centesimi non validi: ${v}`);
    total += v;
  }
  return total;
}

const EURO = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });

/** "3,40 €" — formatting only; the engine never works in euros. */
export function formatEuro(cents: number): string {
  return EURO.format(cents / 100);
}
