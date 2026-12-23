import type { ProposedItem } from "@boh/contracts";
import { TWO_STORES_DEFAULT } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { compareStores, storeFigures } from "./compare.ts";
import { pricedElsewhere, type SplitStore, suggestSplit } from "./split.ts";

type Over = Partial<NonNullable<ProposedItem["product"]>>;
const row = (ids: string, costCents: number | null, over: Over = {}): ProposedItem =>
  ({
    key: ids, requirementIds: ids.split("|"), name: ids, missing: null, required: null, uncertainty: costCents === null ? "missing_price" : null,
    product: costCents === null ? null : { productId: ids, packages: 1, costCents, estimatedCostCents: costCents, fresh: true, observedAt: "2026-12-20T10:00:00.000Z", attribution: null, ...over },
  }) as unknown as ProposedItem;
/** Metres north of the first store. */
const at = (meters: number) => ({ lat: 45 + meters / 111_195, lon: 9 });
const store = (id: string, meters: number | null, items: ProposedItem[], over: Partial<SplitStore> = {}): SplitStore => ({
  id, storeId: `shop-${id}`, chain: null, position: meters === null ? null : at(meters),
  ...storeFigures(items, { done: new Set(), answers: new Map() }), ...over,
});
const split = (stores: SplitStore[], policy = {}) => suggestSplit([...stores].sort(compareStores), { ...TWO_STORES_DEFAULT, ...policy });

describe("two stores, only when it is worth it (spesa.md §7.2)", () => {
  // S7: A alone 58,40 €; from B guanciale costs 6,50 € less, and pepper has no price there.
  const a = store("a", 0, [row("guanciale", 2650), row("uova", 1990), row("pepe", 1200)]);
  const b = (meters: number | null, over: Over = {}, guanciale = 2000) => store("b", meters, [row("guanciale", guanciale, over), row("uova", 2190), row("pepe", null)]);

  it("6,50 € less and 600 m: what to buy where", () => {
    expect(split([a, b(600)])).toEqual({
      savingCents: 650, distanceMeters: 600, bestContextId: "a",
      parts: [{ contextId: "a", totalCents: 3190, rows: ["uova", "pepe"] }, { contextId: "b", totalCents: 2000, rows: ["guanciale"] }],
    });
  });

  it("not for less than the threshold, too far, unknown places, old or indicative prices", () => {
    expect(split([a, b(600, {}, 2210)])).toBeNull();
    expect(split([a, b(2000)])).toBeNull();
    expect(split([a, b(null)])).toBeNull();
    expect(split([a, b(600, { fresh: false })])).toBeNull();
    expect(split([a, b(600, { costCents: null, estimatedCostCents: 2000 })])).toBeNull();
  });

  it("follows the person's thresholds; with 0 € any saving, but never none", () => {
    expect(split([a, b(600, {}, 2210)], { minSavingCents: 400 })?.savingCents).toBe(440);
    expect(split([a, b(2000)], { maxDistanceMeters: 2000 })?.savingCents).toBe(650);
    expect(split([a, b(600)], { enabled: false })).toBeNull();
    expect(split([a, b(600, {}, 2649)], { minSavingCents: 0 })?.savingCents).toBe(1);
    expect(split([a, b(600, {}, 2650)], { minSavingCents: 0 })).toBeNull();
  });

  it("when no store alone has everything, or the best one is not sure, there is no saving to tell", () => {
    expect(split([store("a", 0, [row("x", 3000), row("y", null)]), store("b", 100, [row("x", null), row("y", 1000)])])).toBeNull();
    expect(split([store("a", 0, [row("x", 3000, { fresh: false }), row("y", 100)]), store("b", 100, [row("x", 1000), row("y", null)])])).toBeNull();
  });

  it("the pair need not have the best store in it, and the nearer of two equal ones wins", () => {
    const best = store("best", 9000, [row("x", 2000), row("y", 2000)]);
    const x = store("x", 0, [row("x", 1000), row("y", 3500)]);
    const y = (id: string, meters: number) => store(id, meters, [row("x", 3500), row("y", 1000)]);
    expect(split([best, x, y("y1", 900), y("y2", 300)])).toMatchObject({ savingCents: 2000, distanceMeters: 300, bestContextId: "best" });
  });

  it("the same shop known from two sources is not two shops", () => {
    expect(split([a, { ...b(0), storeId: "shop-a" }])).toBeNull();
    expect(split([{ ...a, chain: "r" }, { ...b(40), chain: "r" }])).toBeNull();
    expect(split([{ ...a, chain: "r" }, { ...b(600), chain: "r" }])).not.toBeNull();
  });

  it("needs that share a package in one of the stores are not divided", () => {
    const eggs = store("a", 0, [row("tuorlo|uova", 300), row("carne", 3000)]);
    // One by one the yolks would be bought at B and the eggs at A, that has no price for the eggs alone.
    const apart = store("b", 100, [row("tuorlo", 100), row("uova", 250), row("carne", 2000)]);
    expect(split([eggs, apart], { minSavingCents: 0 })?.parts).toEqual([
      { contextId: "b", totalCents: 2000, rows: ["carne"] },
      { contextId: "a", totalCents: 300, rows: ["tuorlo|uova"] },
    ]);
  });

  it("nor the rows left inside a package that moved to another row, nor more packages of the same product", () => {
    // h was at home, so x pays for the package that y is in too: at A y costs nothing only if x is bought there.
    const asked = (i: ProposedItem, ifBought: object) => ({ ...i, product: null, pantryCheck: { reason: "unknown_quantity", ifBought: { missing: null, ...ifBought } } }) as unknown as ProposedItem;
    const answers = new Map([["h", "have"], ["x", "buy"], ["y", "buy"]] as const);
    const inside = { product: null, uncertainty: "in_other_package", inPackageOf: "h" };
    const z = (c: number) => row("z", c);
    const pack = row("h", 300);
    const figures = storeFigures([asked(pack, { product: pack.product, uncertainty: null }), asked(row("x", null), inside), asked(row("y", null), inside), z(1000)], { done: new Set(), answers });
    expect(figures).toMatchObject({ rows: 2, unpricedRows: 0, estimatedCents: 1300 });
    const a = { ...store("a", 0, []), ...figures };
    const b = store("b", 100, [row("x", 200), row("y", 250), z(1100)]);
    expect(split([a, b], { minSavingCents: 0 })).toBeNull();

    // d is priced as what it adds to the packages of o.
    const eggs = { productId: "eggs-6" };
    const c = store("c", 0, [row("o", 200, eggs), row("d", 400, eggs), z(1000)]);
    const e = store("e", 100, [row("o", 100), row("d", 650), z(1100)]);
    expect(split([c, e], { minSavingCents: 0 })).toBeNull();
  });
});

it("a row without a price here says who has it, at the lowest fresh price (§7.3)", () => {
  const here = store("a", 0, [row("pepe", null), row("sale", null), row("uova", 199)]);
  const others = [store("b", null, [row("pepe", 249), row("sale", null)]), store("c", 0, [row("pepe", 199, { costCents: null }), row("sale", 50, { fresh: false })]), store("d", 0, [row("pepe", 210)])];
  expect(pricedElsewhere(here, others)).toEqual([{ name: "pepe", contextId: "c", estimatedCents: 199, exact: false }]);
});
