import { CATEGORY_REQUIRED_MESSAGE, type RecipeDetail } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TagEditor } from "./RecipeDetailPage.tsx";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = { id: ID(9), revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const recipe = (sourceKey: string): RecipeDetail => ({
  id: ID(1),
  slug: "pasta",
  title: "Pasta di prova",
  description: null,
  visibility: sourceKey === "own" ? "private" : "public",
  status: "ready",
  isOwn: true,
  isFavorite: false,
  attribution: { sourceKey, sourceName: sourceKey === "own" ? "Le tue ricette" : "GialloZafferano", author: null, url: sourceKey === "own" ? null : "https://ricette.giallozafferano.it/Pasta.html" },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "unknown",
  times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  ingredientCount: 1,
  dietary: null,
  version: 1,
  currentVersion: version,
  shownVersion: version,
  versions: [version],
  occasions: [],
  attributes: [],
  ingredients: [
    {
      id: ID(2), position: 0, rawText: "200 g di pasta", section: null, name: "pasta", ingredient: null, resolutionStatus: "unresolved",
      quantityKind: "exact", quantityMin: "200", quantityMax: "200", unit: "g", unitText: null, preparationNote: null, optional: false, alternativeGroup: null, scaling: "linear", review: null,
    },
  ],
  steps: [{ id: ID(3), position: 0, section: null, text: "Cuocete.", timerSeconds: null }],
  capabilities: { canScale: true, canShowInstructions: true, canShowImage: true, canEdit: true, canEstimateCost: true },
});

function renderEditor(r: RecipeDetail) {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify(r), { status: 200 });
    }),
  );
  const onDone = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TagEditor id="tags" r={r} onDone={onDone} />
    </QueryClientProvider>,
  );
  return { sent, onDone };
}

afterEach(() => vi.unstubAllGlobals());

describe("«Modifica i tag» on the recipe page", () => {
  it("keeps a category on an import: asks for one instead of saving without (docs/algoritmi/import.md §6.2)", async () => {
    const { sent, onDone } = renderEditor(recipe("giallozafferano"));
    expect(screen.getByRole("group", { name: "Categoria, obbligatoria" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Primi/ }));
    await userEvent.click(screen.getByRole("button", { name: "Salva i tag" }));
    expect(screen.getByRole("alert")).toHaveTextContent(CATEGORY_REQUIRED_MESSAGE);
    expect(sent).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Dolci" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Salva i tag" }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect((sent[0] as { recipe: { categories: string[] } }).recipe.categories).toEqual(["dolci"]);
  });

  it("lets a hand-written recipe go without one", async () => {
    const { sent, onDone } = renderEditor(recipe("own"));
    expect(screen.queryByText("obbligatoria")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Primi/ }));
    await userEvent.click(screen.getByRole("button", { name: "Salva i tag" }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect((sent[0] as { recipe: { categories: string[] } }).recipe.categories).toEqual([]);
  });
});
