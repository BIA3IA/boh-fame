import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import conversionsFile from "../../../db/seed-data/unit-conversions.json" with { type: "json" };
import { ONE_PIECE_PER_PACKAGE } from "../units.ts";
import { D } from "../decimal.ts";
import { commitPantry, computeQuote, convertBase, costGaps, evaluateBudget, extraLimitStatus, productsFor, type EngineInput } from "./engine.ts";
import { fixtureA, input, line, lot, NOW, observation, product, recipe } from "./fixtures.ts";
import { distributeCents, roundAndDistribute } from "./rounding.ts";
import { shoppingTime, zonedDate, zonedStartOfDay } from "./time.ts";

const req = (res: ReturnType<typeof computeQuote>, ingredient: string) => res.requirements.find((r) => r.requirementId.startsWith(`ing:${ingredient}:`))!;
const confirm = (requirementId: string, requiredQuantity: string | null, kind: "sufficient" | "one_package" | "not_enough" = "sufficient", scale = "1") => ({
  requirementId,
  kind,
  requiredQuantity,
  scale,
});

describe("fixture A (spec §25.1)", () => {
  const a = fixtureA();
  const base = (extra: Partial<EngineInput> = {}) => input({ products: a.products, observations: a.observations, recipes: [recipe(a.lines)], ...extra });

  it("AC-18: 5,52 € consumed, 10,70 € from zero, 6,80 € with pasta and eggs confirmed", () => {
    const res = computeQuote(
      base({ confirmations: [confirm("ing:pasta:mass", "200"), confirm("ing:uova:count", "2")] }),
    );
    expect(res.costs.consumption.totalCents).toBe(552);
    expect(res.costs.fullPurchase.totalCents).toBe(1070);
    expect(res.costs.missingPurchase.totalCents).toBe(680);
    for (const m of Object.values(res.costs)) {
      expect(m.coverage).toBe("complete");
      expect(m.quality).toBe("demo");
      expect(m.freshness).toBe("fresh");
    }
    expect(res.requirements.map((r) => r.consumptionCents)).toEqual([48, 300, 90, 114]);
    expect(req(res, "pasta").status).toBe("available");
    expect(req(res, "guanciale").status).toBe("to_buy");
    // 2,76 € per person is the informative division of the total.
    expect(res.costs.consumption.totalCents! / 2).toBe(276);
  });

  it("AC-19: for 4 people the spend is 13,70 €, not twice 10,70 €; consumed 11,04 €", () => {
    const res = computeQuote(input({ products: a.products, observations: a.observations, recipes: [recipe(a.lines, "2")] }));
    expect(res.costs.fullPurchase.totalCents).toBe(1370);
    expect(res.costs.consumption.totalCents).toBe(1104);
    const packages = Object.fromEntries(res.purchaseLines.filter((l) => l.metric === "full_purchase").map((l) => [l.productId, l.packages]));
    expect(packages).toEqual({ "p-pasta": 1, "p-guanciale": 2, "p-uova": 1, "p-pecorino": 1 });
  });

  it("budget 10 €: over from zero, within with pasta and eggs, unknown without the guanciale price", () => {
    const budget = { amountCents: 1000, mode: "total" as const, basis: "missing_purchase" as const, strict: true };
    expect(computeQuote(base({ budget })).budget!.status).toBe("over");
    const withPantry = computeQuote(base({ budget, confirmations: [confirm("ing:pasta:mass", "200"), confirm("ing:uova:count", "2")] }));
    expect(withPantry.budget!.status).toBe("within");
    expect(withPantry.budget!.evaluationMode).toBe("demo");
    const noGuanciale = computeQuote(
      base({
        budget,
        observations: a.observations.filter((o) => o.productId !== "p-guanciale"),
        notStocked: ["p-guanciale"],
        confirmations: [confirm("ing:pasta:mass", "200"), confirm("ing:uova:count", "2")],
      }),
    );
    expect(noGuanciale.costs.missingPurchase.totalCents).toBeNull();
    expect(noGuanciale.costs.missingPurchase.knownSubtotalCents).toBe(380);
    expect(noGuanciale.costs.missingPurchase.coverage).toBe("partial");
    expect(noGuanciale.budget!.status).toBe("unknown");
    expect(noGuanciale.unresolvedRequirements).toContainEqual({ requirementId: "ing:guanciale:mass", metric: "missing_purchase", reason: "not_in_store" });
  });

  it("says apart what this shop never had, what it had without a price of today, and a shop nothing is known of", () => {
    const why = (observations: EngineInput["observations"], notStocked?: string[]) =>
      computeQuote(base({ observations, ...(notStocked ? { notStocked } : {}) })).costs.missingPurchase.unresolved.filter((u) => u.requirementId === "ing:guanciale:mass").map((u) => u.reason);
    const others = a.observations.filter((o) => o.productId !== "p-guanciale");
    const seen = a.observations.find((o) => o.productId === "p-guanciale")!;
    const over = { kind: "price_cut", priceCents: 50, requiresLoyaltyCard: false, validFrom: null, validUntil: "2020-01-01T00:00:00.000Z", description: null, modeled: true } as const;
    expect(why(others, ["p-guanciale"])).toEqual(["not_in_store"]);
    // The same alone as in a long list: it does not depend on what else is asked.
    expect(why([], ["p-guanciale"])).toEqual(["not_in_store"]);
    expect(why([...others, { ...seen, offerOnly: true, promotion: over }], [])).toEqual(["missing_price"]);
    expect(why(others)).toEqual(["missing_price"]);
    expect(why([])).toEqual(["missing_price"]);
  });

  it("without an amount, shows the one there is even if it is sold by the pot", () => {
    const pot = product("basilico", { value: "1", unit: "piece" });
    const res = computeQuote(input({
      recipes: [recipe([line("basilico", "basilico", null, null, { quantityKind: "to_taste", quantityMin: null, baseDimension: "mass" })])],
      products: [pot],
      observations: [observation(pot, 149)],
    }));
    expect(res.possibleLines).toMatchObject([{ productId: pot.productId, packages: 1, appliedPriceCents: 149 }]);
    // A suggestion next to the row, in no total.
    expect(res.purchaseLines).toEqual([]);
    expect(res.costs.missingPurchase.unresolved.map((u) => u.reason)).toEqual(["quantity_unknown"]);
  });
});

describe("fixture B: R1 single-format solver (spec §25.2, AC-20)", () => {
  const small = product("pasta", { value: "500", unit: "g" }, { productId: "p-500" });
  const big = product("pasta", { value: "1", unit: "kg" }, { productId: "p-1000" });
  const run = (grams: string) =>
    computeQuote(
      input({
        products: [small, big],
        observations: [observation(small, 120), observation(big, 200)],
        recipes: [recipe([line("pasta", "pasta", grams, "g")])],
      }),
    );

  it.each([
    ["300", 120, "p-500", 1],
    ["750", 200, "p-1000", 1],
    ["1100", 360, "p-500", 3],
  ])("%s g → %i cents", (grams, cents, productId, packages) => {
    const res = run(grams);
    expect(res.costs.fullPurchase.totalCents).toBe(cents);
    const l = res.purchaseLines.find((p) => p.metric === "full_purchase")!;
    expect(l.productId).toBe(productId);
    expect(l.packages).toBe(packages);
  });

  it("does not explore 1 kg + 500 g (3,20 €) for 1.100 g: the limit is declared", () => {
    const res = run("1100");
    expect(res.costs.fullPurchase.totalCents).toBe(360);
    expect(res.assumptions).toContain("Opzione meno costosa tra quelle confrontate: un formato per ingrediente.");
  });
});

describe("fixture C: aggregated list (spec §25.3, AC-17)", () => {
  it("two recipes × 200 g with 50 g in the pantry buy one 500 g package", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const res = computeQuote(
      input({
        products: [pasta],
        observations: [observation(pasta, 120)],
        recipes: [recipe([line("pasta", "pasta", "200", "g")]), recipe([line("pasta", "pasta", "200", "g")])],
        lots: [lot("pasta", { value: "50", unit: "g" })],
      }),
    );
    const r = req(res, "pasta");
    expect(r.required).toBe("400");
    expect(r.allocated).toBe("50");
    expect(r.missing).toBe("350");
    expect(r.lineIds).toHaveLength(2);
    const missing = res.purchaseLines.find((l) => l.metric === "missing_purchase")!;
    expect(missing.packages).toBe(1);
    expect(missing.leftover).toEqual({ value: "150", unit: "g" });
    expect(res.costs.missingPurchase.totalCents).toBe(120);
  });
});

