import { type BarcodeFormat, type BarcodeKind, parseBarcode } from "@boh/domain";

/** A code the reader or the field accepted: checked and in its single form (`parseBarcode`). */
export interface ScannedCode {
  gtin: string;
  kind: BarcodeKind;
  /** What the camera reader said it read; typed by hand, null. */
  format: BarcodeFormat | null;
  via: "camera" | "manual";
}

const READER_FORMATS: Record<string, BarcodeFormat> = { ean_13: "ean_13", ean_8: "ean_8", upc_a: "upc_a", upc_e: "upc_e" };

/** A reading from the camera, or null when it is not a retail code that checks out. */
export function cameraCode(rawValue: string, format: string): ScannedCode | null {
  const known = READER_FORMATS[format];
  if (!known) return null;
  const parsed = parseBarcode(rawValue, known);
  return parsed.ok ? { gtin: parsed.gtin, kind: parsed.kind, format: known, via: "camera" } : null;
}

export type ManualResult = { ok: true; code: ScannedCode } | { ok: false; message: string };

/**
 * The field under «Scansiona» (§2.3): 8, 12, 13 or 14 digits, spaces allowed, the check digit
 * checked here, before anything goes to the server.
 */
export function manualCode(raw: string): ManualResult {
  if (raw.trim() === "") return { ok: false, message: "Scrivi le cifre che stanno sotto le barre." };
  const parsed = parseBarcode(raw);
  if (parsed.ok) return { ok: true, code: { gtin: parsed.gtin, kind: parsed.kind, format: null, via: "manual" } };
  switch (parsed.reason) {
    case "check_digit":
      return { ok: false, message: "L'ultima cifra non torna: ricontrolla il numero." };
    case "digits":
      return { ok: false, message: "Scrivi solo le cifre, senza lettere né altri segni." };
    case "length": {
      const n = raw.replace(/\D/g, "").length;
      return { ok: false, message: `Un codice a barre ha 8, 12, 13 o 14 cifre: qui ${n === 1 ? "ce n'è 1" : `ce ne sono ${n}`}.` };
    }
  }
}

/** «952 0000 00001 1»: the digits as they are printed, easier to compare with the pack. */
export function spacedCode(gtin: string): string {
  if (gtin.length === 13) return `${gtin.slice(0, 1)} ${gtin.slice(1, 7)} ${gtin.slice(7)}`;
  if (gtin.length === 8) return `${gtin.slice(0, 4)} ${gtin.slice(4)}`;
  return gtin;
}
