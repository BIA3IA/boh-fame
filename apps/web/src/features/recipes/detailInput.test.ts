import { RecipeInput, type RecipeDetail } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { withTags } from "./detailInput.ts";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = { id: ID(9), revision: 2, createdAt: "2026-12-18T10:00:00.000Z" };

const recipe: RecipeDetail = {
  id: ID(1),
  slug: "frittata",
  title: "Frittata di prova",
  description: null,
  visibility: "private",
  status: "ready",
  isOwn: true,
  isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Le tue ricette", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: [],
  difficulty: "unknown",
  times: { prepMinutes: 5, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  ingredientCount: 2,
  dietary: null,
  version: 3,
  currentVersion: version,
  shownVersion: version,
  versions: [version],
  occasions: [],
  attributes: [],
  ingredients: [
    {
      id: ID(2), position: 0, rawText: "4 uova", section: null, name: "uova", ingredient: { id: ID(5), name: "uova" }, resolutionStatus: "confirmed",
      quantityKind: "exact", quantityMin: "4", quantityMax: "4", unit: "piece", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear", review: null,
    },
    {
      id: ID(3), position: 1, rawText: "sale q.b.", section: "Per finire", name: "sale", ingredient: { id: ID(6), name: "sale" }, resolutionStatus: "inferred",
      quantityKind: "to_taste", quantityMin: null, quantityMax: null, unit: null, unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "to_taste", review: null,
    },
  ],
  steps: [{ id: ID(4), position: 0, section: null, text: "Cuocete 10 minuti.", timerSeconds: 600 }],
  capabilities: { canScale: true, canShowInstructions: true, canShowImage: true, canEdit: true, canEstimateCost: true },
};

describe("a new revision that changes only the tags", () => {
  it("is a valid body that keeps lines, sections, step timers and confirmed choices", () => {
    const input = withTags(recipe, { difficulty: "easy", categories: ["secondi"], occasions: ["tutti_i_giorni"], attributes: ["vegetariano"] });
    expect(RecipeInput.safeParse(input).success).toBe(true);
    expect(input).toMatchObject({ difficulty: "easy", categories: ["secondi"], occasions: ["tutti_i_giorni"], attributes: ["vegetariano"], times: recipe.times });
    expect(input.ingredients.map((l) => [l.name, l.section, l.ingredientId, l.quantityMin])).toEqual([
      ["uova", null, ID(5), "4"],
      ["sale", "Per finire", null, null],
    ]);
    expect(input.steps).toEqual([{ section: null, text: "Cuocete 10 minuti.", timerSeconds: 600 }]);
  });
});
