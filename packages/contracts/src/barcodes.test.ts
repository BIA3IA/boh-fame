import { describe, expect, it } from "vitest";
import { BarcodeFoodPut, BarcodeLookupRequest, openFoodFactsAttribution } from "./index.ts";

const id = "00000000-0000-4000-8000-000000000001";
const code = "9520000000011";

describe("barcodes", () => {
  it("wants a food or «Non è un alimento», never both nor neither", () => {
    expect(BarcodeFoodPut.safeParse({ code, ingredientId: id }).success).toBe(true);
    expect(BarcodeFoodPut.safeParse({ code, isFood: false }).success).toBe(true);
    expect(BarcodeFoodPut.safeParse({ code, isFood: true }).success).toBe(false);
    expect(BarcodeFoodPut.safeParse({ code }).success).toBe(false);
    expect(BarcodeFoodPut.safeParse({ code, ingredientId: id, isFood: false }).success).toBe(false);
  });
  it("tells a quantity left out from one emptied, and refuses zero", () => {
    expect(BarcodeFoodPut.parse({ code, ingredientId: id })).not.toHaveProperty("quantity");
    expect(BarcodeFoodPut.parse({ code, ingredientId: id, quantity: null }).quantity).toBeNull();
    expect(BarcodeFoodPut.safeParse({ code, ingredientId: id, quantity: { value: "0", unit: "g" } }).success).toBe(false);
  });
  it("reads a code as written, not endless text", () => {
    expect(BarcodeLookupRequest.parse({ code: " 9 520000 000011 " }).code).toBe("9 520000 000011");
    expect(BarcodeLookupRequest.safeParse({ code: "9".repeat(21) }).success).toBe(false);
    expect(BarcodeLookupRequest.safeParse({ code, format: "qr_code" }).success).toBe(false);
  });
  it("credits Open Food Facts with the product's own page", () => {
    expect(openFoodFactsAttribution(code)).toMatchObject({ licence: "ODbL", url: `https://world.openfoodfacts.org/product/${code}` });
  });
});
