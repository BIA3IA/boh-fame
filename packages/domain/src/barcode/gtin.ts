/**
 * Barcode numbers: check them and bring them to one form before any lookup
 * (`docs/algoritmi/codice-a-barre.md`, §3.1 and «Per chi scrive il codice», §A).
 *
 * Pure: no I/O. The numbers are GS1 GTINs (EAN-13, EAN-8, UPC-A, UPC-E, GTIN-14).
 */

/**
 * - `gtin`: an ordinary product code, the same in every shop.
 * - `store_internal`: printed by one shop or chain (restricted circulation:
 *   weighed goods, in-store labels). Only meaningful inside that chain; never
 *   sent to an outside database.
 * - `not_food`: books, magazines, coupons. Not looked up.
 */
export type BarcodeKind = "gtin" | "store_internal" | "not_food";

/** The symbology a camera reader reports. Typed by hand, it is missing. */
export type BarcodeFormat = "ean_13" | "ean_8" | "upc_a" | "upc_e" | "gtin_14";

/**
 * `digits`: something other than digits, or eight digits the reader called a
 * UPC-E that cannot be one (number system 2–9).
 */
export type ParsedCode =
  | { ok: true; gtin: string; kind: BarcodeKind }
  | { ok: false; reason: "length" | "digits" | "check_digit" };

/**
 * Spaces (any Unicode space, NBSP included), hyphens and dashes people type or
 * paste, and the invisible marks copied text carries (soft hyphen, zero-width
 * space, word joiner).
 */
const SEPARATORS = /[\s\-\u00ad\u200b\u2010-\u2015\u2060\u2212\ufe63\uff0d]/gu;
const DIGITS = /^[0-9]*$/;
const LENGTHS = new Set([8, 12, 13, 14]);

/**
 * GS1 check digit (modulo 10) for the digits before it: weights 3 and 1
 * alternate, starting with 3 on the digit just left of the check digit.
 * The same rule serves every GTIN length, so left zeros never change it.
 */
export function gs1CheckDigit(body: string): number {
  if (!DIGITS.test(body) || body.length === 0) {
    throw new Error("gs1CheckDigit: body must be digits");
  }
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = body.charCodeAt(body.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function hasValidCheckDigit(code: string): boolean {
  return gs1CheckDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/**
 * UPC-E (8 digits: number system 0 or 1, six digits, check digit) expanded to
 * its UPC-A (12 digits). Returns null when the number system is not 0 or 1 or
 * the check digit, which belongs to the expanded UPC-A, does not match.
 */
export function expandUpcE(code: string): string | null {
  if (code.length !== 8 || !DIGITS.test(code)) return null;
  const numberSystem = code[0];
  if (numberSystem !== "0" && numberSystem !== "1") return null;
  const [d1, d2, d3, d4, d5, d6] = code.slice(1, 7);
  let body: string;
  switch (d6) {
    case "0":
    case "1":
    case "2":
      body = `${d1}${d2}${d6}0000${d3}${d4}${d5}`;
      break;
    case "3":
      body = `${d1}${d2}${d3}00000${d4}${d5}`;
      break;
    case "4":
      body = `${d1}${d2}${d3}${d4}00000${d5}`;
      break;
    default:
      body = `${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  }
  const upcA = `${numberSystem}${body}${code[7]}`;
  return hasValidCheckDigit(upcA) ? upcA : null;
}

/**
 * The single form a code is stored and looked up under: 8 digits for an EAN-8,
 * 13 for EAN-13 and UPC-A, 14 only for a GTIN-14 whose indicator is not 0.
 * Expects digits with a valid check digit.
 */
function canonical(code: string): string {
  let gtin = code;
  if (gtin.length === 14 && gtin.startsWith("0")) gtin = gtin.slice(1);
  if (gtin.length === 12) gtin = `0${gtin}`;
  // An EAN-8 written long (GTIN-8 right-aligned in 13 digits).
  if (gtin.length === 13 && gtin.startsWith("00000")) gtin = gtin.slice(5);
  return gtin;
}

function kindOf(gtin: string): BarcodeKind {
  if (gtin.length === 8) {
    // GS1 restricted circulation numbers for GTIN-8 (RCN-8).
    return gtin.startsWith("0") || gtin.startsWith("2") ? "store_internal" : "gtin";
  }
  // A GTIN-14 with indicator 1–9 (a case of several packs, or a variable
  // measure item for 9): its GS1 prefix starts after the indicator.
  const ean13 = gtin.length === 14 ? gtin.slice(1) : gtin;
  // …and may hold an EAN-8 written long, which keeps the EAN-8 rules.
  if (ean13.startsWith("00000")) return kindOf(ean13.slice(5));
  // 20–29: restricted circulation (weighed goods, in-store numbers);
  // 02…, 04…: UPC number systems 2 and 4 written as EAN-13.
  if (/^(2|02|04)/.test(ean13)) return "store_internal";
  // 977 ISSN (magazines), 978–979 ISBN/ISMN (books, music), 98–99 coupons and receipts.
  if (/^(97[789]|98|99)/.test(ean13)) return "not_food";
  return "gtin";
}

/**
 * Checks a code read by the camera or typed by hand and puts it in its single
 * form. `format` comes from the reader and only matters for 8 digits: those are
 * an EAN-8 unless the reader says `upc_e` (nobody types a UPC-E in Italy). For
 * other lengths the number of digits decides.
 */
export function parseBarcode(raw: string, format?: BarcodeFormat): ParsedCode {
  const code = raw.replace(SEPARATORS, "");
  if (!DIGITS.test(code)) return { ok: false, reason: "digits" };
  if (!LENGTHS.has(code.length)) return { ok: false, reason: "length" };

  if (code.length === 8 && format === "upc_e") {
    // A UPC-E exists only in number systems 0 and 1.
    if (code[0] !== "0" && code[0] !== "1") return { ok: false, reason: "digits" };
    const upcA = expandUpcE(code);
    if (upcA === null) return { ok: false, reason: "check_digit" };
    const gtin = canonical(upcA);
    return { ok: true, gtin, kind: kindOf(gtin) };
  }

  if (!hasValidCheckDigit(code)) return { ok: false, reason: "check_digit" };
  const gtin = canonical(code);
  return { ok: true, gtin, kind: kindOf(gtin) };
}