describe("fixture D: uncertainty (spec §25.4, AC-21, AC-28)", () => {
  const budget = { amountCents: 1000, mode: "total" as const, basis: "missing_purchase" as const, strict: true };
  const metric = (over: Partial<ReturnType<typeof computeQuote>["costs"]["missingPurchase"]>) => ({
    totalCents: null,
    estimatedTotalCents: null,
    knownSubtotalCents: 0,
    eligibleSubtotalCents: 0,
    coverage: "partial" as const,
    coveredGroups: 1,
    totalGroups: 2,
    freshness: "fresh" as const,
    quality: "demo" as const,
    unresolved: [{ requirementId: "x", metric: "missing_purchase" as const, reason: "missing_price" as const }],
    ...over,
  });

  it("8 € fresh + a missing price → unknown; 12 € fresh → already over; 12 € stale → unknown", () => {
    expect(evaluateBudget(budget, metric({ knownSubtotalCents: 800, eligibleSubtotalCents: 800 }), null, "demo").status).toBe("unknown");
    expect(evaluateBudget(budget, metric({ knownSubtotalCents: 1200, eligibleSubtotalCents: 1200 }), null, "demo").status).toBe("over");
    expect(evaluateBudget(budget, metric({ knownSubtotalCents: 1200, eligibleSubtotalCents: 0, freshness: "stale" }), null, "demo").status).toBe("unknown");
  });

  it("the same through the engine: a stale 12 € subtotal never proves over", () => {
    const a = product("a", { value: "1", unit: "piece" });
    const b = product("b", { value: "1", unit: "piece" });
    const lines = [line("a", "a", "1", "piece"), line("b", "b", "1", "piece")];
    const stale = computeQuote(
      input({ products: [a, b], observations: [observation(a, 1200, { observedAt: "2026-11-01T09:00:00.000Z" })], recipes: [recipe(lines)], budget }),
    );
    expect(stale.costs.missingPurchase.knownSubtotalCents).toBe(1200);
    expect(stale.costs.missingPurchase.eligibleSubtotalCents).toBe(0);
    expect(stale.budget!.status).toBe("unknown");
    const fresh = computeQuote(input({ products: [a, b], observations: [observation(a, 1200)], recipes: [recipe(lines)], budget }));
    expect(fresh.budget!.status).toBe("over");
  });

  it("two certain missing and three unknown quantities: extraMin=2, extraMax=5", () => {
    const lines = ["a", "b", "c", "d", "e"].map((x) => line(x, x, "100", "g"));
    const res = computeQuote(
      input({
        recipes: [recipe(lines)],
        lots: [lot("c", null), lot("d", null), lot("e", null)],
      }),
    );
    expect(res.extras).toEqual({ extraMin: 2, extraMax: 5 });
    expect(extraLimitStatus(res.extras, 2)).toBe("uncertain");
    expect(extraLimitStatus(res.extras, 1)).toBe("exceeded");
    expect(extraLimitStatus(res.extras, 5)).toBe("respected");
  });
});

describe("fixture E: restrictive requirements first (spec §25.5, AC-16)", () => {
  it("whole milk covers the specific need, skimmed covers the generic one: nothing to buy", () => {
    const specific = line("latte intero", "latte-intero", "200", "ml", { position: 1 });
    const generic = line("latte", "latte-intero", "200", "ml", { position: 2, acceptedIngredientIds: ["latte-intero", "latte-scremato"] });
    // The whole-milk lot comes first in pantry order: a naive allocation would give it to the generic need.
    const lots = [
      lot("latte-intero", { value: "200", unit: "ml" }, { lotId: "lot-intero", createdAt: "2026-12-01T00:00:00Z" }),
      lot("latte-scremato", { value: "200", unit: "ml" }, { lotId: "lot-scremato", createdAt: "2026-12-02T00:00:00Z" }),
    ];
    const res = computeQuote(input({ recipes: [recipe([generic, specific])], lots }));
    const s = res.requirements.find((r) => r.requirementId === "ing:latte-intero:volume")!;
    const g = res.requirements.find((r) => r.requirementId === "ing:latte-intero+latte-scremato:volume")!;
    expect(s.allocations).toEqual([{ lotId: "lot-intero", quantity: "200", unit: "ml" }]);
    expect(g.allocations).toEqual([{ lotId: "lot-scremato", quantity: "200", unit: "ml" }]);
    expect(res.requirements.every((r) => r.status === "available")).toBe(true);
    expect(res.costs.missingPurchase.totalCents).toBe(0);
    expect(res.costs.missingPurchase.freshness).toBe("not_applicable");
    expect(res.extras).toEqual({ extraMin: 0, extraMax: 0 });
  });

  it("a lot is never used twice", () => {
    const lines = [line("latte", "latte", "150", "ml", { position: 1 }), line("latte b", "latte", "150", "ml", { position: 2, acceptedIngredientIds: ["latte", "panna"] })];
    const res = computeQuote(input({ recipes: [recipe(lines)], lots: [lot("latte", { value: "200", unit: "ml" })] }));
    const total = res.requirements.reduce((s, r) => s.plus(r.allocated), new D(0));
    expect(total.toString()).toBe("200");
  });
});

