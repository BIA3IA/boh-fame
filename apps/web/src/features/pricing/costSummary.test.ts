import type { CostMetric, Quote, UnresolvedReason } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { costSummary } from "./costSummary.ts";

/** Seven ingredients, as the engine counts them: those covered by the pantry are «covered» at no cost. */
const quote = (reasons: UnresolvedReason[], m: Partial<CostMetric>, budget: "over" | "within" | null = null) =>
  ({
    costs: {
      missingPurchase: {
        totalCents: null,
        estimatedTotalCents: null,
        knownSubtotalCents: 0,
        totalGroups: 7,
        coveredGroups: 7 - reasons.length,
        freshness: "fresh",
        unresolved: reasons.map((reason, i) => ({ requirementId: `r${i}`, metric: "missing_purchase", reason })),
        ...m,
      },
    },
    budget: budget ? { status: budget } : null,
  }) as unknown as Pick<Quote, "costs" | "budget">;
const text = (q: Pick<Quote, "costs" | "budget">) => {
  const { main, more } = costSummary(q);
  return [main, more].filter(Boolean).join(" · ").replace(/\u00a0/g, " ");
};
const times = (n: number, reason: UnresolvedReason) => Array.from({ length: n }, () => reason);

describe("costSummary", () => {
  it("calls every amount an estimate", () => {
    expect(text(quote([], { totalCents: 640, knownSubtotalCents: 640 }))).toBe("Circa 6,40 €");
    expect(text(quote([], { estimatedTotalCents: 710, knownSubtotalCents: 640 }))).toBe("Circa 7,10 €");
  });

  it("says how many prices are missing, never a zero", () => {
    expect(text(quote(["no_product", "missing_price"], { knownSubtotalCents: 310 }))).toBe("Almeno 3,10 € · mancano 2 prezzi su 7");
    expect(text(quote(["unavailable"], { knownSubtotalCents: 310 }))).toBe("Almeno 3,10 € · manca 1 prezzo su 7");
    expect(text(quote(times(7, "no_product"), { freshness: "not_applicable" }))).toBe("Mancano 7 prezzi su 7");
    // Three in the pantry, four without a price: nothing is known about what there is to pay.
    expect(text(quote(times(4, "no_product"), { freshness: "not_applicable" }))).toBe("Mancano 4 prezzi su 7");
  });

  it("an indicative price is part of the amount, and never «almeno»", () => {
    expect(text(quote(["no_product"], { knownSubtotalCents: 310, estimatedSubtotalCents: 450 }))).toBe("Circa 4,50 € + ? · manca 1 prezzo su 7");
    expect(text(quote(["no_product"], { knownSubtotalCents: 0, estimatedSubtotalCents: 140 }))).toBe("Circa 1,40 € + ? · manca 1 prezzo su 7");
    expect(text(quote(["no_product"], { knownSubtotalCents: 310, estimatedSubtotalCents: 310 }))).toBe("Almeno 3,10 € · manca 1 prezzo su 7");
  });

  it("a line to confirm is not a missing price", () => {
    expect(text(quote(["quantity_unknown"], { knownSubtotalCents: 310 }))).toBe("Almeno 3,10 € · 1 ingrediente da confermare");
    expect(text(quote(["ingredient_unresolved", "pantry_quantity_unknown", "no_product"], { knownSubtotalCents: 310 }))).toBe(
      "Almeno 3,10 € · manca 1 prezzo su 7 · 2 ingredienti da confermare",
    );
    expect(text(quote(["unit_not_convertible"], { freshness: "not_applicable" }))).toBe("1 ingrediente da confermare");
  });

  it("nothing to buy is not a price of zero", () => {
    expect(text(quote([], { totalCents: 0, estimatedTotalCents: 0, freshness: "not_applicable" }))).toBe("Hai già tutto");
    expect(text(quote([], { totalCents: 0, totalGroups: 0, coveredGroups: 0, freshness: "not_applicable" }))).toBe("Hai già tutto");
  });

  it("says when the prices are not recent", () => {
    expect(text(quote([], { totalCents: 640, freshness: "stale" }))).toBe("Circa 6,40 € · prezzi non recenti");
    expect(text(quote(["no_product"], { knownSubtotalCents: 310, freshness: "mixed" }))).toBe("Almeno 3,10 € · manca 1 prezzo su 7 · prezzi non recenti");
  });

  it("says when it goes over the budget", () => {
    expect(text(quote([], { totalCents: 640 }, "over"))).toBe("Circa 6,40 € · oltre il budget");
    expect(text(quote([], { totalCents: 640 }, "within"))).toBe("Circa 6,40 €");
    expect(text(quote(["no_product"], { knownSubtotalCents: 1310 }, "over"))).toBe("Almeno 13,10 € · manca 1 prezzo su 7 · oltre il budget");
  });
});
