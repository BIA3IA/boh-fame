import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const unauthorized = { error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } };

function renderAt(path: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/meta")) return new Response(JSON.stringify(meta), { status: 200 });
      if (url.endsWith("/pantries") || url.endsWith("/me")) return new Response(JSON.stringify(unauthorized), { status: 401 });
      if (url.includes("/sales-contexts")) return new Response(JSON.stringify({ items: [] }), { status: 200 });
      return new Response("{}", { status: 404 });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("/scegli filters", () => {
  it("each filter shows its value and opens its own control, one at a time", async () => {
    const user = userEvent.setup();
    renderAt("/scegli");
    const time = await screen.findByRole("button", { name: "Tempo: quanto serve" }, { timeout: 5000 });
    expect(time).toHaveAttribute("aria-expanded", "false");
    await user.click(time);
    expect(time).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "30 min" }));
    const chosen = screen.getByRole("button", { name: "Tempo: entro 30 min" });

    // A click on a blank spot of the open panel keeps it open.
    await user.click(screen.getByRole("group", { name: /Tempo/ }));
    expect(chosen).toHaveAttribute("aria-expanded", "true");

    // Another filter closes the first one.
    const store = screen.getByRole("button", { name: "Negozio: nessuno" });
    await user.click(store);
    expect(store).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Tempo: entro 30 min" })).toHaveAttribute("aria-expanded", "false");

    // Escape closes it and gives the focus back to its button.
    await user.keyboard("{Escape}");
    expect(store).toHaveAttribute("aria-expanded", "false");
    expect(store).toHaveFocus();
  });

  it("a guest's pantry says an account is needed", async () => {
    const user = userEvent.setup();
    renderAt("/scegli");
    await user.click(await screen.findByRole("button", { name: "Dispensa: con un account" }, { timeout: 5000 }));
    expect(screen.getByText(/serve un account/)).toBeInTheDocument();
  });

  it("?filtro=budget (the home's «Ho un budget») opens the budget, ready to type", async () => {
    renderAt("/scegli?filtro=budget");
    expect(await screen.findByRole("button", { name: "Budget: nessun limite" }, { timeout: 5000 })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Quanto vuoi spendere (€)")).toHaveFocus();
  });
});
