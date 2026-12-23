import type { CandidateEstimate } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { priceLabel } from "./price.ts";

const label = (over: Partial<CandidateEstimate>) =>
  priceLabel({ totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 0, coverage: "partial", budgetStatus: null, dataMode: "demo", ...over })?.replace("\u00a0", " ");

describe("the price of a room's candidate", () => {
  it("says what is missing, and «almeno» only for certain prices", () => {
    expect(label({ totalCents: 250, estimatedTotalCents: 250 })).toBe("2,50 € di spesa");
    expect(label({ estimatedTotalCents: 250 })).toBe("circa 2,50 € di spesa");
    expect(label({ knownSubtotalCents: 250, estimatedSubtotalCents: 250, gaps: { prices: 0, toConfirm: 2 } })).toBe("almeno 2,50 € (2 ingredienti da confermare)");
    expect(label({ knownSubtotalCents: 100, estimatedSubtotalCents: 250, gaps: { prices: 1, toConfirm: 0 } })).toBe("circa 2,50 € + ? (manca 1 prezzo)");
    expect(label({ estimatedSubtotalCents: 0, gaps: { prices: 2, toConfirm: 1 } })).toBe("mancano 2 prezzi · 1 ingrediente da confermare");
    expect(priceLabel(null)).toBeNull();
  });

  it("in a round started before, says only that it is not complete", () => {
    expect(label({ knownSubtotalCents: 250 })).toBe("almeno 2,50 € (il conto non è completo)");
    expect(label({})).toBe("prezzi non noti");
  });
});