describe("pantry and quantities", () => {
  const pasta = product("pasta", { value: "500", unit: "g" });
  const prices = [observation(pasta, 120)];

  it("AC-11: 50 g of 200 g leaves 150 g missing and counts one extra", () => {
    const res = computeQuote(input({ products: [pasta], observations: prices, recipes: [recipe([line("pasta", "pasta", "200", "g")])], lots: [lot("pasta", { value: "50", unit: "g" })] }));
    const r = req(res, "pasta");
    expect(r.missing).toBe("150");
    expect(r.status).toBe("partial");
    expect(res.extras).toEqual({ extraMin: 1, extraMax: 1 });
  });

  it("what the pantry is known not to cover, also next to a q.b. or a lot of unknown amount", () => {
    const pantryOf = (lots: EngineInput["lots"], lines = [line("pasta", "pasta", "800", "g"), line("pasta", "pasta", null, null)]) => computeQuote(input({ recipes: [recipe(lines)], lots })).requirements[0]!;
    const known = (value: string) => lot("pasta", { value, unit: "g" });
    expect(pantryOf([known("1000")])).toMatchObject({ missing: null, pantry: { uncovered: "0", holds: "known" } });
    expect(pantryOf([known("300")])).toMatchObject({ missing: null, pantry: { uncovered: "500", holds: "known" } });
    expect(pantryOf([known("300"), lot("pasta", null)])).toMatchObject({ missing: null, pantry: { uncovered: "500", holds: "unknown" } });
    expect(pantryOf([])).toMatchObject({ missing: null, pantry: { uncovered: "800", holds: "nothing" } });
    expect(pantryOf([known("300")], [line("pasta", "pasta", "800", "g")])).toMatchObject({ missing: "500", pantry: { uncovered: "500", holds: "known" } });
    expect(pantryOf([known("300")], [line("pasta", "pasta", null, null)])).toMatchObject({ pantry: { uncovered: null, holds: "known" } });
  });

  it("two needs with a q.b. on the same lot count it once", () => {
    const any = { acceptedIngredientIds: ["latte", "latte-intero"] };
    const lines = [line("latte", "latte", "800", "g", any), line("latte", "latte", null, null, any), line("latte intero", "latte-intero", "800", "g"), line("latte intero", "latte-intero", null, null)];
    const sum = (grams: string) =>
      computeQuote(input({ recipes: [recipe(lines)], lots: [lot("latte-intero", { value: grams, unit: "g" })] }))
        .requirements.reduce((acc, r) => acc.plus(r.pantry!.uncovered ?? 0), new D(0))
        .toString();
    expect([sum("1600"), sum("800"), sum("0.5")]).toEqual(["0", "800", "1599.5"]);
  });

  it("AC-12: unknown quantity is not sufficient; a confirmation stops applying when the need grows", () => {
    const lines = [line("pasta", "pasta", "200", "g")];
    const unknown = computeQuote(input({ products: [pasta], observations: prices, recipes: [recipe(lines)], lots: [lot("pasta", null)] }));
    expect(req(unknown, "pasta").status).toBe("to_confirm");
    expect(unknown.costs.missingPurchase.totalCents).toBeNull();
    expect(unknown.costs.missingPurchase.unresolved[0]!.reason).toBe("pantry_quantity_unknown");
    expect(unknown.costs.fullPurchase.totalCents).toBe(120);

    const c = confirm("ing:pasta:mass", "200");
    const confirmed = computeQuote(input({ products: [pasta], observations: prices, recipes: [recipe(lines)], lots: [lot("pasta", null)], confirmations: [c] }));
    expect(req(confirmed, "pasta").status).toBe("available");
    expect(confirmed.costs.missingPurchase.totalCents).toBe(0);

    const grown = computeQuote(input({ products: [pasta], observations: prices, recipes: [recipe(lines, "2")], lots: [lot("pasta", null)], confirmations: [c] }));
    expect(req(grown, "pasta").confirmation).toEqual({ kind: "sufficient", valid: false });
    expect(req(grown, "pasta").status).toBe("to_confirm");
  });

  it("\"non basta\" ignores a lot of unknown quantity and buys the need", () => {
    const res = computeQuote(
      input({ products: [pasta], observations: prices, recipes: [recipe([line("pasta", "pasta", "200", "g")])], lots: [lot("pasta", null)], confirmations: [confirm("ing:pasta:mass", "200", "not_enough")] }),
    );
    expect(req(res, "pasta").status).toBe("to_buy");
    expect(res.costs.missingPurchase.totalCents).toBe(120);
  });

  it("AC-13: 200 ml do not cover 200 g without a specific conversion", () => {
    const panna = product("panna", { value: "200", unit: "ml" });
    const lines = [line("panna", "panna", "200", "g")];
    const res = computeQuote(input({ products: [panna], observations: [observation(panna, 150)], recipes: [recipe(lines)], lots: [lot("panna", { value: "200", unit: "ml" })] }));
    expect(req(res, "panna").allocated).toBe("0");
    // Not «nessun prodotto»: the shop has it, by volume.
    expect(res.costs.fullPurchase.unresolved[0]!.reason).toBe("unit_not_convertible");
    // With a registered density the same lot and product become usable.
    const conversions = [{ ingredientId: "panna", fromUnit: "ml" as const, fromUnitText: null, toUnit: "g" as const, factor: "1", provenance: "test" }];
    const ok = computeQuote(input({ products: [panna], observations: [observation(panna, 150)], recipes: [recipe(lines)], lots: [lot("panna", { value: "200", unit: "ml" })], conversions }));
    expect(req(ok, "panna").status).toBe("available");
    expect(ok.costs.fullPurchase.totalCents).toBe(150);
  });

  it("AC-14: a drained jar covers its drained weight; cooked and dry chickpeas are different ingredients", () => {
    const jar = product("ceci-cotti", { value: "240", unit: "g" }, { packageLabel: "400 g (240 g sgocciolati)" });
    const dry = product("ceci-secchi", { value: "500", unit: "g" });
    const res = computeQuote(
      input({ products: [jar, dry], observations: [observation(jar, 99), observation(dry, 150)], recipes: [recipe([line("ceci", "ceci-cotti", "400", "g")])] }),
    );
    const l = res.purchaseLines.find((p) => p.metric === "full_purchase")!;
    expect(l.productId).toBe(jar.productId);
    expect(l.packages).toBe(2);
    expect(res.costs.fullPurchase.totalCents).toBe(198);
  });

  it("AC-15: q.b. stays unresolved, never zero; one package can be confirmed; alternatives count once", () => {
    const sale = product("sale", { value: "1", unit: "kg" });
    const qb = [line("sale", "sale", null, null, { baseDimension: "mass" })];
    const open = computeQuote(input({ products: [sale], observations: [observation(sale, 50)], recipes: [recipe(qb)] }));
    expect(open.costs.fullPurchase.totalCents).toBeNull();
    expect(open.costs.fullPurchase.knownSubtotalCents).toBe(0);
    expect(open.costs.fullPurchase.unresolved[0]!.reason).toBe("quantity_unknown");
    expect(req(open, "sale").status).toBe("to_confirm");

    const onePack = computeQuote(input({ products: [sale], observations: [observation(sale, 50)], recipes: [recipe(qb)], confirmations: [confirm("ing:sale:mass", null, "one_package")] }));
    expect(onePack.costs.fullPurchase.totalCents).toBe(50);
    expect(onePack.costs.missingPurchase.totalCents).toBe(50);
    // Purchase complete, consumption still unknown: coverages are independent (spec §9.4).
    expect(onePack.costs.consumption.totalCents).toBeNull();

    const latte = product("latte", { value: "1", unit: "l" });
    const soia = product("soia", { value: "1", unit: "l" });
    const alt = [
      line("latte", "latte", "200", "ml", { lineId: "alt-latte", alternativeGroup: "g1", position: 1 }),
      line("soia", "soia", "200", "ml", { lineId: "alt-soia", alternativeGroup: "g1", position: 2 }),
    ];
    const both = computeQuote(input({ products: [latte, soia], observations: [observation(latte, 100), observation(soia, 200)], recipes: [recipe(alt, "1", { selectedAlternativeIds: ["alt-soia"] })] }));
    expect(both.costs.fullPurchase.totalCents).toBe(200);
    expect(both.excluded).toEqual([{ lineId: "alt-latte", name: "latte", reason: "alternative_not_selected" }]);
  });

  it("optionals are excluded until selected", () => {
    const parm = product("parmigiano", { value: "100", unit: "g" });
    const lines = [line("parmigiano", "parmigiano", "40", "g", { lineId: "opt", optional: true })];
    const off = computeQuote(input({ products: [parm], observations: [observation(parm, 300)], recipes: [recipe(lines)] }));
    expect(off.requirements).toHaveLength(0);
    expect(off.excluded[0]!.reason).toBe("optional_not_selected");
    const on = computeQuote(input({ products: [parm], observations: [observation(parm, 300)], recipes: [recipe(lines, "1", { selectedOptionalIds: ["opt"] })] }));
    expect(on.costs.fullPurchase.totalCents).toBe(300);
  });

  it("tap water is excluded with a declared rule; an expired lot does not count", () => {
    const pasta2 = product("pasta", { value: "500", unit: "g" });
    const res = computeQuote(
      input({
        products: [pasta2],
        observations: [observation(pasta2, 120)],
        recipes: [recipe([line("acqua", "acqua", "1", "l"), line("pasta", "pasta", "200", "g")])],
        excludedIngredients: [{ ingredientId: "acqua", reason: "tap_water" }],
        lots: [lot("pasta", { value: "500", unit: "g" }, { expiresOn: "2026-12-15" })],
      }),
    );
    expect(res.excluded[0]!.reason).toBe("tap_water");
    expect(res.assumptions).toContain("Acqua del rubinetto ed energia escluse dal costo degli alimenti.");
    expect(req(res, "pasta").allocated).toBe("0");
  });

  it("culinary units use the food's own conversion first, then the general spoon (decision 12)", () => {
    const olio = product("olio", { value: "1", unit: "l" });
    const l = [line("olio", "olio", "2", null, { unitText: "cucchiaio", baseDimension: "volume" })];
    const general = computeQuote(input({ products: [olio], observations: [observation(olio, 800)], recipes: [recipe(l)] }));
    expect(req(general, "olio").required).toBe("30");
    expect(req(general, "olio").assumptions).toContain("olio: cucchiaio convertito con la stima generale (1 cucchiaio ≈ 15 ml).");
    // A food measured by mass without a density: the spoon does not reach it, the line stays open.
    const farina = product("farina", { value: "1", unit: "kg" });
    const f = [line("farina", "farina", "2", null, { unitText: "cucchiaio", baseDimension: "mass" })];
    const none = computeQuote(input({ products: [farina], observations: [observation(farina, 100)], recipes: [recipe(f)] }));
    expect(none.costs.fullPurchase.unresolved[0]!.reason).toBe("unit_not_convertible");
    expect(req(none, "farina").assumptions.some((a) => a.includes("stima generale"))).toBe(false);
    // A unit without a general estimate (a «bicchiere») still needs a registered conversion.
    const b = [line("olio", "olio", "1", null, { unitText: "bicchiere", baseDimension: "volume" })];
    const glass = computeQuote(input({ products: [olio], observations: [observation(olio, 800)], recipes: [recipe(b)] }));
    expect(glass.costs.fullPurchase.unresolved[0]!.reason).toBe("unit_not_convertible");
    const conversions = [{ ingredientId: "olio", fromUnit: null, fromUnitText: "cucchiaio", toUnit: "ml" as const, factor: "10", provenance: "stima editoriale" }];
    const ok = computeQuote(input({ products: [olio], observations: [observation(olio, 800)], recipes: [recipe(l)], conversions }));
    expect(req(ok, "olio").required).toBe("20");
    expect(ok.costs.consumption.totalCents).toBe(16);
    expect(ok.costs.fullPurchase.totalCents).toBe(800);
  });
});

