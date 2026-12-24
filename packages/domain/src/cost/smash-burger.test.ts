import type { Unit } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import conversionsJson from "../../../db/seed-data/unit-conversions.json" with { type: "json" };
import seedJson from "../../../db/seed-data/ingredients.json" with { type: "json" };
import { parseIngredientLine } from "../ingredient-line.ts";
import { buildMatcherIndex, type CatalogIngredient, matchLine } from "../matching/matcher.ts";
import { defaultScaling } from "../recipe-text.ts";
import { computeQuote, costGaps, type EngineConversion } from "./engine.ts";
import { input, line, observation, product, recipe } from "./fixtures.ts";

/**
 * The smash burger for 2 of the owner's report of 24/12/2026: «Almeno 3,99 € · mancano 2 prezzi
 * su 9 · 6 ingredienti da confermare». The lines go through the reader and the matcher on the seed
 * catalogue and its conversions, as on the site; the products and prices are made up, one per
 * food, so every price is there and only what the person can settle is left.
 */

interface SeedFood { key: string; name: string; dimension: "mass" | "volume" | "count"; aliases: string[]; plurals?: string[]; plural?: string; parent?: string; varieties?: string[]; allergens?: string[]; mayContain?: string[] }
interface SeedConversion { ingredient: string; from: string; to: Unit; factor: string; provenance: string; size?: string }
const seed = seedJson as SeedFood[];
const index = buildMatcherIndex({
  ingredients: seed.map((f) => ({
    id: f.key, name: f.name, plural: f.plural ?? null, parentId: f.parent ?? null, varieties: f.varieties ?? null,
    allergens: (f.allergens ?? null) as CatalogIngredient["allergens"], mayContain: (f.mayContain ?? []) as CatalogIngredient["mayContain"],
  })),
  aliases: seed.flatMap((f) => [...f.aliases, ...(f.plurals ?? [])].map((alias) => ({ alias: alias.toLowerCase(), ingredientId: f.key }))),
});
const UNITS = new Set(["g", "kg", "ml", "l", "piece"]);
const conversions: EngineConversion[] = (conversionsJson as SeedConversion[])
  .filter((c) => !c.size)
  .map((c) => ({
    ingredientId: c.ingredient,
    fromUnit: UNITS.has(c.from) ? (c.from as Unit) : null,
    fromUnitText: UNITS.has(c.from) ? null : c.from,
    toUnit: c.to,
    factor: c.factor,
    provenance: c.provenance,
  }));

const TEXT = [
  "300 g di macinato di manzo",
  "100 g di macinato di maiale",
  "pepe nero q.b.",
  "2 panini per hamburger",
  "Cheddar 4 fette",
  "Insalata 2 foglie",
  "Cetriolini sottaceto q.b.",
  "Maionese q.b.",
  "Ketchup q.b.",
];

function quote(options: { withoutNewData?: boolean } = {}) {
  const lines = TEXT.map((text) => {
    const parsed = parseIngredientLine(text);
    const item = matchLine(index, parsed).items[0]!;
    const id = options.withoutNewData && item.ingredientId === "cheddar" ? null : item.ingredientId;
    const food = seed.find((f) => f.key === id);
    return line(item.name, id, parsed.quantityMax, parsed.unit, {
      unitText: parsed.unitText,
      quantityKind: parsed.quantityKind,
      quantityMin: parsed.quantityMin,
      scaling: defaultScaling(parsed.quantityKind),
      baseDimension: food?.dimension ?? null,
    });
  });
  const ids = [...new Set(lines.flatMap((l) => (l.ingredientId ? [l.ingredientId] : [])))];
  const products = ids.map((id) => {
    const dim = seed.find((f) => f.key === id)!.dimension;
    return product(id, dim === "count" ? { value: "4", unit: "piece" } : dim === "volume" ? { value: "500", unit: "ml" } : { value: "200", unit: "g" });
  });
  const known = options.withoutNewData
    ? conversions.filter((c) => !(c.fromUnitText === "fetta" && /formaggio/.test(c.provenance)) && !(c.ingredientId === "insalata-lattuga" && c.fromUnitText === "foglia"))
    : conversions;
  return { lines, result: computeQuote(input({ recipes: [recipe(lines)], products, observations: products.map((p) => observation(p, 250)), conversions: known })) };
}

describe("the smash burger of 24/12/2026", () => {
  it("every line finds its food, cheddar too", () => {
    const { lines } = quote();
    expect(lines.map((l) => l.ingredientId)).toEqual([
      "macinato-manzo", "macinato-maiale", "pepe-nero", "pane-hamburger", "cheddar", "insalata-lattuga", "cetriolini", "maionese", "ketchup",
    ]);
  });

  it("without cheddar and the slice and leaf weights it had 6 to confirm, as on the site", () => {
    const { result } = quote({ withoutNewData: true });
    expect(costGaps(result.costs.fullPurchase)).toEqual({ prices: 0, toConfirm: 6 });
  });

  it("now the slices and the leaves are weighed, as an estimate, and only the four «q.b.» are left", () => {
    const { result } = quote();
    expect(costGaps(result.costs.fullPurchase)).toEqual({ prices: 0, toConfirm: 4 });
    const byName = (name: string) => result.requirements.find((r) => r.ingredient?.id === name)!;
    expect(byName("cheddar")).toMatchObject({ required: "80", baseUnit: "g", hasUnknownPart: false });
    // 2 leaves of 15 g of a 300 g head.
    expect(byName("insalata-lattuga")).toMatchObject({ required: "0.1", baseUnit: "piece", hasUnknownPart: false });
    expect(byName("cheddar").assumptions).toEqual([expect.stringContaining("fetta convertito con stima editoriale (1 fetta di formaggio confezionato ≈ 20 g)")]);
    const left = result.costs.fullPurchase.unresolved.map((u) => [result.requirements.find((r) => r.requirementId === u.requirementId)!.ingredient!.id, u.reason]);
    expect(left).toEqual([
      ["pepe-nero", "quantity_unknown"],
      ["cetriolini", "quantity_unknown"],
      ["maionese", "quantity_unknown"],
      ["ketchup", "quantity_unknown"],
    ]);
  });
});
