import type { CostMetric, Quote } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { headline, namesText, sideNotes } from "./costView.ts";

const metric = (m: Partial<CostMetric>, missing: string[] = []): CostMetric =>
  ({ totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 0, totalGroups: 4, coveredGroups: 4 - missing.length, freshness: "fresh", unresolved: missing.map((requirementId) => ({ requirementId, metric: "missing_purchase", reason: requirementId === "sesamo" ? "quantity_unknown" : "no_product" })), ...m }) as unknown as CostMetric;
const requirements = ["Farina", "Semi di sesamo", "Burro", "Pepe"].map((name) => ({ requirementId: name === "Semi di sesamo" ? "sesamo" : name, name }));
const quote = (main: CostMetric, over: { full?: CostMetric; used?: CostMetric; pantry?: boolean } = {}) =>
  ({ requirements, pantry: over.pantry ? { id: "p", name: "Casa" } : null, costs: { missingPurchase: main, fullPurchase: over.full ?? main, consumption: over.used ?? main } }) as unknown as Quote;
const plain = (s: string | null) => s?.replace(/\u00a0/g, " ") ?? null;

describe("namesText", () => {
  it("lists up to three names in lower case, then counts them", () => {
    expect(namesText(["Sale"])).toBe("sale");
    expect(namesText(["Sale", "Pepe"])).toBe("sale e pepe");
    expect(namesText(["Sale", "Pepe", "Olio"])).toBe("sale, pepe e olio");
    expect(namesText(["Sale", "Pepe", "Olio", "Aglio"])).toBe("4 ingredienti");
  });
});

describe("headline", () => {
  it("one amount, a person's share, and what it leaves out", () => {
    const h = headline(quote(metric({ knownSubtotalCents: 568 }, ["sesamo"])), 4);
    expect(plain(h.main)).toBe("Circa 5,68 €");
    expect(plain(h.perPerson)).toBe("circa 1,42 € a persona");
    expect(h.without).toBe("senza semi di sesamo");
  });

  it("a complete total leaves nothing out; one person has no share", () => {
    const h = headline(quote(metric({ totalCents: 568, knownSubtotalCents: 568 })), 1);
    expect(h.without).toBeNull();
    expect(h.perPerson).toBeNull();
  });

  it("no price at all is never a zero", () => {
    expect(headline(quote(metric({}, ["Farina", "Burro"])), 2)).toMatchObject({ main: "Mancano 2 prezzi su 4", isAmount: false });
    expect(headline(quote(metric({}, ["sesamo"])), 2)).toMatchObject({ main: "1 ingrediente da confermare", isAmount: false });
    expect(headline(quote(metric({ totalCents: 0 })), 2)).toMatchObject({ main: "Hai già tutto", isAmount: false });
  });
});

describe("sideNotes", () => {
  it("what ends up in the dish, only when it differs", () => {
    expect(sideNotes(quote(metric({ totalCents: 568 }), { used: metric({ totalCents: 351 }) })).map(plain)).toEqual(["Quello che finisce nel piatto vale circa 3,51 €."]);
    expect(sideNotes(quote(metric({ totalCents: 568 }), { used: metric({ totalCents: 568 }) }))).toEqual([]);
  });

  it("the total without the pantry only when a pantry is counted", () => {
    const main = metric({ totalCents: 300 });
    const full = metric({ totalCents: 568 });
    expect(sideNotes(quote(main, { full, used: main }))).toEqual([]);
    expect(sideNotes(quote(main, { full, used: main, pantry: true })).map(plain)).toEqual(["Senza la dispensa spenderesti circa 5,68 €."]);
  });

  it("names what a note leaves out only when the amount above doesn't already say it", () => {
    const main = metric({ knownSubtotalCents: 568 }, ["sesamo"]);
    expect(sideNotes(quote(main, { used: metric({ knownSubtotalCents: 351 }, ["sesamo"]) })).map(plain)).toEqual(["Quello che finisce nel piatto vale circa 3,51 €."]);
    expect(sideNotes(quote(main, { used: metric({ knownSubtotalCents: 351 }, ["Pepe"]) })).map(plain)).toEqual(["Quello che finisce nel piatto vale circa 3,51 €, senza pepe."]);
  });
});
