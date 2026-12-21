import type { IngredientLineInput, RecipeDetail, RecipeInput } from "@boh/contracts";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { formRowTexts, json, renderUi, stubApi } from "../../test-utils.tsx";
import { fromDetail, RecipeForm } from "./RecipeFormPage.tsx";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PANNA = { id: id(50), name: "panna fresca" };

// Synthetic: sections, an alternative, and «panna» settled by hand.
const lines: IngredientLineInput[] = parseIngredientsText("200 g di pasta\nPer il sugo:\n200 ml di panna\noppure 200 ml di latte\nsale q.b.\nPer finire:\n1 limone (facoltativo)").map((l) => ({
  ...l,
  ingredientId: l.name === "panna" ? PANNA.id : null,
}));
const steps = parseStepsText("Cuocete la pasta.\nPer il sugo:\nScaldate la panna.\nUnite il sale.");
const version = { id: id(9), revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const recipe = {
  id: id(1), slug: "pasta", title: "Pasta di prova", description: "Una prova", visibility: "private", status: "ready", isOwn: true, isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Le tue ricette", author: null, url: null },
  imageUrl: null, imageAlt: null, categories: ["primi"], difficulty: "easy",
  times: { prepMinutes: 5, cookMinutes: 20, restMinutes: 0, activeMinutes: null, totalMinutes: 25, totalIsDerived: true },
  yield: { raw: "2 persone", kind: "servings", value: "2" }, ingredientCount: lines.length, dietary: null, version: 1,
  currentVersion: version, shownVersion: version, versions: [version], occasions: [], attributes: [],
  ingredients: lines.map(({ ingredientId, ...l }, i) => ({
    ...l, id: id(10 + i), position: i, review: null, ingredient: ingredientId ? PANNA : null, resolutionStatus: ingredientId ? "confirmed" : "unresolved",
  })),
  steps: steps.map((s, i) => ({ ...s, id: id(30 + i), position: i })),
  capabilities: { canScale: true, canShowInstructions: true, canShowImage: true, canEdit: true, canEstimateCost: true },
} as RecipeDetail;

function open() {
  stubApi({ "POST /ingredients/resolve": () => json({ items: [{ name: "panna", status: "unresolved", ingredient: null, candidates: [PANNA, { id: id(51), name: "panna da cucina" }] }] }) });
  const onSave = vi.fn(async (_: RecipeInput) => ({ id: "x", slug: "x" }));
  renderUi(<RecipeForm initial={fromDetail(recipe)} submitLabel="Salva" onSave={onSave} />);
  return async () => {
    await userEvent.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    return onSave.mock.calls.at(-1)![0];
  };
}

afterEach(() => vi.unstubAllGlobals());

it("an existing recipe opened and saved untouched stays the same", async () => {
  const saved = await open()();
  expect(saved.ingredients).toEqual(lines);
  expect(saved.steps).toEqual(steps);
  expect(saved.times).toEqual(recipe.times);
  expect(saved).toMatchObject({ title: recipe.title, description: recipe.description, difficulty: "easy", categories: ["primi"], yield: recipe.yield });
}, 15_000);

it("the ingredient chosen by hand follows its line when rows move, go and come back", async () => {
  const save = open();
  expect(formRowTexts("Ingredienti")[2]).toBe("200 ml di panna");
  await userEvent.click(screen.getByRole("button", { name: "Sposta su riga 3 degli ingredienti" }));
  await userEvent.click(screen.getByRole("button", { name: "Elimina riga 1 degli ingredienti" }));
  const chosen = (r: RecipeInput) => r.ingredients.filter((l) => l.ingredientId).map((l) => [l.name, l.ingredientId]);
  expect(chosen(await save())).toEqual([["panna", PANNA.id]]);
}, 15_000);

it("the ingredient chosen by hand survives removing and restoring its own row", async () => {
  const save = open();
  await userEvent.click(screen.getByRole("button", { name: "Elimina riga 3 degli ingredienti" }));
  await userEvent.click(screen.getByRole("button", { name: "Ripristina la riga eliminata" }));
  expect((await save()).ingredients.find((l) => l.name === "panna")).toMatchObject({ ingredientId: PANNA.id, section: "Per il sugo" });
}, 15_000);
