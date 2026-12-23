import type { Me, RecipeDetail } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RECIPE = id(1);
const versionRef = { id: id(2), revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const ME: Me = {
  principalId: id(5),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  personalVoice: false,
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
// A yield in grams: the field's smallest step is 50 g.
const recipe = {
  id: RECIPE,
  slug: "pane",
  title: "Pane",
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "own", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["pane_lievitati"],
  difficulty: "easy",
  times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  yield: { raw: "500 g", kind: "weight", value: "500" },
  version: 0,
  currentVersion: versionRef,
  shownVersion: versionRef,
  versions: [versionRef],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: [],
  dietary: null,
  capabilities: { canEdit: false, canScale: true, canShowInstructions: true, canShowImage: false, canEstimateCost: false },
} as unknown as RecipeDetail;

function renderPage() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me")) return json(ME);
      if (url.includes(`/recipes/${RECIPE}`)) return json(recipe);
      if (url.includes("/sales-contexts")) return json({ items: [] });
      if (url.endsWith("/shopping-lists") || url.endsWith("/pantries") || url.endsWith("/houses")) return json([]);
      return json({}, 404);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [`/ricette/${RECIPE}/pane`] })} />
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("the servings field on the recipe page", { timeout: 20_000 }, () => {
  it("lets you clear it and type a new number, and applies it on Enter or when you leave it", async () => {
    renderPage();
    // The recipe page is a lazy chunk: on a busy machine it takes more than the default 1 s.
    const field = await screen.findByRole("textbox", { name: "Quanti grammi?" }, { timeout: 8000 });
    expect(field).toHaveValue("500");
    await userEvent.clear(field);
    // Empty while typing: not snapped back to the 50 g minimum.
    expect(field).toHaveValue("");
    await userEvent.type(field, "3");
    expect(field).toHaveValue("3");
    await userEvent.type(field, "00{Enter}");
    expect(field).toHaveValue("300");
    expect(await screen.findByText(/Dosi adattate da 500 g a 300 g/)).toBeInTheDocument();

    // Too small, applied when leaving the field: the smallest step.
    await userEvent.clear(field);
    await userEvent.type(field, "7");
    await userEvent.tab();
    expect(field).toHaveValue("50");

    // Left empty: back to the value in use.
    await userEvent.clear(field);
    await userEvent.tab();
    expect(field).toHaveValue("50");
  });
});
