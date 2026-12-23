import type { ProposedItem } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { compareStores, storeFigures, type StoreFigures } from "./compare.ts";

const g = (value: string) => ({ value, unit: "g" as const });
const product = (costCents: number | null, over: Partial<NonNullable<ProposedItem["product"]>> = {}) =>
  ({ packages: 1, costCents, estimatedCents: costCents, fresh: true, observedAt: "2026-12-20T10:00:00.000Z", attribution: null, ...over }) as unknown as NonNullable<ProposedItem["product"]>;
const item = (id: string, over: Partial<ProposedItem> = {}) => ({ key: id, requirementIds: [id], name: id, missing: g("100"), required: g("100"), uncertainty: null, product: product(100), ...over }) as unknown as ProposedItem;
const question = (id: string) => item(id, { product: null, uncertainty: "pantry_quantity_unknown", pantryCheck: { reason: "unknown_quantity", ifBought: { missing: g("100"), uncertainty: null, product: product(250) } } as ProposedItem["pantryCheck"] });
const nothing = { done: new Set<string>(), answers: new Map<string, "have" | "buy">() };

describe("the same list in one store (spesa.md §6.2)", () => {
  it("a row without a price is a hole, never zero", () => {
    expect(storeFigures([item("a"), item("b", { product: null, uncertainty: "no_price" as never })], nothing)).toMatchObject({ rows: 2, unpricedRows: 1, estimatedCents: 100, exact: true, freshness: "fresh" });
    expect(storeFigures([item("b", { product: null })], nothing)).toMatchObject({ rows: 1, unpricedRows: 1, estimatedCents: null, freshness: "not_applicable", oldestObservedAt: null });
  });

  it("a row already taken is not bought again; one with something still to take is", () => {
    const both = item("a+b", { requirementIds: ["a", "b"] });
    expect(storeFigures([both, item("c")], { ...nothing, done: new Set(["a", "c"]) })).toMatchObject({ rows: 1, estimatedCents: 100 });
    expect(storeFigures([both], { ...nothing, done: new Set(["a", "b"]) }).rows).toBe(0);
  });

  it("an open question on the pantry is left out and counted; answered, it counts as said", () => {
    expect(storeFigures([item("a"), question("q")], nothing)).toMatchObject({ rows: 1, estimatedCents: 100, toCheck: 1 });
    expect(storeFigures([item("a"), question("q")], { ...nothing, answers: new Map([["q", "buy" as const]]) })).toMatchObject({ rows: 2, estimatedCents: 350, toCheck: 0 });
    expect(storeFigures([item("a"), question("q")], { ...nothing, answers: new Map([["q", "have" as const]]) })).toMatchObject({ rows: 1, estimatedCents: 100, toCheck: 0 });
  });

  it("says how old the prices are", () => {
    const old = product(100, { fresh: false, observedAt: "2026-10-01T10:00:00.000Z" });
    expect(storeFigures([item("a"), item("b", { product: old })], nothing)).toMatchObject({ freshness: "mixed", oldestObservedAt: "2026-10-01T10:00:00.000Z" });
    expect(storeFigures([item("b", { product: old })], nothing).freshness).toBe("stale");
  });
});

describe("the best store (spesa.md §7.1)", () => {
  const store = (id: string, over: Partial<StoreFigures>) => ({ id, rows: 5, unpricedRows: 0, estimatedCents: 1000, exact: true, freshness: "fresh" as const, oldestObservedAt: null, credits: [], open: [], ...over });
  const order = (...all: Array<ReturnType<typeof store>>) => all.sort(compareStores).map((x) => x.id);
  it("a lower subtotal with a hole never wins (§7.4: A, 17,52 €, before B, 14,09 € and a row without a price)", () => {
    expect(order(store("b", { estimatedCents: 1409, unpricedRows: 1 }), store("a", { estimatedCents: 1752 }))).toEqual(["a", "b"]);
  });
  it("then the total, then the fresher prices, then always the same order", () => {
    expect(order(store("d", {}), store("c", {}), store("b", { freshness: "stale" }), store("a", { estimatedCents: 1001 }))).toEqual(["c", "d", "b", "a"]);
    expect(order(store("a", { estimatedCents: null }), store("b", {}))).toEqual(["b", "a"]);
  });
});
