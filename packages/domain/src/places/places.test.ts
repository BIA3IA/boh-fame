import { describe, expect, it } from "vitest";
import { recognizeChain, normaliseShopText } from "./chains.ts";
import { areaCell, distanceMeters } from "./geo.ts";

describe("distanceMeters", () => {
  it("is zero for the same point and symmetric", () => {
    const a = { lat: 45.4642, lon: 9.19 };
    const b = { lat: 45.4706, lon: 9.1842 };
    expect(distanceMeters(a, a)).toBe(0);
    expect(distanceMeters(a, b)).toBe(distanceMeters(b, a));
  });

  it("measures a known short distance within a metre", () => {
    // 0.01° of latitude is about 1112 m everywhere.
    expect(distanceMeters({ lat: 45, lon: 9 }, { lat: 45.01, lon: 9 })).toBeGreaterThanOrEqual(1111);
    expect(distanceMeters({ lat: 45, lon: 9 }, { lat: 45.01, lon: 9 })).toBeLessThanOrEqual(1113);
  });
});

describe("areaCell", () => {
  it("groups close positions in one cell and keeps the key stable", () => {
    const a = areaCell({ lat: 45.4712, lon: 9.1874 });
    const b = areaCell({ lat: 45.4699, lon: 9.1851 });
    expect(a.key).toBe("45.47,9.19");
    expect(b.key).toBe(a.key);
    expect(a.center).toEqual({ lat: 45.47, lon: 9.19 });
  });

  it("never puts a position farther from the centre than the half diagonal", () => {
    for (const p of [
      { lat: 45.4749, lon: 9.1849 },
      { lat: 44.5951, lon: 8.2649 },
      { lat: -33.8651, lon: 151.2049 },
    ]) {
      const c = areaCell(p);
      expect(distanceMeters(p, c.center)).toBeLessThanOrEqual(800);
    }
  });

  it("writes negative zero and the antimeridian without surprises", () => {
    expect(areaCell({ lat: -0.001, lon: -0.001 }).key).toBe("0.00,0.00");
    expect(areaCell({ lat: 10, lon: 179.999 }).key).toBe("10.00,180.00");
    expect(areaCell({ lat: 10, lon: -179.999 }).key).toBe("10.00,180.00");
  });
});

describe("recognizeChain", () => {
  it("reads the brand first, then the name", () => {
    expect(recognizeChain({ brand: "Conad City", name: "Market da Gino" })).toBe("Conad");
    expect(recognizeChain({ brand: null, name: "Carrefour Express - Via Roma" })).toBe("Carrefour");
    expect(recognizeChain({ brand: "Pam Local", name: "Pam Local" })).toBe("Pam");
    expect(recognizeChain({ name: "Ipercoop Sesto" })).toBe("Coop");
    expect(recognizeChain({ name: "Iper La grande i" })).toBe("Iper");
    expect(recognizeChain({ name: "Eurospar" })).toBe("Despar");
    expect(recognizeChain({ name: "MD Discount" })).toBe("MD");
    expect(recognizeChain({ name: "PENNY Market" })).toBe("Penny");
  });

  it("matches whole words only", () => {
    expect(recognizeChain({ name: "Alimentari Zunino" })).toBeNull();
    expect(recognizeChain({ name: "Bottega Spareggi" })).toBeNull();
    expect(recognizeChain({ name: "Supermercato Pamela" })).toBeNull();
    expect(recognizeChain({ name: "Coopera Tiva" })).toBeNull();
  });

  it("knows iN's and Italmark, and «in S.» of an address is not iN's", () => {
    for (const name of ["iN's", "INS", "IN'S Mercato", "In's Mercato S.p.A."]) expect(recognizeChain({ name })).toBe("iN's");
    expect(recognizeChain({ brand: "Italmark", name: "Italmark" })).toBe("Italmark");
    expect(recognizeChain({ name: "Alimentari in S. Rocco" })).toBeNull();
  });

  it("uses the Wikidata item when it is one we checked", () => {
    expect(recognizeChain({ brandWikidata: "Q1059636", name: "La Esse" })).toBe("Esselunga");
    expect(recognizeChain({ brandWikidata: "Q999999999", name: "Lidl" })).toBe("Lidl");
  });

  it("normalises accents and punctuation", () => {
    expect(normaliseShopText("Crai – Più Così")).toBe("crai piu cosi");
  });
});