describe("amounts in packages (docs/decisions.md, «Un rotolo è una confezione»)", () => {
  const roll = product("sfoglia", { value: "230", unit: "g" }, { productId: "p-230" });
  const packed = (value: string, unitText = "rotolo") => line("sfoglia", "sfoglia", value, null, { unitText, baseDimension: "mass" });
  const run = (lines: EngineInput["recipes"][number]["lines"], extra: Partial<EngineInput> = {}, scale = "1") =>
    computeQuote(input({ products: [roll], observations: [observation(roll, 129)], recipes: [recipe(lines, scale)], ...extra }));
  const id = "ing:sfoglia:mass";

  it("«1 rotolo» is one package to buy, with its price as an estimate", () => {
    const res = run([packed("1")]);
    expect(req(res, "sfoglia")).toMatchObject({ status: "to_buy", required: null, missing: null, hasUnknownPart: true, unmeasured: { amounts: [{ unit: "rotolo", value: "1" }], toTaste: false } });
    const [l] = res.purchaseLines;
    expect(l).toMatchObject({ packages: 1, packagesAssumed: true, costCents: null, estimatedCostCents: 129, leftover: null });
    for (const m of Object.values(res.costs)) expect(m).toMatchObject({ totalCents: null, estimatedTotalCents: 129, coverage: "complete", quality: "estimated" });
    expect(res.possibleLines).toEqual([]);
  });

  it("never proves a budget", () => {
    const res = run([packed("1")], { budget: { amountCents: 1000, mode: "total", basis: "missing_purchase", strict: true } });
    expect(res.budget!.status).toBe("unknown");
  });

  it("half a roll more is another one to buy, and only half of it is used", () => {
    const res = run([packed("1")], {}, "1.5");
    expect(res.purchaseLines[0]!.packages).toBe(2);
    expect(res.costs.fullPurchase.estimatedTotalCents).toBe(258);
    expect(res.costs.consumption.estimatedTotalCents).toBe(194);
  });

  it("a recipe scaled by a rounded factor does not buy one package too many", () => {
    // 3 rolls for three people, made for two: 2.000001 of them.
    for (const [value, scale, packages] of [["3", "0.666667", 2], ["6", "0.166667", 1]] as const) {
      const res = run([packed(value)], {}, scale);
      expect(res.purchaseLines[0]!.packages, value).toBe(packages);
      expect(res.costs.fullPurchase.estimatedTotalCents, value).toBe(129 * packages);
      expect(req(res, "sfoglia").unmeasured!.amounts[0]!.value, value).toBe(String(packages));
    }
    // By weight too, with nothing left below zero.
    const grams = run([line("sfoglia", "sfoglia", "690", "g")], {}, "0.666667");
    expect(grams.purchaseLines[0]).toMatchObject({ packages: 2, costCents: 258 });
    expect(Number(grams.purchaseLines[0]!.leftover!.value)).toBe(0);
    // A real part of a package more is another one.
    expect(run([packed("2.01")]).purchaseLines[0]!.packages).toBe(3);
  });

  it("two meals add up, in the same words or not", () => {
    const res = computeQuote(input({ products: [roll], observations: [observation(roll, 129)], recipes: [recipe([packed("1")]), recipe([packed("1", "confezione")])] }));
    expect(res.purchaseLines[0]!.packages).toBe(2);
    expect(req(res, "sfoglia").unmeasured!.amounts).toHaveLength(2);
  });

  it("some at home, of any amount: to confirm, and «non basta» buys as many as the recipe says", () => {
    const lots = [lot("sfoglia", { value: "500", unit: "g" })];
    const asked = run([packed("2")], { lots });
    expect(req(asked, "sfoglia")).toMatchObject({ status: "to_confirm", pantry: { holds: "unknown" } });
    expect(asked.costs.missingPurchase.unresolved).toEqual([{ requirementId: id, metric: "missing_purchase", reason: "pantry_quantity_unknown" }]);
    const short = run([packed("2")], { lots, confirmations: [confirm(id, null, "not_enough")] });
    expect(req(short, "sfoglia").status).toBe("to_buy");
    expect(short.purchaseLines.find((l) => l.metric === "missing_purchase")!.packages).toBe(2);
    const enough = run([packed("2")], { lots, confirmations: [confirm(id, null)] });
    expect(enough.costs.missingPurchase.totalCents).toBe(0);
  });

  it("the food's own conversion wins", () => {
    const conversions = [{ ingredientId: "sfoglia", fromUnit: null, fromUnitText: "rotolo", toUnit: "g" as const, factor: "230", provenance: "stima" }];
    const res = run([packed("1")], { conversions });
    expect(req(res, "sfoglia")).toMatchObject({ required: "230", hasUnknownPart: false });
    expect(res.costs.fullPurchase.totalCents).toBe(129);
  });

  it("«2 pezzi» are two packages for a food sold one per package, and stay to confirm for another", () => {
    const pieces = (name: string, over: { unit?: "piece"; unitText?: string }) => ({ ...line("sfoglia", "sfoglia", "2", over.unit ?? null, { unitText: over.unitText ?? null, baseDimension: "mass" }), ingredientName: name });
    for (const over of [{ unit: "piece" as const }, { unitText: "pezzo" }]) {
      const dough = run([pieces("Pasta sfoglia", over)]);
      expect(req(dough, "sfoglia")).toMatchObject({ status: "to_buy", unmeasured: { amounts: [{ unit: "pezzo", value: "2", wholePackage: true }], toTaste: false } });
      expect(dough.purchaseLines[0]).toMatchObject({ packages: 2, packagesAssumed: true, costCents: null, estimatedCostCents: 258 });
      const other = run([pieces("seitan", over)]);
      expect(other.purchaseLines).toEqual([]);
      expect(other.costs.fullPurchase.totalCents).toBeNull();
      expect(other.possibleLines).toMatchObject([{ packages: 1, appliedPriceCents: 129 }]);
    }
  });

  it("the foods sold one per package are in the catalogue, by weight and with no weight per piece", () => {
    const foods = seedFile as Array<{ key: string; name: string; dimension: string }>;
    const weighed = new Set((conversionsFile as Array<{ ingredient: string; from: string }>).filter((c) => c.from === "piece").map((c) => c.ingredient));
    for (const name of ONE_PIECE_PER_PACKAGE) {
      const food = foods.find((f) => f.name === name);
      expect(food?.dimension, name).toBe("mass");
      expect(weighed.has(food!.key), name).toBe(false);
    }
  });

  it("without an amount, or in words that are not a package: what one would buy is shown, in no total", () => {
    const cases = [line("sfoglia", "sfoglia", null, null, { baseDimension: "mass" }), packed("2", "bustina"), packed("2", "manciata")];
    for (const l of cases) {
      const res = run([l]);
      expect(req(res, "sfoglia").status).toBe("to_confirm");
      expect(res.purchaseLines).toEqual([]);
      expect(res.possibleLines).toMatchObject([{ requirementIds: [id], packages: 1, appliedPriceCents: 129 }]);
      expect(res.costs.fullPurchase).toMatchObject({ coverage: "none", estimatedTotalCents: null, estimatedSubtotalCents: 0 });
    }
  });

  it("rolls next to grams: the shop's package gives the weight of the rolls, and the total stays an estimate", () => {
    const res = run([packed("3"), line("sfoglia", "sfoglia", "431.25", "g", { baseDimension: "mass" })]);
    expect(req(res, "sfoglia")).toMatchObject({ status: "to_buy", required: "431.25", hasUnknownPart: true });
    // 3 rolls and 431 g of 230 g each are 4,9 rolls.
    expect(res.purchaseLines[0]).toMatchObject({ packages: 5, packagesAssumed: true, costCents: null, estimatedCostCents: 645, leftover: null });
    // With some in the pantry nobody knows how much of it is left to buy.
    expect(req(run([packed("1"), line("sfoglia", "sfoglia", "100", "g", { baseDimension: "mass" })], { lots: [lot("sfoglia", null)] }), "sfoglia").status).toBe("to_confirm");
  });

  it("a food measured in ml and sold by weight: two packages stay two, not three for the last digit", () => {
    const passata = product("passata", { value: "125", unit: "g" });
    const conversions = [{ ingredientId: "passata", fromUnit: "ml" as const, fromUnitText: null, toUnit: "g" as const, factor: "1.03", provenance: "t" }];
    for (const n of ["1", "2", "3", "7"]) {
      const res = computeQuote(input({ products: [passata], observations: [observation(passata, 100)], conversions, recipes: [recipe([line("passata", "passata", n, null, { unitText: "confezione", baseDimension: "volume" })])] }));
      expect(res.purchaseLines[0]!.packages, n).toBe(Number(n));
      expect(res.costs.fullPurchase.estimatedTotalCents, n).toBe(Number(n) * 100);
    }
  });

  it("what is sold loose has no packages: «1 rotolo» is not one step of the scale", () => {
    const loose = product("sfoglia", { value: "1", unit: "kg" }, { productId: "p-sfusa", increment: { value: "100", unit: "g" } });
    const only = { products: [loose], observations: [observation(loose, 900)] };
    const res = run([packed("2")], only);
    expect(res.purchaseLines).toEqual([]);
    expect(res.costs.fullPurchase.unresolved).toEqual([{ requirementId: id, metric: "full_purchase", reason: "unit_not_convertible" }]);
    expect(res.possibleLines).toMatchObject([{ productId: "p-sfusa" }]);
    // Next to a package, the package is taken, however dear.
    const both = { products: [loose, roll], observations: [observation(loose, 10), observation(roll, 129)] };
    expect(run([packed("2")], both).purchaseLines[0]).toMatchObject({ productId: "p-230", packages: 2 });
    const row = { ingredientId: "sfoglia", acceptedIngredientIds: ["sfoglia"], dimension: "mass" as const, amount: null };
    expect(productsFor(input(both), { ...row, packages: new D(2) }).options.map((o) => o.productId)).toEqual(["p-230"]);
  });

  it("an answer about one package is not an answer about three", () => {
    const answered = (kind: "sufficient" | "one_package", packages?: string) => req(run([packed("3")], { confirmations: [{ ...confirm(id, null, kind), ...(packages ? { packages } : {}) }] }), "sfoglia").confirmation;
    expect(answered("sufficient", "3")).toMatchObject({ valid: true });
    expect(answered("sufficient", "4")).toMatchObject({ valid: true });
    expect(answered("sufficient", "1")).toMatchObject({ valid: false });
    // Given before the packages were counted: «ce l'ho» holds, «una confezione» does not.
    expect(answered("sufficient")).toMatchObject({ valid: true });
    expect(answered("one_package")).toMatchObject({ valid: false });
  });

  it("«3 pezzi» of what is sold by weight: the shop has it, and it isn't «nessun prodotto»", () => {
    const seitan = product("seitan", { value: "200", unit: "g" });
    const pieces = line("seitan", "seitan", "3", "piece", { baseDimension: "mass" });
    const quote = (extra: Partial<EngineInput> = {}) => computeQuote(input({ products: [seitan], observations: [observation(seitan, 250)], recipes: [recipe([pieces])], ...extra }));
    const res = quote();
    expect(res.costs.fullPurchase.unresolved[0]!.reason).toBe("unit_not_convertible");
    expect(res.possibleLines).toMatchObject([{ packages: 1, appliedPriceCents: 250 }]);
    expect(quote({ products: [], observations: [] }).costs.fullPurchase.unresolved[0]!.reason).toBe("no_product");
    // Already at home: nothing to propose.
    const home = quote({ lots: [lot("seitan", { value: "3", unit: "piece" })] });
    expect(req(home, "seitan").status).toBe("available");
    expect(home.possibleLines).toEqual([]);
  });

  it("changing product keeps the number of packages", () => {
    const row = { ingredientId: "sfoglia", acceptedIngredientIds: ["sfoglia"], dimension: "mass" as const, amount: null };
    const shelf = input({ products: [roll], observations: [observation(roll, 129)] });
    expect(productsFor(shelf, { ...row, packages: new D(2) }).options[0]).toMatchObject({ packages: 2, costCents: null, estimatedCostCents: 258, uncertainty: "package_assumed" });
    expect(productsFor(shelf, row).options[0]).toMatchObject({ packages: 1, costCents: 129, uncertainty: null });
  });
});

