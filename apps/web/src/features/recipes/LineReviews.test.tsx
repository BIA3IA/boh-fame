import type { IngredientLine, RecipeDetail } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LineReviews } from "./LineReviews.tsx";

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = { id: ID(9), revision: 1, createdAt: "2026-12-20T10:00:00.000Z" };
const line = (n: number, rawText: string, over: Partial<IngredientLine>): IngredientLine => ({
  id: ID(n), position: n, rawText, section: null, name: rawText, ingredient: null, resolutionStatus: "inferred",
  quantityKind: "unspecified", quantityMin: null, quantityMax: null, unit: null, unitText: null, preparationNote: null,
  optional: false, alternativeGroup: null, scaling: "linear", review: null, ...over,
});
const recipe = (ingredients: IngredientLine[]): RecipeDetail => ({
  id: ID(1), slug: "prova", title: "Prova", description: null, visibility: "private", status: "ready", isOwn: true, isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Le tue ricette", author: null, url: null },
  imageUrl: null, imageAlt: null, categories: ["primi"], difficulty: "unknown",
  times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" }, ingredientCount: ingredients.length, dietary: null, version: 1,
  currentVersion: version, shownVersion: version, versions: [version], occasions: [], attributes: [], ingredients, steps: [],
  capabilities: { canScale: true, canShowInstructions: true, canShowImage: true, canEdit: true, canEstimateCost: true },
});
const markedAt = "2026-12-21T03:30:00.000Z";

function renderReviews(r: RecipeDetail) {
  const sent: Array<{ url: string; method?: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LineReviews r={r} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe("LineReviews (alimenti.md §6.8)", () => {
  it("shows nothing when no line is marked", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <LineReviews r={recipe([line(2, "200 ml di latte", { ingredient: { id: ID(5), name: "latte" } })])} />
      </QueryClientProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("says what the line is and what it would be, and sends the choice for that line", async () => {
    const sent = renderReviews(
      recipe([
        line(2, "2 cucchiai di olio di arachidi", {
          ingredient: { id: ID(5), name: "olio di semi" },
          review: { current: { id: ID(5), name: "olio di semi" }, candidates: [{ id: ID(6), name: "olio di arachidi" }], markedAt },
        }),
      ]),
    );
    expect(screen.getByRole("heading", { name: "Una riga da rivedere" })).toBeInTheDocument();
    expect(screen.getByText("Abbinata a «olio di semi». Con l'elenco nuovo sarebbe «olio di arachidi».")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Usa olio di arachidi" }));
    expect(sent).toEqual([{ url: expect.stringContaining(`/recipes/${ID(1)}/lines/${ID(2)}/review`), method: "PUT", body: { ingredientId: ID(6) } }]);
  });

  it("keeps the ingredient, also when there is nothing to propose", async () => {
    const sent = renderReviews(
      recipe([
        line(2, "1 drussela", { ingredient: { id: ID(5), name: "drussela" }, review: { current: { id: ID(5), name: "drussela" }, candidates: [], markedAt } }),
        line(3, "panna", { ingredient: { id: ID(7), name: "panna da cucina" }, review: { current: { id: ID(7), name: "panna da cucina" }, candidates: [{ id: ID(8), name: "panna fresca" }, { id: ID(9), name: "panna da montare" }], markedAt } }),
        line(4, "1 zzz", { ingredient: null, review: { current: null, candidates: [], markedAt } }),
      ]),
    );
    expect(screen.getByRole("heading", { name: "3 righe da rivedere" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lasciala non riconosciuta" })).toBeInTheDocument();
    expect(screen.getByText("Abbinata a «drussela». Con l'elenco nuovo non la abbineremmo più da soli.")).toBeInTheDocument();
    expect(screen.getByText("Abbinata a «panna da cucina». Con l'elenco nuovo potrebbe essere «panna fresca» o «panna da montare».")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tieni drussela" }));
    expect(sent[0]).toMatchObject({ method: "PUT", body: { ingredientId: null } });
  });
});
