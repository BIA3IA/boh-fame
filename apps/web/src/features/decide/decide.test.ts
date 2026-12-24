import { describe, expect, it } from "vitest";
import { DEFAULT_CONTEXT } from "../../lib/context.ts";
import { buildRequest, readPresets } from "./DecidePage.tsx";
import { estimateLabel } from "./estimate.ts";
import { type DecideState, HISTORY_SIZE, nextPage } from "./session.ts";

const places = { pantryId: "11111111-1111-4111-8111-111111111111", salesContextId: null };

describe("decide presets (spec §13.1)", () => {
  it("reads only known presets, combinable", () => {
    expect([...readPresets(new URLSearchParams("preset=zero-sbatti,veloce,boh"))]).toEqual(["zero-sbatti", "veloce"]);
  });

  it("combines presets into one filter object without relaxing the context", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, maxMinutes: 20, maxExtras: 1 }, readPresets(new URLSearchParams("preset=zero-sbatti,svuota-frigo")), places, {
      exclude: [],
      seed: null,
    });
    expect(req.filters).toMatchObject({ difficulty: ["very_easy", "easy"], maxTotalMinutes: 20, maxExtraIngredients: 1 });
    expect(req.mode).toBe("pantry");
    expect(req.limit).toBe(3);
  });

  it("svuota frigo defaults to two extras; zero sbatti caps time at 30", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, maxMinutes: 60 }, readPresets(new URLSearchParams("preset=zero-sbatti,svuota-frigo")), places, {
      exclude: ["a"],
      seed: "s",
    });
    expect(req.filters).toMatchObject({ maxTotalMinutes: 30, maxExtraIngredients: 2 });
    expect(req.shuffle).toEqual({ seed: "s" });
    expect(req.exclude).toEqual(["a"]);
  });

  it("a budget orders by cost and is sent with the search", () => {
    const req = buildRequest({ ...DEFAULT_CONTEXT, budget: { cents: 1200, mode: "per_person" } }, new Set(), places, { exclude: [], seed: null });
    expect(req.mode).toBe("budget");
    expect(req.budget).toMatchObject({ amountCents: 1200, mode: "per_person" });
  });
});

describe("endless proposals: the state for the next page", () => {
  const start: DecideState = { history: [], onScreen: [], surprise: false, draw: 0, filters: "f" };

  it("adds the page on screen to the round's history and remembers it as on screen", () => {
    const one = nextPage(start, ["a", "b", "c"], false);
    expect([one.history, one.onScreen]).toEqual([["a", "b", "c"], ["a", "b", "c"]]);
    const two = nextPage(one, ["d", "e", "f"], false, { surprise: true, draw: 1 });
    expect([two.history, two.onScreen, two.surprise, two.draw]).toEqual([["a", "b", "c", "d", "e", "f"], ["d", "e", "f"], true, 1]);
  });

  it("after a page that started a new round, forgets the old round but that page", () => {
    const old = { ...start, history: ["a", "b", "c", "d", "e", "f"], onScreen: ["d", "e", "f"] };
    const next = nextPage(old, ["g", "a", "b"], true);
    expect([next.history, next.onScreen]).toEqual([["g", "a", "b"], ["g", "a", "b"]]);
  });

  it("keeps at most the ids the API takes, newest last", () => {
    const long = { ...start, history: Array.from({ length: HISTORY_SIZE }, (_, i) => `r${i}`) };
    const next = nextPage(long, ["x", "y", "z"], false);
    expect(next.history).toHaveLength(HISTORY_SIZE);
    expect(next.history.slice(-3)).toEqual(["x", "y", "z"]);
    expect(HISTORY_SIZE).toBeLessThanOrEqual(60);
  });

  it("sends the ones on screen with the search", () => {
    const req = buildRequest(DEFAULT_CONTEXT, new Set(), places, { exclude: ["a", "b"], seed: "s", onScreen: ["b"] });
    expect([req.exclude, req.onScreen]).toEqual([["a", "b"], ["b"]]);
    expect(buildRequest(DEFAULT_CONTEXT, new Set(), places, { exclude: [], seed: null }).onScreen).toEqual([]);
  });
});

describe("card estimate label", () => {
  const base = { metric: "missing_purchase" as const, knownSubtotalCents: 0, coverage: "complete" as const, freshness: "fresh" as const, quality: null };
  it("never turns an unknown price into zero", () => {
    expect(estimateLabel({ ...base, totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 250, coveredGroups: 2, totalGroups: 3, coverage: "partial" })?.value).toMatch(/^almeno 2,50.€$/);
    expect(estimateLabel({ ...base, totalCents: null, estimatedTotalCents: null, coveredGroups: 0, totalGroups: 2, coverage: "none" })?.value).toBe("Non calcolabile");
  });
  it("says «circa» with indicative prices, and tells a missing price from an ingredient to confirm", () => {
    const open = { ...base, totalCents: null, estimatedTotalCents: null, coveredGroups: 2, totalGroups: 4, coverage: "partial" as const };
    const label = estimateLabel({ ...open, estimatedSubtotalCents: 250, gaps: { prices: 1, toConfirm: 1 } })!;
    expect(label.value).toMatch(/^circa 2,50.€$/);
    expect(label.note).toBe("manca 1 prezzo · 1 ingrediente da confermare");
    expect(estimateLabel({ ...open, knownSubtotalCents: 250, estimatedSubtotalCents: 250, gaps: { prices: 0, toConfirm: 2 } })).toMatchObject({ value: expect.stringMatching(/^almeno 2,50/), note: "2 ingredienti da confermare" });
    // What the pantry covers is «covered», but it is not a price.
    expect(estimateLabel({ ...open, estimatedSubtotalCents: 0, gaps: { prices: 2, toConfirm: 0 } })).toMatchObject({ value: "Non calcolabile", note: "mancano 2 prezzi" });
  });
  it("says when there is nothing to buy", () => {
    expect(estimateLabel({ ...base, totalCents: 0, estimatedTotalCents: null, coveredGroups: 0, totalGroups: 0 })?.value).toBe("Hai già tutto");
  });
});
