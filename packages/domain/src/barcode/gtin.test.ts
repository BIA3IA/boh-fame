import { describe, expect, it } from "vitest";
import { expandUpcE, gs1CheckDigit, parseBarcode, type BarcodeKind } from "./gtin.ts";

// Synthetic codes only (docs/algoritmi/codice-a-barre.md, §G): GS1 prefix 952,
// reserved for examples, or shop prefixes 2…, with check digits from the
// reference below. No real product's number appears here.

/**
 * Reference check digit, written differently from the one under test: the
 * body is right-aligned in the 13 digits before a GTIN-14's check digit, where
 * weights read 3, 1, 3, … from the left.
 */
function referenceCheck(body: string): string {
  if (body.length > 13) throw new Error("referenceCheck: at most 13 digits before the check digit");
  const padded = body.padStart(13, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(padded[i]) * (i % 2 === 0 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}

const withCheck = (body: string) => body + referenceCheck(body);

/** The same code with its check digit moved by one: always wrong. */
function wrongCheck(code: string): string {
  const last = Number(code.at(-1));
  return code.slice(0, -1) + String((last + 1) % 10);
}

const ok = (gtin: string, kind: BarcodeKind = "gtin") => ({ ok: true, gtin, kind });

describe("gs1CheckDigit", () => {
  it("matches hand-computed check digits", () => {
    // 9·1 + 5·3 + 2·1 + 1·3 = 29 → 1; 9·1 + 5·3 + 2·1 = 26 → 4.
    expect(gs1CheckDigit("952000000001")).toBe(1);
    expect(gs1CheckDigit("952000000000")).toBe(4);
    // UPC-A from the textbook UPC-E 0 123456 5: 0·3+1+2·3+3+4·3+5+0+0+0+0+6·3 = 45 → 5.
    expect(gs1CheckDigit("01234500006")).toBe(5);
    expect(gs1CheckDigit("0000000")).toBe(0);
  });

  it("agrees with the reference for every length and is not changed by left zeros", () => {
    const bodies = ["9520001", "95212345678", "952123456789", "1952123456789", "2012345678", "4"];
    for (const body of bodies) {
      expect(String(gs1CheckDigit(body))).toBe(referenceCheck(body));
      expect(gs1CheckDigit(`00${body}`)).toBe(gs1CheckDigit(body));
    }
  });

  it("refuses an empty or non-numeric body", () => {
    expect(() => gs1CheckDigit("")).toThrow();
    expect(() => gs1CheckDigit("95a")).toThrow();
  });
});

describe("parseBarcode: check digit", () => {
  const ean13 = withCheck("952000000001");

  it("accepts a synthetic EAN-13 as it is", () => {
    expect(ean13).toBe("9520000000011");
    expect(parseBarcode(ean13)).toEqual(ok("9520000000011"));
    expect(parseBarcode(withCheck("952123456789"))).toEqual(ok(withCheck("952123456789")));
  });

  it("refuses a wrong last digit, for every length", () => {
    const codes = [
      ean13,
      withCheck("9521234"), // EAN-8
      withCheck("95212345678"), // UPC-A
      withCheck("1952123456789"), // GTIN-14
    ];
    for (const code of codes) {
      expect(parseBarcode(code).ok).toBe(true);
      expect(parseBarcode(wrongCheck(code))).toEqual({ ok: false, reason: "check_digit" });
    }
  });

  it("catches a single mistyped digit and two swapped neighbours", () => {
    expect(parseBarcode("9520000000021")).toEqual({ ok: false, reason: "check_digit" });
    const code = withCheck("952123456789");
    const swapped = code.slice(0, 3) + code[4] + code[3] + code.slice(5);
    expect(parseBarcode(swapped)).toEqual({ ok: false, reason: "check_digit" });
  });
});

describe("parseBarcode: what it accepts as input", () => {
  const code = withCheck("952123456789");
  const spaced = `${code.slice(0, 1)} ${code.slice(1, 7)} ${code.slice(7)}`;

  it("drops spaces, hyphens and dashes", () => {
    expect(parseBarcode(spaced)).toEqual(ok(code));
    expect(parseBarcode(`${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}`)).toEqual(ok(code));
    expect(parseBarcode(`  ${code}\n`)).toEqual(ok(code));
    expect(parseBarcode(`\t${code.slice(0, 6)}\u00a0${code.slice(6)}`)).toEqual(ok(code)); // NBSP
    expect(parseBarcode(`${code.slice(0, 6)}\u2013${code.slice(6)}`)).toEqual(ok(code)); // en dash
    expect(parseBarcode(`${code}\u200b`)).toEqual(ok(code)); // zero-width space
    expect(parseBarcode(`${code.slice(0, 6)}\u00ad${code.slice(6)}`)).toEqual(ok(code)); // soft hyphen
    expect(parseBarcode(`${code.slice(0, 6)}\uff0d${code.slice(6)}`)).toEqual(ok(code)); // full-width hyphen
  });

  it("refuses anything but digits", () => {
    expect(parseBarcode(`${code.slice(0, 12)}X`)).toEqual({ ok: false, reason: "digits" });
    expect(parseBarcode(`${code.slice(0, 6)}.${code.slice(6)}`)).toEqual({ ok: false, reason: "digits" });
    expect(parseBarcode(`+${code}`)).toEqual({ ok: false, reason: "digits" });
    expect(parseBarcode("952O000000011")).toEqual({ ok: false, reason: "digits" }); // letter O
    expect(parseBarcode("９５２０００００００００１１")).toEqual({ ok: false, reason: "digits" }); // full width
    expect(parseBarcode("abc")).toEqual({ ok: false, reason: "digits" });
  });

  it("refuses lengths other than 8, 12, 13 and 14", () => {
    expect(parseBarcode("")).toEqual({ ok: false, reason: "length" });
    expect(parseBarcode("   ")).toEqual({ ok: false, reason: "length" });
    for (const length of [1, 6, 7, 9, 10, 11, 15, 18, 20]) {
      expect(parseBarcode("95212345678901234567".slice(0, length))).toEqual({ ok: false, reason: "length" });
    }
    // An ISBN-10 is not a barcode number.
    expect(parseBarcode("952-1-23456-7")).toEqual({ ok: false, reason: "length" });
  });

  it("counts length after dropping separators", () => {
    expect(parseBarcode(`${code} -`)).toEqual(ok(code));
    expect(parseBarcode(`${code}00`)).toEqual({ ok: false, reason: "length" });
  });
});

describe("parseBarcode: single form", () => {
  it("turns a UPC-A into the EAN-13 with a zero in front", () => {
    const upcA = withCheck("01234567890");
    expect(upcA).toHaveLength(12);
    expect(parseBarcode(upcA)).toEqual(ok(`0${upcA}`));
    expect(parseBarcode(`0${upcA}`)).toEqual(parseBarcode(upcA));
  });

  it("turns a GTIN-14 with indicator 0 into its 13 digits", () => {
    const ean13 = withCheck("952123456789");
    expect(parseBarcode(`0${ean13}`)).toEqual(ok(ean13));
    const upcA = withCheck("01234567890");
    expect(parseBarcode(`00${upcA}`)).toEqual(ok(`0${upcA}`));
  });

  it("keeps a GTIN-14 for a case of packs (indicator 1–9) as 14 digits", () => {
    for (const indicator of ["1", "5", "8", "9"]) {
      const gtin14 = withCheck(`${indicator}952123456789`);
      expect(parseBarcode(gtin14)).toEqual(ok(gtin14));
    }
  });

  it("keeps an EAN-8 at 8 digits", () => {
    const ean8 = withCheck("9521234");
    expect(parseBarcode(ean8)).toEqual(ok(ean8));
    expect(parseBarcode(ean8, "ean_8")).toEqual(ok(ean8));
  });

  it("reads an EAN-8 written long, in 12, 13 or 14 digits, as the EAN-8", () => {
    const ean8 = withCheck("9521234");
    expect(parseBarcode(`00000${ean8}`)).toEqual(ok(ean8));
    expect(parseBarcode(`0000${ean8}`)).toEqual(ok(ean8)); // as UPC-A
    expect(parseBarcode(`000000${ean8}`)).toEqual(ok(ean8)); // as GTIN-14
  });

  it("reads a code of all zeros as a shop's EAN-8, never as an ordinary product", () => {
    for (const zeros of ["00000000", "000000000000", "0000000000000", "00000000000000"]) {
      expect(parseBarcode(zeros)).toEqual(ok("00000000", "store_internal"));
    }
  });

  it("does not confuse an EAN-13 with a few zeros in front with an EAN-8", () => {
    const fourZeros = withCheck("000095212345");
    expect(parseBarcode(fourZeros)).toEqual(ok(fourZeros));
    const upcA = withCheck("00095212345"); // three zeros, four with the zero in front
    expect(parseBarcode(upcA)).toEqual(ok(`0${upcA}`));
  });

  it("gives one form for the same product however it is written", () => {
    const upcA = withCheck("01234567890");
    const forms = [upcA, `0${upcA}`, `00${upcA}`, `${upcA.slice(0, 6)} ${upcA.slice(6)}`];
    const parsed = forms.map((form) => parseBarcode(form));
    for (const result of parsed) expect(result).toEqual(parsed[0]);
  });
});

describe("parseBarcode: UPC-E", () => {
  // Textbook pair: UPC-E 0 123456 5 is UPC-A 0 12345 00006 5.
  it("expands the textbook example", () => {
    expect(expandUpcE("01234565")).toBe("012345000065");
    expect(parseBarcode("01234565", "upc_e")).toEqual(ok("0012345000065"));
    expect(parseBarcode("0012345000065")).toEqual(parseBarcode("01234565", "upc_e"));
  });

  it("expands every last-digit rule", () => {
    // [number system + six digits, expected UPC-A body without check digit]
    const cases: [string, string][] = [
      ["0124560", "01200000456"], // 0: d1 d2 0 0000 d3 d4 d5
      ["0451231", "04510000123"], // 1
      ["1987652", "19820000765"], // 2
      ["0123453", "01230000045"], // 3: d1 d2 d3 00000 d4 d5
      ["0123454", "01234000005"], // 4: d1 d2 d3 d4 00000 d5
      ["1123455", "11234500005"], // 5–9: d1…d5 0000 d6
      ["0987659", "09876500009"],
    ];
    for (const [short, body] of cases) {
      const upcA = withCheck(body);
      const upcE = short + upcA.at(-1);
      expect(expandUpcE(upcE)).toBe(upcA);
      expect(parseBarcode(upcE, "upc_e")).toEqual(parseBarcode(upcA));
    }
  });

  it("checks the UPC-E against the check digit of its UPC-A", () => {
    expect(expandUpcE("01234564")).toBeNull();
    expect(parseBarcode("01234564", "upc_e")).toEqual({ ok: false, reason: "check_digit" });
  });

  it("refuses a UPC-E outside number systems 0 and 1", () => {
    expect(expandUpcE("21234565")).toBeNull();
    expect(parseBarcode("21234565", "upc_e")).toEqual({ ok: false, reason: "digits" });
    expect(parseBarcode("91234565", "upc_e")).toEqual({ ok: false, reason: "digits" });
  });

  it("reads 8 digits as an EAN-8 unless the reader says upc_e", () => {
    // The same eight digits are two different codes.
    expect(parseBarcode("01234565")).toEqual(ok("01234565", "store_internal"));
    expect(parseBarcode("01234565", "upc_e")).toEqual(ok("0012345000065"));
    const ean8 = withCheck("0123456");
    expect(parseBarcode(ean8)).toEqual(ok(ean8, "store_internal"));
  });

  it("ignores the reader's format for lengths it does not decide", () => {
    const ean13 = withCheck("952123456789");
    expect(parseBarcode(ean13, "upc_e")).toEqual(ok(ean13));
    expect(parseBarcode(ean13, "ean_8")).toEqual(ok(ean13));
  });
});

describe("parseBarcode: kind from the prefix", () => {
  it("marks shop codes starting with 2 (weighed goods, in-store labels)", () => {
    for (const prefix of ["20", "21", "25", "29"]) {
      const code = withCheck(`${prefix}1234500150`);
      expect(parseBarcode(code)).toEqual(ok(code, "store_internal"));
    }
  });

  it("marks UPC number systems 2 and 4 (02…, 04… as EAN-13)", () => {
    const random = withCheck("21234500150"); // UPC-A 2…: random weight
    expect(parseBarcode(random)).toEqual(ok(`0${random}`, "store_internal"));
    const inStore = withCheck("41234567890"); // UPC-A 4…: in-store
    expect(parseBarcode(inStore)).toEqual(ok(`0${inStore}`, "store_internal"));
    const written13 = withCheck("041234567890");
    expect(parseBarcode(written13)).toEqual(ok(written13, "store_internal"));
  });

  it("keeps other UPC number systems ordinary", () => {
    for (const ns of ["0", "1", "3", "6", "7", "8"]) {
      const upcA = withCheck(`${ns}1234567890`);
      expect(parseBarcode(upcA)).toEqual(ok(`0${upcA}`));
    }
  });

  it("marks EAN-8 starting with 0 or 2 as shop codes", () => {
    expect(parseBarcode(withCheck("0123456"))).toEqual(ok(withCheck("0123456"), "store_internal"));
    expect(parseBarcode(withCheck("2123456"))).toEqual(ok(withCheck("2123456"), "store_internal"));
    expect(parseBarcode(withCheck("9521234"))).toEqual(ok(withCheck("9521234")));
    expect(parseBarcode(withCheck("8012345"))).toEqual(ok(withCheck("8012345")));
  });

  it("marks books, magazines and coupons as not food", () => {
    for (const prefix of ["977", "978", "979", "980", "981", "984", "989", "990", "999"]) {
      const code = withCheck(`${prefix}123456789`);
      expect(parseBarcode(code)).toEqual(ok(code, "not_food"));
    }
    // An ISBN as it is printed under the barcode, with hyphens.
    const isbn = withCheck("978952123456");
    const printed = `${isbn.slice(0, 3)}-${isbn.slice(3, 6)}-${isbn.slice(6, 12)}-${isbn.slice(12)}`;
    expect(parseBarcode(printed)).toEqual(ok(isbn, "not_food"));
  });

  it("keeps neighbouring prefixes ordinary", () => {
    for (const prefix of ["970", "976", "952", "800", "300", "190"]) {
      const code = withCheck(`${prefix}123456789`);
      expect(parseBarcode(code)).toEqual(ok(code));
    }
  });

  it("reads the prefix of a GTIN-14 after its indicator", () => {
    const books = withCheck("1978952123456");
    expect(parseBarcode(books)).toEqual(ok(books, "not_food"));
    const shop = withCheck("1201234500150");
    expect(parseBarcode(shop)).toEqual(ok(shop, "store_internal"));
    const ordinary = withCheck("2952123456789"); // indicator 2, not prefix 2
    expect(parseBarcode(ordinary)).toEqual(ok(ordinary));
    const nine = withCheck("9952123456789"); // indicator 9, not prefix 99
    expect(parseBarcode(nine)).toEqual(ok(nine));
  });

  it("reads a GTIN-14 that holds an EAN-8 with the EAN-8 rules", () => {
    const shop = withCheck("1000000123456"); // a case of the shop's EAN-8 0123456…
    expect(parseBarcode(shop)).toEqual(ok(shop, "store_internal"));
    const shop2 = withCheck("1000002123456");
    expect(parseBarcode(shop2)).toEqual(ok(shop2, "store_internal"));
    const ordinary = withCheck("1000009521234");
    expect(parseBarcode(ordinary)).toEqual(ok(ordinary));
  });

  it("reads the prefix of a GTIN-14 with indicator 0 on its 13 digits", () => {
    const code = withCheck("978952123456");
    expect(parseBarcode(`0${code}`)).toEqual(ok(code, "not_food"));
    const shop = withCheck("201234500150");
    expect(parseBarcode(`0${shop}`)).toEqual(ok(shop, "store_internal"));
  });
});