describe("products, promotions and variable weight", () => {
  it("AC-25: loyalty promo without eligibility, expired offer and unmodelled promo do not reduce the total", () => {
    const mk = (id: string) => product(id, { value: "1", unit: "piece" }, { productId: `p-${id}` });
    const [a, b, c, d] = ["a", "b", "c", "d"].map(mk) as [ReturnType<typeof mk>, ReturnType<typeof mk>, ReturnType<typeof mk>, ReturnType<typeof mk>];
    const promo = (extra: object) => ({ kind: "price_cut" as const, priceCents: 50, requiresLoyaltyCard: false, validFrom: null, validUntil: null, description: "Sconto", modeled: true, ...extra });
    const obs = [
      observation(a, 100, { promotion: promo({ kind: "loyalty_price", requiresLoyaltyCard: true }) }),
      observation(b, 100, { promotion: promo({ validUntil: "2026-12-10T00:00:00Z" }) }),
      observation(c, 100, { promotion: promo({ kind: "multi_buy", modeled: false }) }),
      observation(d, 100, { promotion: promo({}) }),
    ];
    const lines = ["a", "b", "c", "d"].map((x) => line(x, x, "1", "piece"));
    const res = computeQuote(input({ products: [a, b, c, d], observations: obs, recipes: [recipe(lines)] }));
    const status = Object.fromEntries(res.purchaseLines.filter((l) => l.metric === "full_purchase").map((l) => [l.productId, l.promotion!.status]));
    expect(status).toEqual({ "p-a": "not_eligible", "p-b": "expired", "p-c": "not_modeled", "p-d": "applied" });
    expect(res.costs.fullPurchase.totalCents).toBe(350);
    const card = computeQuote(input({ products: [a, b, c, d], observations: obs, recipes: [recipe(lines)], loyaltyEligibility: true }));
    expect(card.costs.fullPurchase.totalCents).toBe(300);
  });

  it("a price known only for its offer counts while the offer does, and is no price otherwise", () => {
    const pasta = product("pasta", { value: "1", unit: "piece" }, { productId: "p" });
    const cost = (promo: object, extra: Partial<EngineInput> = {}) =>
      computeQuote(
        input({
          products: [pasta],
          observations: [observation(pasta, 50, { offerOnly: true, promotion: { kind: "price_cut", priceCents: 50, requiresLoyaltyCard: false, validFrom: null, validUntil: null, description: null, modeled: true, ...promo } })],
          recipes: [recipe([line("pasta", "pasta", "1", "piece")])],
          ...extra,
        }),
      );
    expect(cost({}).costs.fullPurchase.totalCents).toBe(50);
    expect(cost({}).purchaseLines[0]!.promotion!.status).toBe("applied");
    expect(cost({ requiresLoyaltyCard: true }).unresolvedRequirements).toContainEqual(expect.objectContaining({ reason: "missing_price" }));
    expect(cost({ requiresLoyaltyCard: true }, { loyaltyEligibility: true }).costs.fullPurchase.totalCents).toBe(50);
    const ends = { validUntil: "2026-12-17T22:59:59.999Z" };
    expect(cost(ends, { shoppingAt: "2026-12-17T12:00:00Z" }).costs.fullPurchase.totalCents).toBe(50);
    expect(cost(ends, { shoppingAt: "2026-12-18T12:00:00Z" }).costs.fullPurchase.totalCents).toBeNull();
    // Behind it, the full price for when the offer does not apply.
    const both = (promo: object) => {
      const full = observation(pasta, 80);
      const offer = observation(pasta, 50, { observationId: "offer", offerOnly: true, promotion: { kind: "price_cut", priceCents: 50, requiresLoyaltyCard: false, validFrom: null, validUntil: null, description: null, modeled: true, ...promo } });
      return cost({}, { observations: [offer, full] }).costs.fullPurchase.totalCents;
    };
    expect(both({})).toBe(50);
    expect(both({ requiresLoyaltyCard: true })).toBe(80);
  });

  it("an offer counts if it is on the day of the shopping, and the line says when it is not on both days", () => {
    const [ends, starts, stays] = ["a", "b", "c"].map((id) => product(id, { value: "1", unit: "piece" }, { productId: `p-${id}` })) as [ReturnType<typeof product>, ReturnType<typeof product>, ReturnType<typeof product>];
    const promo = (validFrom: string | null, validUntil: string | null) => ({ kind: "price_cut" as const, priceCents: 50, requiresLoyaltyCard: false, validFrom, validUntil, description: "Sconto", modeled: true });
    const base = input({
      products: [ends, starts, stays],
      observations: [
        // The last instant of the 17th and the first of the 18th, in Rome.
        observation(ends, 100, { promotion: promo(null, "2026-12-17T22:59:59.999Z") }),
        observation(starts, 100, { promotion: promo("2026-12-17T23:00:00Z", null) }),
        observation(stays, 100, { promotion: promo(null, null) }),
      ],
      recipes: [recipe(["a", "b", "c"].map((x) => line(x, x, "1", "piece")))],
    });
    const on = (day: string | null) => {
      const res = computeQuote({ ...base, ...(day ? { shoppingAt: shoppingTime(day, new Date(base.now)).toISOString() } : {}) });
      return res.purchaseLines.filter((l) => l.metric === "full_purchase").map((l) => [l.appliedPriceCents, l.offerDay ?? null, l.fresh]);
    };
    expect(on(null)).toEqual([[50, null, true], [100, null, true], [50, null, true]]);
    expect(on("2026-12-17")).toEqual(on(null));
    expect(on("2026-12-18")).toEqual([[100, { kind: "until", date: "2026-12-17" }, true], [50, { kind: "from", date: "2026-12-18" }, true], [50, null, true]]);
    // Months ahead the prices are still those of today: their age is counted from now.
    expect(on("2027-06-18")[2]).toEqual([50, null, true]);
    // A day gone by is today.
    expect(on("2026-01-01")).toEqual(on(null));
  });

  it("AC-26: variable weight stays indicative and cannot prove a strict within", () => {
    const zucca = product("zucca", { value: "1", unit: "kg" }, { variableWeight: true, packageLabel: "circa 1 kg" });
    const res = computeQuote(
      input({
        products: [zucca],
        observations: [observation(zucca, 250)],
        recipes: [recipe([line("zucca", "zucca", "800", "g")])],
        budget: { amountCents: 1000, mode: "total", basis: "missing_purchase", strict: true },
      }),
    );
    expect(res.costs.missingPurchase.totalCents).toBeNull();
    expect(res.costs.missingPurchase.estimatedTotalCents).toBe(250);
    expect(res.costs.missingPurchase.quality).toBe("estimated");
    expect(res.budget!.status).toBe("unknown");
    expect(res.purchaseLines[0]!.costCents).toBeNull();
  });

  it("certain, indicative, variable weight and missing together: the subtotal with «circa» is apart and never proves the budget", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const riso = product("riso", { value: "1", unit: "kg" });
    const zucca = product("zucca", { value: "1", unit: "kg" }, { variableWeight: true });
    const run = (names: string[], amountCents = 100_000) =>
      computeQuote(
        input({
          products: [pasta, riso, zucca],
          observations: [observation(pasta, 120), observation(riso, 250, { sourceType: "provider", indicative: true }), observation(zucca, 300)],
          recipes: [recipe(names.map((n) => (n === "sale" ? line(n, n, null, null) : line(n, n, "400", "g"))))],
          budget: { amountCents, mode: "total", basis: "missing_purchase", strict: true },
        }),
      );
    const all = run(["pasta", "riso", "zucca", "guanciale", "sale"]);
    const m = all.costs.missingPurchase;
    expect(m).toMatchObject({ totalCents: null, estimatedTotalCents: null, knownSubtotalCents: 120, eligibleSubtotalCents: 120, estimatedSubtotalCents: 670 });
    expect(costGaps(m)).toEqual({ prices: 1, toConfirm: 1 });
    expect(all.budget!.status).toBe("unknown");
    // 670 is over 5 €, but only 1,20 € of it is certain.
    expect(run(["pasta", "riso", "zucca", "guanciale", "sale"], 500).budget!.status).toBe("unknown");
    expect(run(["pasta", "riso", "zucca", "guanciale", "sale"], 100).budget!.status).toBe("over");
    // Only indicative prices, one missing: the certain part stays 0, the estimated one does not.
    expect(run(["riso", "guanciale"]).costs.missingPurchase).toMatchObject({ estimatedTotalCents: null, knownSubtotalCents: 0, estimatedSubtotalCents: 250 });
    // Nothing missing, and only certain prices.
    expect(run(["riso", "pasta"]).costs.missingPurchase).toMatchObject({ estimatedTotalCents: 370, estimatedSubtotalCents: 370, knownSubtotalCents: 120 });
    expect(run(["pasta"]).costs.missingPurchase).toMatchObject({ totalCents: 120, estimatedSubtotalCents: 120 });
  });

  it("a price from an indicative source is an estimate: it never proves a budget, not even a large one", () => {
    const riso = product("riso", { value: "1", unit: "kg" });
    const run = (extra: Partial<Parameters<typeof input>[0]>) =>
      computeQuote(
        input({
          products: [riso],
          observations: [observation(riso, 250, { sourceType: "provider", indicative: true })],
          recipes: [recipe([line("riso", "riso", "800", "g")])],
          budget: { amountCents: 100_000, mode: "total", basis: "missing_purchase", strict: true },
          ...extra,
        }),
      );
    const res = run({});
    for (const m of [res.costs.missingPurchase, res.costs.fullPurchase]) {
      expect(m).toMatchObject({ totalCents: null, estimatedTotalCents: 250, knownSubtotalCents: 0, quality: "estimated" });
    }
    expect(res.costs.consumption).toMatchObject({ totalCents: null, estimatedTotalCents: 200, quality: "estimated" });
    expect(res.budget).toMatchObject({ status: "unknown", reason: "Alcuni prezzi sono indicativi: non provano il budget." });
    // It is the source that is uncertain, not the weight of the package.
    expect(res.purchaseLines[0]).toMatchObject({ costCents: null, estimatedCostCents: 250, variableWeight: false, indicativeSource: true });
    expect(res.requirements[0]!.consumptionIndicative).toBe(true);
    // Nor does it prove that the budget is exceeded.
    expect(run({ budget: { amountCents: 100, mode: "total", basis: "missing_purchase", strict: true } }).budget!.status).toBe("unknown");
    // A price that is certain wins over it, even when dearer.
    const mine = product("riso", { value: "1", unit: "kg" });
    const both = run({ products: [riso, mine], observations: [observation(riso, 250, { indicative: true }), observation(mine, 300, { sourceType: "manual" })] });
    expect(both.budget!.status).toBe("within");
    expect(both.purchaseLines[0]).toMatchObject({ productId: mine.productId, costCents: 300 });
    expect(both.purchaseLines[0]).not.toHaveProperty("indicativeSource");
  });

  it("unavailable products are not chosen; sold out everywhere is unresolved", () => {
    const a = product("x", { value: "1", unit: "piece" });
    const b = product("x", { value: "1", unit: "piece" });
    const res = computeQuote(
      input({ products: [a, b], observations: [observation(a, 100, { availability: "unavailable" }), observation(b, 300)], recipes: [recipe([line("x", "x", "1", "piece")])] }),
    );
    expect(res.costs.fullPurchase.totalCents).toBe(300);
    const none = computeQuote(input({ products: [a], observations: [observation(a, 100, { availability: "unavailable" })], recipes: [recipe([line("x", "x", "1", "piece")])] }));
    expect(none.costs.fullPurchase.unresolved[0]!.reason).toBe("unavailable");
  });

  it("a product override among compatible products is honoured", () => {
    const cheap = product("x", { value: "1", unit: "piece" }, { productId: "cheap" });
    const fav = product("x", { value: "1", unit: "piece" }, { productId: "fav" });
    const res = computeQuote(
      input({
        products: [cheap, fav],
        observations: [observation(cheap, 100), observation(fav, 180)],
        recipes: [recipe([line("x", "x", "1", "piece")])],
        productOverrides: { "ing:x:count": "fav" },
      }),
    );
    expect(res.costs.fullPurchase.totalCents).toBe(180);
  });

  it("two requirements sharing one SKU are rounded once and their shares add up", () => {
    const milk = product("latte", { value: "1", unit: "l" }, { productId: "milk" });
    const lines = [
      line("latte", "latte", "600", "ml", { position: 1 }),
      line("latte o panna", "latte", "600", "ml", { position: 2, acceptedIngredientIds: ["latte", "panna"] }),
    ];
    const res = computeQuote(input({ products: [milk], observations: [observation(milk, 139)], recipes: [recipe(lines)] }));
    const full = res.purchaseLines.filter((l) => l.metric === "full_purchase");
    expect(full).toHaveLength(1);
    expect(full[0]!.packages).toBe(2);
    expect(full[0]!.shares.reduce((s, x) => s + x.cents, 0)).toBe(278);
    expect(res.costs.fullPurchase.totalCents).toBe(278);
  });

  it("budget per person is converted once; budget zero is allowed with confirmed stock (AC-22)", () => {
    const a = fixtureA();
    const perPerson = computeQuote(
      input({
        products: a.products,
        observations: a.observations,
        recipes: [recipe(a.lines)],
        budget: { amountCents: 535, mode: "per_person", basis: "full_purchase", strict: true },
        people: 2,
      }),
    );
    expect(perPerson.budget!.totalBudgetCents).toBe(1070);
    expect(perPerson.budget!.status).toBe("within");
    const zero = computeQuote(
      input({
        products: a.products,
        observations: a.observations,
        recipes: [recipe(a.lines)],
        budget: { amountCents: 0, mode: "total", basis: "missing_purchase", strict: true },
        confirmations: a.lines.map((l) => confirm(`ing:${l.ingredientId}:${l.unit === "piece" ? "count" : "mass"}`, l.quantityMin)),
      }),
    );
    expect(zero.costs.missingPurchase.totalCents).toBe(0);
    expect(zero.budget!.status).toBe("within");
    const noPeople = computeQuote(input({ recipes: [recipe(a.lines)], budget: { amountCents: 500, mode: "per_person", basis: "missing_purchase", strict: true } }));
    expect(noPeople.budget!.status).toBe("unknown");
  });
});

