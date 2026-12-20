import type { RecipeSearchResponse, SearchResult } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const unauthorized = { error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function result(n: number, reasons: SearchResult["reasons"] = []): SearchResult {
  return {
    recipe: {
      id: id(n),
      slug: `ricetta-${n}`,
      title: `Ricetta ${n}`,
      description: null,
      visibility: "public",
      status: "ready",
      isOwn: false,
      isFavorite: false,
      attribution: { sourceKey: "manual", sourceName: "Prova", author: null, url: null },
      imageUrl: null,
      imageAlt: null,
      categories: ["primi"],
      difficulty: "easy",
      times: { prepMinutes: 10, cookMinutes: 10, restMinutes: null, activeMinutes: null, totalMinutes: 20, totalIsDerived: false },
      yield: { raw: "2 persone", kind: "people", value: "2" },
    },
    evaluation: {
      recipeId: id(n),
      recipeVersionId: id(100 + n),
      servings: 2,
      groups: 3,
      availableGroups: 0,
      extras: { extraMin: 3, extraMax: 3 },
      toConfirm: 0,
      estimate: null,
      budget: null,
      dataMode: null,
    },
    reasons,
    uncertainties: [],
  } as unknown as SearchResult;
}

function response(results: SearchResult[], newRound: boolean, strictCount = 5): RecipeSearchResponse {
  return { results, indicative: [], strictCount, indicativeCount: 0, candidateCount: strictCount, newRound, roundSize: strictCount, budgetUnavailable: false, mode: "pantry", dietaryExcludedCount: 0 };
}

/** The API double: the first page, then a page that starts a new round. */
function renderWith(pages: RecipeSearchResponse[]) {
  const bodies: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/meta")) return new Response(JSON.stringify(meta), { status: 200 });
      if (url.endsWith("/pantries") || url.endsWith("/me")) return new Response(JSON.stringify(unauthorized), { status: 401 });
      if (url.includes("/sales-contexts")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      if (url.endsWith("/recipe-search")) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify(pages[Math.min(bodies.length - 1, pages.length - 1)]), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/scegli"] })} />
    </QueryClientProvider>,
  );
  return bodies;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("/scegli never runs out", () => {
  it("past the last one a quiet line says the round starts again, and the buttons stay", async () => {
    const user = userEvent.setup();
    const taste = { kind: "taste" as const, text: "Ti era piaciuta", tone: "good" as const };
    const bodies = renderWith([response([result(1), result(2), result(3)], false), response([result(4), result(5, [taste]), result(1)], true)]);
    expect(await screen.findByRole("heading", { name: "Ricetta 1" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText(/ricominciamo il giro/)).toBeNull();

    await user.click(screen.getByRole("button", { name: /Altre idee/ }));
    expect(await screen.findByText("Le hai viste tutte: ricominciamo il giro.")).toBeInTheDocument();
    // What the page sent: the round so far, and the three on screen for the new round to skip.
    expect(bodies.at(-1)).toMatchObject({ exclude: [id(1), id(2), id(3)], onScreen: [id(1), id(2), id(3)] });
    // The personal reason is on its card; no dead end, no «Ricomincia».
    const card = screen.getByRole("listitem", { name: "Ricetta 5" });
    expect(within(card).getByRole("list", { name: "Perché te la proponiamo" })).toHaveTextContent("Ti era piaciuta");
    expect(screen.queryByRole("button", { name: "Ricomincia" })).toBeNull();
    expect(screen.getByRole("button", { name: "Non lo so, sorprendimi" })).toBeEnabled();

    // The page after a new round forgets the old round: only the new page is excluded.
    await user.click(screen.getByRole("button", { name: "Non lo so, sorprendimi" }));
    await vi.waitFor(() => expect(bodies.length).toBe(3));
    expect(bodies[2]).toMatchObject({ exclude: [id(4), id(5), id(1)], onScreen: [id(4), id(5), id(1)] });
    expect(bodies[2]!.shuffle).toMatchObject({ seed: expect.any(String) });
  });

  it("with no more recipes than a page, says they are the only ones", async () => {
    renderWith([response([result(1), result(2)], true, 2)]);
    expect(await screen.findByText("Sono le uniche compatibili con questi filtri.", undefined, { timeout: 5000 })).toBeInTheDocument();
  });
});

describe("/scegli for screen readers", () => {
  it("announces one short line with how many proposals, not the whole list", async () => {
    renderWith([{ ...response([result(1), result(2), result(3)], false), indicative: [result(4), result(5)], indicativeCount: 2 }]);
    const status = await screen.findByText("3 proposte, 2 forse vanno bene", undefined, { timeout: 5000 });
    expect(status).toHaveAttribute("role", "status");
    expect(screen.getByRole("heading", { name: "Ricetta 1" }).closest("[aria-live]")).toBeNull();
  });
});

describe("/scegli budget", () => {
  it("«0» is not a budget: the field says so and the old budget is not kept", async () => {
    const user = userEvent.setup();
    renderWith([response([result(1)], false)]);
    await user.click(await screen.findByRole("button", { name: /^Budget:/ }, { timeout: 5000 }));
    const field = screen.getByLabelText("Quanto vuoi spendere (€)");
    await user.type(field, "10");
    expect(screen.getByRole("button", { name: /^Budget: 10/ })).toBeInTheDocument();

    // From «10» to «0» without passing through an empty field (that path already cleared it).
    await user.type(field, "{Home}{Delete}");
    expect(field).toHaveValue("0");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Il budget deve essere più di 0 €/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Budget: nessun limite" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("bohfame.context") ?? "{}").budget ?? null).toBeNull();
  });
});
