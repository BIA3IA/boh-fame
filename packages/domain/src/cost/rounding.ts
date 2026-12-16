import { D } from "../decimal.ts";

/**
 * Integer cents for each row so that the rows sum to `total` (spec §12.10):
 * floor every exact value, then hand out the missing cents to the largest
 * fractional parts, earlier rows first on ties. Deterministic.
 */
export function distributeCents(exact: readonly D[], total: number): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError(`Totale non valido: ${total}`);
  const floors = exact.map((e) => {
    if (e.isNegative()) throw new RangeError("Un importo non può essere negativo");
    return e.floor();
  });
  const floorSum = floors.reduce((s, f) => s + f.toNumber(), 0);
  let rest = total - floorSum;
  if (rest < 0 || rest > exact.length) throw new RangeError("Il totale non è compatibile con le righe");
  const order = exact
    .map((e, i) => ({ i, frac: e.minus(floors[i]!) }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const out = floors.map((f) => f.toNumber());
  for (const { i } of order) {
    if (rest === 0) break;
    out[i]! += 1;
    rest -= 1;
  }
  return out;
}

/** Round a sum of exact cents once, half up, and split it over the rows. */
export function roundAndDistribute(exact: readonly D[]): { total: number; rows: number[] } {
  const sum = exact.reduce((s, e) => s.plus(e), new D(0));
  const total = sum.toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();
  return { total, rows: distributeCents(exact, total) };
}
