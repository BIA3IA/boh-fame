import type { Quantity, Unit, Unmeasured } from "@boh/contracts";
import { D, formatEuro, formatNumberIt, unitLabel } from "@boh/domain";

export const euro = (cents: number) => formatEuro(cents);

/** "1,5 kg", "250 g", "3 pz": base units are shown in a readable size. */
export function qtyLabel(q: Quantity | { value: string; unit: Unit }): string {
  let value = new D(q.value);
  let unit: string = q.unit;
  if (q.unit === "g" && value.gte(1000)) {
    value = value.div(1000);
    unit = "kg";
  } else if (q.unit === "ml" && value.gte(1000)) {
    value = value.div(1000);
    unit = "l";
  }
  const shown = formatNumberIt(value.toDecimalPlaces(6).toString(), unit === "kg" || unit === "l" ? null : (q.unit as Unit)).text;
  // A no-break space: «500» never ends a line with its «g» on the next.
  return `${shown}\u00a0${unit === "piece" ? "pz" : unit}`;
}

/** "1 rotolo", "2 pizzichi + q.b.": the part of a need no weight is known for. Alone, without words, "q.b.". */
export function unmeasuredLabel(u: Unmeasured | undefined): string {
  const amounts = (u?.amounts ?? []).map((a) => `${formatNumberIt(a.value, null).text}\u00a0${unitLabel(a.unit, new D(a.value).gt(1))}`);
  return [...amounts, ...(u?.toTaste || amounts.length === 0 ? ["q.b."] : [])].join(" + ");
}

/** "16 dic 2026" or "16 dic 2026, 18:30" for instants. */
export function observedLabel(iso: string, precision: "instant" | "date"): string {
  const d = new Date(iso);
  return precision === "date"
    ? d.toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Rome" })
    : d.toLocaleString("it-IT", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
}

export const UNIT_OPTIONS: Array<{ value: Unit; label: string }> = [
  { value: "g", label: "g" },
  { value: "kg", label: "kg" },
  { value: "ml", label: "ml" },
  { value: "l", label: "l" },
  { value: "piece", label: "pezzi" },
];

/** Italian input ("1,5") → API decimal string ("1.5"); null when not a positive number. */
export function parseAmount(text: string): string | null {
  const t = text.trim().replace(",", ".");
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(t)) return null;
  return new D(t).gt(0) ? new D(t).toString() : null;
}

/** "3,49" or "3.49" euro → integer cents. */
export function parseEuroToCents(text: string): number | null {
  const t = text.trim().replace("€", "").trim().replace(",", ".");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return null;
  return new D(t).times(100).toNumber();
}

export const todayInRome = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(new Date());

/** What a q.b. row's price is, in the recipe and in the shopping list alike (docs/decisions.md, «La spesa q.b.»). */
export const ONE_PACKAGE_ESTIMATE = "prezzo stimato di una confezione";
