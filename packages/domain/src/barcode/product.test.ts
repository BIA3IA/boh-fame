import { describe, expect, it } from "vitest";
import { gs1CheckDigit, parseBarcode } from "./gtin.ts";
import { gtinForms, offAllergens, offQuantity, packageDiffers, undeclaredByFood } from "./product.ts";

const withCheck = (body: string) => `${body}${gs1CheckDigit(body)}`;

describe("gtinForms", () => {
  it("gives every way of writing the same code", () => {
    const ean13 = withCheck("952123456789");
    expect(gtinForms(ean13)).toEqual([ean13, `0${ean13}`]);
    const ean8 = withCheck("9521234");
    expect(gtinForms(ean8).sort()).toEqual([ean8, `0000${ean8}`, `00000${ean8}`, `000000${ean8}`].sort());
    const upc = withCheck("01234567890");
    expect(gtinForms(`0${upc}`).sort()).toEqual([upc, `0${upc}`, `00${upc}`].sort());
    const box = withCheck("1952123456789");
    expect(gtinForms(box)).toEqual([box]);
  });

  it("every form comes back to the same single one", () => {
    for (const code of [withCheck("952123456789"), withCheck("9521234"), `0${withCheck("12345678901")}`, withCheck("1952123456789")]) {
      for (const form of gtinForms(code)) expect(parseBarcode(form)).toMatchObject({ ok: true, gtin: code });
    }
  });
});

describe("offAllergens", () => {
  it("reads the fourteen, traces apart", () => {
    const all = ["gluten", "milk", "eggs", "nuts", "peanuts", "soybeans", "fish", "crustaceans", "molluscs", "celery", "mustard", "sesame-seeds", "sulphur-dioxide-and-sulphites", "lupin"];
    expect(offAllergens(all.map((t) => `en:${t}`), [])).toMatchObject({ contains: { length: 14 }, mayContain: [], incomplete: false });
    expect(offAllergens(["en:milk"], ["en:nuts", "en:milk"])).toEqual({ contains: ["latte"], mayContain: ["frutta_a_guscio"], incomplete: false });
    expect(offAllergens(["en:hazelnut", "en:peanut"], [])).toEqual({ contains: ["frutta_a_guscio", "arachidi"], mayContain: [], incomplete: false });
  });

  it("reads Italian words, and nothing in «none» or an empty tag", () => {
    expect(offAllergens(["it:nocciole"], [])).toEqual({ contains: ["frutta_a_guscio"], mayContain: [], incomplete: false });
    expect(offAllergens(["en:none", "", "en:"], ["en:none"])).toEqual({ contains: [], mayContain: [], incomplete: false });
  });

  it.each(["fr:noisettes", "de:milch", "en:constructor", "constructor", "it:xyz"])("says it could not read %s, and keeps the rest", (tag) => {
    expect(offAllergens(["en:milk", tag], [])).toEqual({ contains: ["latte"], mayContain: [], incomplete: true });
    expect(offAllergens(["en:milk"], [tag])).toEqual({ contains: ["latte"], mayContain: [], incomplete: true });
  });

  it("does not trust an Italian word found in another language", () => {
    expect(offAllergens(["fr:latte-et-noisettes"], [])).toEqual({ contains: ["latte"], mayContain: [], incomplete: true });
  });
});

describe("undeclaredByFood", () => {
  const declared = { contains: ["latte", "frutta_a_guscio"], mayContain: ["soia"], incomplete: false } satisfies Parameters<typeof undeclaredByFood>[0];
  it("is what the label adds, traces left out", () => {
    expect(undeclaredByFood(declared, ["latte"])).toEqual(["frutta_a_guscio"]);
    expect(undeclaredByFood(declared, ["latte", "frutta_a_guscio", "uova"])).toEqual([]);
  });
  it("says nothing when either side is unknown", () => {
    expect(undeclaredByFood(null, [])).toEqual([]);
    expect(undeclaredByFood(declared, null)).toEqual([]);
    expect(undeclaredByFood(declared, [])).toEqual(["latte", "frutta_a_guscio"]);
  });
});

describe("offQuantity", () => {
  it("reads a positive number in a unit we know", () => {
    expect(offQuantity(700, "g")).toEqual({ value: "700", unit: "g" });
    expect(offQuantity("1.5", "L")).toEqual({ value: "1.5", unit: "l" });
    expect(offQuantity(75, "cl")).toEqual({ value: "75", unit: "cl" });
  });
  it.each([[0, "g"], [-5, "g"], ["", "g"], ["700 g", "g"], [null, "g"], [700, null], [700, "oz"], [700, "constructor"], [Number.NaN, "g"], [1e21, "g"], ["0.0000001", "g"]])("leaves %s %s unknown", (amount, unit) => {
    expect(offQuantity(amount, unit)).toBeNull();
  });
});

describe("packageDiffers", () => {
  it("only when both are known and comparable", () => {
    expect(packageDiffers({ value: "700", unit: "g" }, { value: "0.7", unit: "kg" })).toBe(false);
    expect(packageDiffers({ value: "700", unit: "g" }, { value: "500", unit: "g" })).toBe(true);
    expect(packageDiffers(null, { value: "500", unit: "g" })).toBe(false);
    expect(packageDiffers({ value: "1", unit: "l" }, { value: "500", unit: "g" })).toBe(false);
  });
});