describe("rounding (spec §12.10, AC-23)", () => {
  it("rows always sum to the total rounded once, half up", () => {
    const rows = [new D("33.333333"), new D("33.333333"), new D("33.333334")];
    const { total, rows: out } = roundAndDistribute(rows);
    expect(total).toBe(100);
    expect(out.reduce((s, x) => s + x, 0)).toBe(100);
    expect(roundAndDistribute([new D("0.5")]).total).toBe(1);
    expect(distributeCents([new D("1.4"), new D("1.6")], 3)).toEqual([1, 2]);
  });

  it("never accepts negative amounts", () => {
    expect(() => distributeCents([new D(-1)], 0)).toThrow();
  });
});

describe("time", () => {
  it("a date-only observation ages from the start of that day in Rome", () => {
    expect(zonedStartOfDay("2026-12-16").toISOString()).toBe("2026-12-15T23:00:00.000Z");
    expect(zonedStartOfDay("2026-07-01").toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(zonedDate(new Date("2026-12-15T23:30:00Z"))).toBe("2026-12-16");
  });

  it("converts between dimensions only with a registered conversion", () => {
    expect(convertBase(new D(2), "count", "mass", ["zucchina"], [])).toBeNull();
    const conv = [{ ingredientId: "zucchina", fromUnit: "piece" as const, fromUnitText: null, toUnit: "g" as const, factor: "200", provenance: "t" }];
    expect(convertBase(new D(2), "count", "mass", ["zucchina"], conv)!.toString()).toBe("400");
    expect(convertBase(new D(400), "mass", "count", ["zucchina"], conv)!.toString()).toBe("2");
  });
});

describe("determinism", () => {
  it("the same snapshot gives the same result", () => {
    const a = fixtureA();
    const i = input({ products: a.products, observations: a.observations, recipes: [recipe(a.lines)], now: NOW });
    expect(computeQuote(JSON.parse(JSON.stringify(i)))).toEqual(computeQuote(JSON.parse(JSON.stringify(i))));
  });
});

describe("the same revision in several meals (docs/algoritmi/spesa.md A.2)", () => {
  it("counts the scale once per meal, so a confirmation for one meal stops applying to two", () => {
    const qb = [line("sale", "sale", null, null, { lineId: "l-sale", baseDimension: "mass" })];
    const meal = () => recipe(qb, "1", { recipeVersionId: "rv-same" });
    const ok = confirm("ing:sale:mass", null, "sufficient", "1");
    const one = computeQuote(input({ recipes: [meal()], confirmations: [ok] }));
    expect(req(one, "sale").scale).toBe("1");
    expect(req(one, "sale").confirmation).toEqual({ kind: "sufficient", valid: true });

    const two = computeQuote(input({ recipes: [meal(), meal()], confirmations: [ok] }));
    expect(req(two, "sale").scale).toBe("2");
    expect(req(two, "sale").lineIds).toEqual(["l-sale", "l-sale"]);
    expect(req(two, "sale").confirmation).toEqual({ kind: "sufficient", valid: false });
    expect(req(two, "sale").status).toBe("to_confirm");
  });
});

describe("requirements in the food's base dimension (docs/algoritmi/spesa.md A.3)", () => {
  // Aglio is counted in heads; a clove is 5 g and a tenth of a head (synthetic estimates).
  const conversions = [
    { ingredientId: "aglio", fromUnit: null, fromUnitText: "spicchio", toUnit: "g" as const, factor: "5", provenance: "stima: spicchio ≈ 5 g" },
    { ingredientId: "aglio", fromUnit: null, fromUnitText: "spicchio", toUnit: "piece" as const, factor: "0.1", provenance: "stima: testa ≈ 10 spicchi" },
  ];
  const grams = line("aglio", "aglio", "10", "g", { lineId: "l-g", position: 1, baseDimension: "count" });
  const cloves = line("aglio", "aglio", "2", null, { lineId: "l-spicchi", position: 2, baseDimension: "count", unitText: "spicchio" });

  it("«aglio 10 g» and «2 spicchi» make one requirement in heads, priced with one store", () => {
    const head = product("aglio", { value: "1", unit: "piece" }, { productId: "p-testa" });
    const res = computeQuote(input({ products: [head], observations: [observation(head, 60)], recipes: [recipe([grams, cloves])], conversions }));
    expect(res.requirements.map((r) => r.requirementId)).toEqual(["ing:aglio:count"]);
    expect(req(res, "aglio").required).toBe("0.4");
    expect(req(res, "aglio").lineIds).toEqual(["l-g", "l-spicchi"]);
    expect(res.costs.fullPurchase.coverage).toBe("complete");
    expect(res.costs.fullPurchase.totalCents).toBe(60);
    expect(res.purchaseLines.find((l) => l.metric === "full_purchase")!.packages).toBe(1);
  });

  it("a product sold by weight covers a need in heads through the clove", () => {
    const net = product("aglio", { value: "250", unit: "g" }, { productId: "p-rete" });
    const res = computeQuote(input({ products: [net], observations: [observation(net, 150)], recipes: [recipe([grams, cloves])], conversions }));
    expect(res.costs.fullPurchase.totalCents).toBe(150);
    expect(convertBase(new D("0.4"), "count", "mass", ["aglio"], conversions)!.toString()).toBe("20");
    expect(convertBase(new D("20"), "mass", "count", ["aglio"], conversions)!.toString()).toBe("0.4");
  });

  it("without a path to the food's dimension the line keeps its own, as before", () => {
    const res = computeQuote(input({ recipes: [recipe([grams])], conversions: [conversions[1]!] }));
    expect(res.requirements.map((r) => r.requirementId)).toEqual(["ing:aglio:mass"]);
    expect(req(res, "aglio").required).toBe("10");
  });
});

describe("«una confezione basta» and leftovers (docs/algoritmi/spesa.md A.8)", () => {
  const sale = product("sale", { value: "1", unit: "kg" }, { productId: "p-sale" });
  const qb = line("sale", "sale", null, null, { lineId: "l-qb", position: 1, baseDimension: "mass" });
  const onePackage = confirm("ing:sale:mass", null, "one_package");

  it("the leftover of one package for an unknown need is unknown, not zero", () => {
    const res = computeQuote(input({ products: [sale], observations: [observation(sale, 50)], recipes: [recipe([qb])], confirmations: [onePackage] }));
    for (const l of res.purchaseLines) {
      expect(l.packages).toBe(1);
      expect(l.leftover).toBeNull();
    }
  });

  it("in a group with a known need, the package is not counted as need: no extra package", () => {
    const known = line("sale o sale grosso", "sale", "800", "g", { lineId: "l-800", position: 2, acceptedIngredientIds: ["sale", "sale-grosso"] });
    const res = computeQuote(input({ products: [sale], observations: [observation(sale, 50)], recipes: [recipe([qb, known])], confirmations: [onePackage] }));
    const full = res.purchaseLines.filter((l) => l.metric === "full_purchase");
    expect(full).toHaveLength(1);
    expect(full[0]!.requirementIds).toEqual(["ing:sale:mass", "ing:sale+sale-grosso:mass"]);
    expect(full[0]!.packages).toBe(1);
    expect(full[0]!.needed).toEqual({ value: "800", unit: "g" });
    expect(full[0]!.leftover).toBeNull();
    expect(res.costs.fullPurchase.totalCents).toBe(50);
    // The known need pays for what it uses; the rest of the package goes to the unknown one.
    expect(full[0]!.shares).toEqual([
      { requirementId: "ing:sale:mass", cents: 10 },
      { requirementId: "ing:sale+sale-grosso:mass", cents: 40 },
    ]);
  });
});

describe("review of the A.10 fixes", () => {
  it("«una confezione basta» keeps something: one more package when the known needs fill them exactly", () => {
    const sale = product("sale", { value: "1", unit: "kg" }, { productId: "p-sale" });
    const qb = line("sale", "sale", null, null, { lineId: "l-qb", position: 1, baseDimension: "mass" });
    const kilo = line("sale o sale grosso", "sale", "1000", "g", { lineId: "l-kg", position: 2, acceptedIngredientIds: ["sale", "sale-grosso"] });
    const res = computeQuote(
      input({ products: [sale], observations: [observation(sale, 50)], recipes: [recipe([qb, kilo])], confirmations: [confirm("ing:sale:mass", null, "one_package")] }),
    );
    const full = res.purchaseLines.find((l) => l.metric === "full_purchase")!;
    expect(full.packages).toBe(2);
    expect(full.leftover).toBeNull();
    expect(full.shares).toEqual([
      { requirementId: "ing:sale:mass", cents: 50 },
      { requirementId: "ing:sale+sale-grosso:mass", cents: 50 },
    ]);
  });

  it("a loose product gives the unknown need one selling unit, as on its own", () => {
    const loose = product("sale", { value: "1", unit: "kg" }, { productId: "p-sfuso", increment: { value: "1", unit: "g" } });
    const qb = line("sale", "sale", null, null, { lineId: "l-qb", position: 1, baseDimension: "mass" });
    const known = line("sale o sale grosso", "sale", "300", "g", { lineId: "l-300", position: 2, acceptedIngredientIds: ["sale", "sale-grosso"] });
    const res = computeQuote(
      input({ products: [loose], observations: [observation(loose, 100)], recipes: [recipe([qb, known])], confirmations: [confirm("ing:sale:mass", null, "one_package")] }),
    );
    const full = res.purchaseLines.find((l) => l.metric === "full_purchase")!;
    expect(full.purchased).toEqual({ value: "1300", unit: "g" });
    expect(full.shares).toEqual([
      { requirementId: "ing:sale:mass", cents: 100 },
      { requirementId: "ing:sale+sale-grosso:mass", cents: 30 },
    ]);
  });

  it("there and back through two words give the same quantity", () => {
    const conversions = [
      { ingredientId: "aglio", fromUnit: null, fromUnitText: "spicchio", toUnit: "g" as const, factor: "5", provenance: "t" },
      { ingredientId: "aglio", fromUnit: null, fromUnitText: "foglia", toUnit: "g" as const, factor: "1", provenance: "t" },
      { ingredientId: "aglio", fromUnit: null, fromUnitText: "foglia", toUnit: "piece" as const, factor: "0.5", provenance: "t" },
      { ingredientId: "aglio", fromUnit: null, fromUnitText: "spicchio", toUnit: "piece" as const, factor: "0.1", provenance: "t" },
    ];
    const heads = convertBase(new D(100), "mass", "count", ["aglio"], conversions)!;
    expect(convertBase(heads, "count", "mass", ["aglio"], conversions)!.toString()).toBe("100");
  });
});

describe("the pantry after the meals before the shopping (spesa.md §4.4)", () => {
  const pasta = (grams: string, scale = "1") => recipe([line("pasta", "pasta", grams, "g")], scale);
  const ctx = { now: NOW, conversions: [], excludedIngredients: [] };

  it("each meal takes its part, the oldest lot first, and the next finds what is left", () => {
    const lots = [lot("pasta", { value: "300", unit: "g" }, { lotId: "old" }), lot("pasta", { value: "0.5", unit: "kg" }, { lotId: "new", createdAt: "2026-12-10T10:00:00.000Z" })];
    const out = commitPantry({ ...ctx, lots }, [
      { mealId: "wed", recipe: pasta("100", "2") },
      { mealId: "thu", recipe: pasta("200") },
    ]);
    expect(out.reserved).toEqual([
      { mealId: "wed", lotId: "old", ingredientId: "pasta", quantity: { value: "200", unit: "g" } },
      { mealId: "thu", lotId: "old", ingredientId: "pasta", quantity: { value: "100", unit: "g" } },
      { mealId: "thu", lotId: "new", ingredientId: "pasta", quantity: { value: "100", unit: "g" } },
    ]);
    expect(out.lots).toEqual([{ ...lots[1], quantity: { value: "400", unit: "g" } }]);
    expect(lots[0]!.quantity).toEqual({ value: "300", unit: "g" });
  });

  it("what is set aside is not for them, and stays in the pantry", () => {
    const lots = [lot("pasta", { value: "500", unit: "g" }, { lotId: "both" }), lot("pasta", { value: "400", unit: "g" }, { lotId: "bought", createdAt: "2026-12-10T10:00:00.000Z" })];
    const aside = new Map([["both", { value: "0.4", unit: "kg" as const }], ["bought", { value: "400", unit: "g" as const }]]);
    const out = commitPantry({ ...ctx, lots, aside }, [{ mealId: "wed", recipe: pasta("200") }]);
    expect(out.reserved.map((r) => [r.lotId, r.quantity.value])).toEqual([["both", "100"]]);
    expect(out.lots).toEqual([{ ...lots[0], quantity: { value: "400", unit: "g" } }, lots[1]]);
  });

  it("never takes more than there is, and leaves alone what has no amount or is past its date", () => {
    const lots = [
      lot("pasta", { value: "50", unit: "g" }),
      lot("sale", null),
      lot("sale", { value: "10", unit: "g" }),
      lot("riso", { value: "100", unit: "g" }, { expiresOn: "2026-12-01" }),
    ];
    const dish = recipe([line("pasta", "pasta", "200", "g"), line("sale", "sale", null, null), line("riso", "riso", "80", "g")]);
    const out = commitPantry({ ...ctx, lots }, [{ mealId: "wed", recipe: dish }]);
    expect(out.reserved.map((r) => [r.ingredientId, r.quantity.value])).toEqual([["pasta", "50"]]);
    expect(out.lots).toEqual(lots.slice(1));
  });
});
