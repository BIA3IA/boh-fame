/**
 * Wheel of fortune for the group game ("ognuno sceglie un piatto, decide la ruota").
 * The winner is drawn once, on the server, with an injected random source; every
 * browser then animates the same wheel to the same slice. Slices are laid out
 * clockwise from 12 o'clock and the pointer sits at 12 o'clock.
 */

export const WHEEL_MAX_ENTRIES = 24;

/** Uniform index in [0, count). `random` returns a float in [0, 1), like Math.random. */
export function pickWheelIndex(count: number, random: () => number): number {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("La ruota ha bisogno di almeno un piatto");
  const r = random();
  if (!(r >= 0 && r < 1)) throw new RangeError("random() deve restituire un numero in [0, 1)");
  return Math.min(count - 1, Math.floor(r * count));
}

/** Angle of one slice, in degrees. */
export function wheelSliceAngle(count: number): number {
  return 360 / count;
}

/** Centre of slice `index`, in degrees clockwise from 12 o'clock. */
export function wheelSliceCenter(index: number, count: number): number {
  return (index + 0.5) * wheelSliceAngle(count);
}

/**
 * Which slice is under the pointer when the wheel is rotated by `rotation` degrees
 * clockwise. Slice boundaries go to the next slice.
 */
export function wheelIndexAt(rotation: number, count: number): number {
  const underPointer = mod(-rotation, 360);
  return Math.min(count - 1, Math.floor(underPointer / wheelSliceAngle(count)));
}

export type WheelSpinOptions = {
  /** Rotation the wheel already has (the wheel keeps spinning forward from there). */
  from?: number;
  /** Full turns before landing; at least 1. */
  turns?: number;
  /**
   * Offset from the slice centre, as a fraction of half a slice in [-1, 1]. It makes
   * the landing look natural. It is clamped to ±0.8, so the slice is never ambiguous.
   */
  jitter?: number;
};

/**
 * Final rotation (degrees, clockwise, always greater than `from`) that lands slice
 * `index` under the pointer after `turns` full turns.
 */
export function wheelTargetRotation(index: number, count: number, options: WheelSpinOptions = {}): number {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("La ruota ha bisogno di almeno un piatto");
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError("Spicchio fuori dalla ruota");
  const from = options.from ?? 0;
  const turns = Math.max(1, Math.floor(options.turns ?? 5));
  const jitter = Math.max(-0.8, Math.min(0.8, options.jitter ?? 0));
  const slice = wheelSliceAngle(count);
  const landing = -(wheelSliceCenter(index, count) + jitter * (slice / 2));
  const delta = mod(landing - from, 360);
  return from + turns * 360 + delta;
}

function mod(a: number, n: number): number {
  return ((a % n) + n) % n;
}
