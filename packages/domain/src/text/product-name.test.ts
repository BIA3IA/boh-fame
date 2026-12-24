import { describe, expect, it } from "vitest";
import { cleanProductText, decodeEntities } from "./product-name.ts";

describe("decodeEntities", () => {
  it("named and numeric references, once", () => {
    expect(decodeEntities("Pelosi S. &amp; C. s.r.l.")).toBe("Pelosi S. & C. s.r.l.");
    expect(decodeEntities("Caff&egrave; d&#39;orzo &#x2013; 500 g")).toBe("Caffè d'orzo – 500 g");
    expect(decodeEntities("&amp;lt;")).toBe("&lt;");
    expect(decodeEntities("Sale & pepe &nonesiste;")).toBe("Sale & pepe &nonesiste;");
  });
});

describe("cleanProductText", () => {
  it("decodes the name and the brand, and writes the brand once", () => {
    expect(cleanProductText({ name: "Pelosi S. &amp; C. s.r.l. Alloro foglie Pelosi S. &amp; C. s.r.l. 10 g", brand: "Pelosi S. &amp; C. s.r.l." })).toEqual({
      name: "Pelosi S. & C. s.r.l. Alloro foglie 10 g",
      brand: "Pelosi S. & C. s.r.l.",
    });
    expect(cleanProductText({ name: "Alloro PELOSI Pelosi", brand: "Pelosi" }).name).toBe("Alloro PELOSI");
  });
  it("a brand inside another word stays", () => {
    expect(cleanProductText({ name: "Coop Cooperativa agricola Coop farina 1 kg", brand: "Coop" }).name).toBe("Coop Cooperativa agricola farina 1 kg");
  });
  it("decodes a list that encoded twice, and stays as it is after", () => {
    const once = cleanProductText({ name: "Sale &amp;amp; pepe &amp;#232;", brand: null });
    expect(once.name).toBe("Sale & pepe è");
    expect(cleanProductText(once)).toEqual(once);
  });
  it("is idempotent and leaves a clean name and an absent brand alone", () => {
    const once = cleanProductText({ name: "Mutti &amp; figli  Polpa Mutti &amp; figli", brand: "Mutti &amp; figli" });
    expect(cleanProductText(once)).toEqual(once);
    expect(cleanProductText({ name: "Farina 00 1 kg", brand: null })).toEqual({ name: "Farina 00 1 kg", brand: null });
    expect(cleanProductText({ name: "Farina 00 1 kg", brand: undefined })).toEqual({ name: "Farina 00 1 kg", brand: undefined });
  });
});
