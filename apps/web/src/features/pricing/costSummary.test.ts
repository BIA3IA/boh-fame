import type { CostMetric, Quote } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { costSummary } from "./costSummary.ts";

const quote = (m: Partial<CostMetric>, budget: "over" | "within" | null = null) =>
  ({
    costs: { missingPurchase: { totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 0, totalGroups: 7, coveredGroups: 0, ...m } },
    budget: budget ? { status: budget } : null,
  }) as unknown as Pick<Quote, "costs" | "budget">;
const text = (q: Pick<Quote, "costs" | "budget">) => {
  const { main, more } = costSummary(q);
  return [main, more].filter(Boolean).join(" · ").replace(/\u00a0/g, " ");
};

describe("costSummary", () => {
  it("calls every amount an estimate", () => {
    expect(text(quote({ totalCents: 640, knownSubtotalCents: 640, coveredGroups: 7 }))).toBe("Circa 6,40 €");
    expect(text(quote({ estimatedTotalCents: 710, knownSubtotalCents: 640, coveredGroups: 7 }))).toBe("Circa 7,10 €");
  });

  it("says how many prices are missing, never a zero", () => {
    expect(text(quote({ knownSubtotalCents: 310, coveredGroups: 5 }))).toBe("Almeno 3,10 € · mancano 2 prezzi su 7");
    expect(text(quote({ knownSubtotalCents: 310, coveredGroups: 6 }))).toBe("Almeno 3,10 € · manca 1 prezzo su 7");
    expect(text(quote({}))).toBe("Mancano 7 prezzi su 7");
    expect(text(quote({ totalGroups: 1 }))).toBe("Manca 1 prezzo su 1");
  });

  it("nothing to buy is not a price of zero", () => {
    expect(text(quote({ totalCents: 0, totalGroups: 0 }))).toBe("Hai già tutto");
  });

  it("says when it goes over the budget", () => {
    expect(text(quote({ totalCents: 640, coveredGroups: 7 }, "over"))).toBe("Circa 6,40 € · oltre il budget");
    expect(text(quote({ totalCents: 640, coveredGroups: 7 }, "within"))).toBe("Circa 6,40 €");
    expect(text(quote({ knownSubtotalCents: 1310, coveredGroups: 6 }, "over"))).toBe("Almeno 13,10 € · manca 1 prezzo su 7 · oltre il budget");
  });
});
