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
    expect(await screen.findByRole("heading", { level: 1, name: /Cosa mangiamo/ })).toBeInTheDocument();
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

  it("has no sources page any more: the old address is a 404 and nothing in the shell links to it", async () => {
    renderAt("/fonti");
    expect(await screen.findByRole("heading", { name: "Pagina non trovata" })).toBeInTheDocument();
    expect(await screen.findByText("Modalità demo")).toBeInTheDocument();
    expect(document.querySelector('a[href="/fonti"]')).toBeNull();
  });

  it("deep-links directly into a nested route", async () => {
    renderAt("/dispense");
    expect(await screen.findByRole("heading", { name: "Boh, dispensa" })).toBeInTheDocument();
    // Without an account the pantries are behind the sign-in panel.
    expect(await screen.findByText("Le dispense sono per chi ha un account")).toBeInTheDocument();
  });

  it("starts the phone's bottom bar labels with «Boh,», read as plain words (issue #35)", async () => {
    renderAt("/dispense");
    const bar = await screen.findByRole("navigation", { name: "Principale (mobile)" });
    const links = within(bar).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Boh, scopri", "Boh, dispensa", "Boh, lista", "Boh, gruppi"]);
    expect(within(bar).getByRole("link", { name: "Boh, dispensa" })).toHaveAttribute("aria-current", "page");
  });

  it("labels the demo mode visibly (AC-53)", async () => {
    renderAt("/");
    expect(await screen.findByRole("note")).toHaveTextContent("Modalità demo");
  });

  it("hides the demo banner outside demo mode", async () => {
    renderAt("/", { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: false, name: "PocketID" } });
    await screen.findByRole("heading", { level: 1, name: /Cosa mangiamo/ });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("opens the group rooms (M5), with the wheel preselected from its shortcut", async () => {
    renderAt("/gruppi?modo=ruota");
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, decidiamo insieme" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Ruota della fortuna/i })).toBeChecked();
    expect(screen.getByRole("button", { name: "Crea la ruota" })).toBeInTheDocument();
    expect(screen.getByLabelText("Link o codice dell'invito")).toBeInTheDocument();
  });

  it("opens and closes the account menu from the keyboard", async () => {
    renderAt("/");
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Account" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(button).toHaveAttribute("aria-expanded", "true");
    const menu = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(within(menu).getByRole("link", { name: "Boh, impostazioni" })).toBeInTheDocument();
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
    expect(within(panel).getByRole("link", { name: /Tutte le ricette/i })).toHaveAttribute("aria-current", "page");
    expect(within(panel).getByRole("link", { name: /Boh, scegli tu/ })).toHaveAttribute("href", "/scegli");

    const spesa = within(nav).getByRole("button", { name: /Spesa/ });
    await user.click(spesa);
    expect(cucina).toHaveAttribute("aria-expanded", "false");
    expect(spesa).toHaveAttribute("aria-expanded", "true");
    const spesaPanel = document.getElementById(spesa.getAttribute("aria-controls")!)!;
    expect(within(spesaPanel).getByRole("link", { name: /Lista della spesa/i })).toHaveAttribute("href", "/liste");
  });

  it("Gruppi is one link, current in both room modes", async () => {
    renderAt("/gruppi?modo=ruota");
    const nav = await screen.findByRole("navigation", { name: "Principale" });
    const gruppi = within(nav).getByRole("link", { name: /Gruppi/ });
    expect(gruppi).toHaveAttribute("href", "/gruppi");
    expect(gruppi).toHaveAttribute("aria-current", "page");
    expect(within(nav).queryByRole("button", { name: /Gruppi/ })).toBeNull();
  });

  it("the mode lives in the address: the header link brings back the vote", async () => {
    renderAt("/gruppi?modo=ruota");
    const user = userEvent.setup();
    expect(await screen.findByRole("radio", { name: /Ruota della fortuna/i })).toBeChecked();
    const nav = screen.getByRole("navigation", { name: "Principale" });
    await user.click(within(nav).getByRole("link", { name: /Gruppi/ }));
    expect(await screen.findByRole("radio", { name: /Votiamo/ })).toBeChecked();
  });

  it("puts an import draft under «Importa ricette», not under the catalogue", async () => {
    renderAt("/ricette/nuova");
    const user = userEvent.setup();
    const nav = await screen.findByRole("navigation", { name: "Principale" });
    await user.click(within(nav).getByRole("button", { name: /Cucina/ }));
    expect(within(nav).getByRole("link", { name: /Importa ricette/i })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /Tutte le ricette/i })).not.toHaveAttribute("aria-current");
  });

  it("shows every section in the phone menu, under its heading", async () => {
    renderAt("/");
    const user = userEvent.setup();
    await screen.findByRole("heading", { level: 1 });
    const phone = screen.getByRole("navigation", { name: "Sezioni" });
    await user.click(within(phone).getByRole("button", { name: "Menu" }));
    for (const [heading, link] of [["Cucina", /Boh, scegli tu/], ["Spesa", /Dispensa/i], ["Gruppi", /Decidiamo insieme/i]] as const) {
      expect(within(phone).getByRole("list", { name: heading })).toBeInTheDocument();
      expect(within(within(phone).getByRole("list", { name: heading })).getByRole("link", { name: link })).toBeInTheDocument();
    }
    await user.click(document.body);
    expect(within(phone).queryByRole("list", { name: "Cucina" })).toBeNull();
  });
});
