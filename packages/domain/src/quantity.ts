import type { Dimension, Quantity, Unit } from "@boh/contracts";
import { D, parseDecimalString, toDecimalString } from "./decimal.ts";

/** Base unit per dimension: grams, millilitres, pieces (spec §9.3). */
const UNIT_TABLE: Record<Unit, { dimension: Dimension; toBase: string }> = {
  mg: { dimension: "mass", toBase: "0.001" },
  g: { dimension: "mass", toBase: "1" },
  kg: { dimension: "mass", toBase: "1000" },
  ml: { dimension: "volume", toBase: "1" },
  cl: { dimension: "volume", toBase: "10" },
  l: { dimension: "volume", toBase: "1000" },
  piece: { dimension: "count", toBase: "1" },
};

export const BASE_UNIT: Record<Dimension, Unit> = { mass: "g", volume: "ml", count: "piece" };

export class IncompatibleDimensionsError extends Error {
  readonly left: Dimension;
  readonly right: Dimension;
  constructor(left: Dimension, right: Dimension) {
    super(`Dimensioni incompatibili: ${left} e ${right}. Serve una conversione specifica registrata.`);
    this.name = "IncompatibleDimensionsError";
    this.left = left;
    this.right = right;
  }
}

export function dimensionOf(unit: Unit): Dimension {
  return UNIT_TABLE[unit].dimension;
}

/** A quantity normalized to its base unit, kept as an exact decimal. */
export interface BaseQuantity {
  dimension: Dimension;
  value: D;
}

export function toBase(q: Quantity): BaseQuantity {
  const row = UNIT_TABLE[q.unit];
  return { dimension: row.dimension, value: parseDecimalString(q.value).times(row.toBase) };
}

export function fromBase(b: BaseQuantity): Quantity {
  return { value: toDecimalString(b.value), unit: BASE_UNIT[b.dimension] };
}

function assertSameDimension(a: BaseQuantity, b: BaseQuantity): void {
  if (a.dimension !== b.dimension) throw new IncompatibleDimensionsError(a.dimension, b.dimension);
}

export function addBase(a: BaseQuantity, b: BaseQuantity): BaseQuantity {
  assertSameDimension(a, b);
  return { dimension: a.dimension, value: a.value.plus(b.value) };
}

/** Remaining requirement after covering with `available`; never below zero (spec §26.3). */
export function shortfall(required: BaseQuantity, available: BaseQuantity): BaseQuantity {
  assertSameDimension(required, available);
  const rest = required.value.minus(available.value);
  return { dimension: required.dimension, value: rest.isNegative() ? new D(0) : rest };
}

export function compareBase(a: BaseQuantity, b: BaseQuantity): -1 | 0 | 1 {
  assertSameDimension(a, b);
  return a.value.comparedTo(b.value) as -1 | 0 | 1;
}

/** How many base units one `unit` is worth (kg → 1000 g). */
export function unitToBaseFactor(unit: Unit): D {
  return new D(UNIT_TABLE[unit].toBase);
}
