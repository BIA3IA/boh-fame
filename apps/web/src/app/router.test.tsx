import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "./router.tsx";

function renderAt(path: string, meta = { name: "Boh, fame.", demoMode: true, engineVersion: "0", apiVersion: "v1", auth: { enabled: false, name: "PocketID" } }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/meta")) return new Response(JSON.stringify(meta), { status: 200 });
      if (url.endsWith("/pantries") || url.endsWith("/me"))
        return new Response(JSON.stringify({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }), { status: 401 });
      return new Response("{}", { status: 404 });
    }),
  );
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("routing (AC-02)", () => {
  it("renders the home with the main action and the presets", async () => {
    renderAt("/");
    expect(await screen.findByRole("heading", { level: 1, name: /Hai fame/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Troviamo qualcosa" })).toHaveAttribute("href", "/scegli");
    for (const preset of ["Ho solo questo", "Ho un budget", "Zero sbatti", "Ho voglia di…", "Decidiamo insieme", "Ruota della fortuna"]) {
      expect(screen.getByText(preset)).toBeInTheDocument();
    }
  });

  it("shows a 404 page for unknown routes, inside the shell", async () => {
    renderAt("/questa-non-esiste");
    expect(await screen.findByRole("heading", { name: "Pagina non trovata" })).toBeInTheDocument();
    expect(screen.getAllByRole("navigation", { name: /Principale/ }).length).toBeGreaterThan(0);
  });

  it("deep-links directly into a nested route", async () => {
    renderAt("/dispense");
    expect(await screen.findByRole("heading", { name: "Le tue dispense" })).toBeInTheDocument();
    // Without an account the pantries are behind the sign-in panel.
    expect(await screen.findByText("Le dispense sono per chi ha un account")).toBeInTheDocument();
  });

  it("labels the demo mode visibly (AC-53)", async () => {
    renderAt("/");
    expect(await screen.findByRole("note")).toHaveTextContent("Modalità demo");
  });

  it("hides the demo banner outside demo mode", async () => {
    renderAt("/", { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: false, name: "PocketID" } });
    await screen.findByRole("heading", { level: 1, name: /Hai fame/ });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("opens the group rooms (M5), with the wheel preselected from its shortcut", async () => {
    renderAt("/gruppi?modo=ruota");
    expect(await screen.findByRole("heading", { level: 1, name: "Decidiamo insieme" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Ruota della fortuna/ })).toBeChecked();
    expect(screen.getByRole("button", { name: "Crea la ruota" })).toBeInTheDocument();
    expect(screen.getByLabelText("Link o codice dell'invito")).toBeInTheDocument();
  });

  it("opens and closes the account menu from the keyboard", async () => {
    renderAt("/");
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Account" });
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const menu = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(within(menu).getByRole("link", { name: "Impostazioni" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });
  it("groups the header in sections with their pages, one panel open at a time", async () => {
    renderAt("/ricette");
    const user = userEvent.setup();
    const nav = await screen.findByRole("navigation", { name: "Principale" });
    const cucina = within(nav).getByRole("button", { name: /Cucina/ });
    expect(cucina).toHaveAttribute("data-current", "true");
    await user.click(cucina);
    const panel = document.getElementById(cucina.getAttribute("aria-controls")!)!;
    expect(within(panel).getByRole("link", { name: /Tutte le ricette/ })).toHaveAttribute("aria-current", "page");
    expect(within(panel).getByRole("link", { name: /Boh, scegli tu/ })).toHaveAttribute("href", "/scegli");

    const spesa = within(nav).getByRole("button", { name: /Spesa/ });
    await user.click(spesa);
    expect(cucina).toHaveAttribute("aria-expanded", "false");
    expect(spesa).toHaveAttribute("aria-expanded", "true");
    const spesaPanel = document.getElementById(spesa.getAttribute("aria-controls")!)!;
    expect(within(spesaPanel).getByRole("link", { name: /Lista della spesa/ })).toHaveAttribute("href", "/liste");
  });

  it("marks the wheel, not the vote, when the room mode is the wheel", async () => {
    renderAt("/gruppi?modo=ruota");
    const user = userEvent.setup();
    const nav = await screen.findByRole("navigation", { name: "Principale" });
    const gruppi = within(nav).getByRole("button", { name: /Gruppi/ });
    await user.click(gruppi);
    const panel = document.getElementById(gruppi.getAttribute("aria-controls")!)!;
    expect(within(panel).getByRole("link", { name: /Ruota della fortuna/ })).toHaveAttribute("aria-current", "page");
    expect(within(panel).getByRole("link", { name: /Decidiamo insieme/ })).not.toHaveAttribute("aria-current");
  });
});
