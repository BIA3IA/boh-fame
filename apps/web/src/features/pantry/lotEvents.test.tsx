import type { Me, PantryDetail, PantryLot } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { lastEventLabel } from "./lotEvents.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PANTRY = id(1);
const NOW = "2026-12-19T09:00:00.000Z";
/** The page is lazy: under a full parallel run its first render can take more than a second. */
const SLOW = { timeout: 10_000 };

const ACCOUNT_ME: Me = {
  principalId: id(5),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  personalVoice: false,
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const lot = (n: number, name: string, over: Partial<PantryLot> = {}): PantryLot => ({
  id: id(100 + n),
  ingredient: { id: id(200 + n), name },
  quantityState: "known",
  quantity: { value: "250", unit: "g" },
  storage: null,
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  expired: false,
  note: null, declaredAllergens: null, allergensAttribution: null,
  lastEvent: null,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function pantry(lots: PantryLot[]): PantryDetail {
  return { id: PANTRY, name: "Casa", owner: { kind: "me" }, canDelete: true, version: 3, createdAt: NOW, updatedAt: NOW, lots };
}

/** The API double: what the pantry page asks, and the events it sends. */
function renderPantry(initial: PantryDetail, apply: (body: Record<string, unknown>, current: PantryDetail) => PantryDetail | null) {
  let current = initial;
  const sent: Array<Record<string, unknown>> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me") || url.endsWith("/sessions/guest")) return json(ACCOUNT_ME);
      if (url.endsWith("/ingredients/basics")) return json({ items: [] });
      if (url.endsWith(`/pantries/${PANTRY}`) && method === "GET") return json(current);
      if (url.endsWith(`/pantries/${PANTRY}/outlook`)) return json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] });
      if (url.endsWith(`/pantries/${PANTRY}/inventory-events`) && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push(body);
        const next = apply(body, current);
        // null: the lot is gone meanwhile (another phone, another member).
        if (!next) return json({ error: { code: "NOT_FOUND", message: "Non trovato." } }, 404);
        current = next;
        return json({ eventId: id(900), operationId: body.operationId, replayed: false, pantry: current, notSubtracted: [] }, 201);
      }
      return json({ items: [] });
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [`/dispense/${PANTRY}`] })} />
    </QueryClientProvider>,
  );
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("«Finito» and «Buttato» on a lot (frigo.md §4.3)", () => {
  it("«Finito» is one tap: the lot moves to «Finiti» with when, and the page says what happened", async () => {
    const burro = lot(1, "burro");
    const sent = renderPantry(pantry([burro, lot(2, "spaghetti", { quantity: { value: "500", unit: "g" } })]), (_b, p) => ({
      ...p,
      lots: p.lots.map((l) => (l.id === burro.id ? { ...l, quantityState: "absent", quantity: null, version: 1, lastEvent: { type: "finished", at: new Date().toISOString(), byMe: true, by: null, reason: null, quantity: null } } : l)),
    }));
    await userEvent.click(await screen.findByRole("button", { name: "Finito: burro" }, SLOW));

    expect(await screen.findByText("Finito: burro. Puoi annullare.")).toBeInTheDocument();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "finished", adjustments: [{ ingredientId: burro.ingredient.id, lotId: burro.id }] });
    // A browser id never has the colon of the server's own ids.
    expect(sent[0]!.operationId).toMatch(/^[0-9a-f-]{36}$/);

    const finished = screen.getByText("Finiti 1").closest("details")!;
    expect(within(finished).getByText("Burro")).toBeInTheDocument();
    expect(within(finished).getByText("Finito oggi")).toBeInTheDocument();
    // Gone: no «Finito» or «Buttato» again, only the correction.
    await userEvent.click(screen.getByText("Finiti 1"));
    expect(within(finished).queryByRole("button", { name: "Finito: burro" })).toBeNull();
    await userEvent.click(within(finished).getByRole("button", { name: "Correggi burro" }));
    expect(within(finished).getByRole("form", { name: "Correggi burro" })).toBeInTheDocument();
    expect(within(finished).queryByRole("button", { name: "Buttato" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finito: spaghetti" })).toBeInTheDocument();
  });

  it("«Buttato» opens in the row: no reason chosen for you, a part with its unit, one event", async () => {
    const latte = lot(3, "latte intero", { quantity: { value: "1", unit: "l" } });
    const sent = renderPantry(pantry([latte]), (_b, p) => ({ ...p, lots: [{ ...latte, quantity: { value: "800", unit: "ml" }, version: 1 }] }));
    await userEvent.click(await screen.findByRole("button", { name: "Correggi latte intero" }, SLOW));
    await userEvent.click(screen.getByRole("button", { name: "Buttato" }));
    const panel = screen.getByRole("form", { name: "Butta via latte intero" });
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const r of ["Scaduto", "Andato a male", "Altro"]) expect(within(panel).getByRole("button", { name: r })).toHaveAttribute("aria-pressed", "false");
    expect(within(panel).getByRole("radio", { name: "Tutto (1\u00a0l)" })).toBeChecked();

    await userEvent.click(within(panel).getByRole("button", { name: "Andato a male" }));
    await userEvent.click(within(panel).getByRole("radio", { name: "Una parte" }));
    // An empty part is not sent.
    await userEvent.click(within(panel).getByRole("button", { name: "Butta via" }));
    expect(within(panel).getByText(/Indica quanto ne hai buttato/)).toBeInTheDocument();
    expect(sent).toHaveLength(0);

    await userEvent.type(within(panel).getByLabelText("Quanto ne hai buttato"), "0,2");
    await userEvent.click(within(panel).getByRole("button", { name: "Butta via" }));
    // Under its row, and aloud.
    expect(await screen.findAllByText("Buttato: latte intero (0,2 l).")).toHaveLength(2);
    expect(sent).toEqual([{ type: "discarded", operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), adjustments: [{ lotId: latte.id, quantity: { value: "0.2", unit: "l" }, reason: "spoiled" }] }]);
    expect(screen.queryByRole("form", { name: "Butta via latte intero" })).toBeNull();
  });

  it("the whole lot without a reason; an expired lot proposes «Scaduto», which can be taken back", async () => {
    const basilico = lot(4, "basilico", { quantityState: "present_unknown", quantity: null, expiresOn: "2026-12-10", expired: true });
    const sent = renderPantry(pantry([basilico]), (_b, p) => ({ ...p, lots: [{ ...basilico, quantityState: "absent", version: 1 }] }));
    await userEvent.click(await screen.findByRole("button", { name: "Correggi basilico" }, SLOW));
    await userEvent.click(screen.getByRole("button", { name: "Buttato" }));
    const panel = screen.getByRole("form", { name: "Butta via basilico" });
    // No quantity to split: «Tutto» or «Una parte» is not asked.
    expect(within(panel).queryByRole("radio", { name: "Una parte" })).toBeNull();
    expect(within(panel).getByRole("button", { name: "Scaduto" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(panel).getByRole("button", { name: "Scaduto" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Butta via" }));
    expect(await screen.findByRole("button", { name: "Annulla «Buttato»: basilico" })).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ type: "discarded", adjustments: [{ lotId: basilico.id, quantity: null, reason: null }] });
  });

  it("a «Finito» the server refuses is said under its row, and the focus stays there", async () => {
    const burro = lot(1, "burro");
    renderPantry(pantry([burro]), () => null);
    await userEvent.click(await screen.findByRole("button", { name: "Finito: burro" }, SLOW));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Non abbiamo segnato finito burro.");
    // Read in its row, said by the page: an error stays even when the row goes away.
    expect(screen.getByRole("button", { name: "Finito: burro" }).closest("li")).toHaveTextContent(alert.textContent);
    expect(screen.getByRole("button", { name: "Finito: burro" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();
  });

  it("removing a lot is in the correction, not next to «Buttato»", async () => {
    renderPantry(pantry([lot(1, "burro")]), (_b, p) => p);
    await screen.findByRole("button", { name: "Finito: burro" }, SLOW);
    expect(screen.queryByRole("button", { name: /Rimuovi|Togli/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Correggi burro" }));
    expect(within(screen.getByRole("form", { name: "Correggi burro" })).getByRole("button", { name: "Togli dalla dispensa" })).toBeInTheDocument();
  });
});

describe("the latest event in words", () => {
  const at = (iso: string) => ({ at: iso, byMe: false, by: null, reason: null, quantity: null });
  const now = new Date("2026-12-19T18:00:00");
  it("says what, when, why and, in a house, who", () => {
    expect(lastEventLabel({ type: "finished", ...at(new Date("2026-12-19T08:00:00").toISOString()) }, now)).toBe("Finito oggi");
    expect(lastEventLabel({ type: "discarded", ...at(new Date("2026-12-18T21:00:00").toISOString()), reason: "spoiled", quantity: { value: "200", unit: "g" } }, now)).toBe(
      "Buttati 200\u00a0g ieri · andato a male",
    );
    expect(lastEventLabel({ type: "finished", ...at(new Date("2026-12-17T12:00:00").toISOString()), by: { name: "Marco", inHouse: true } }, now)).toBe("Finito il 17 dic · Marco");
    expect(lastEventLabel({ type: "finished", ...at(new Date("2026-12-17T12:00:00").toISOString()), by: { name: "Marco", inHouse: false } }, now)).toBe(
      "Finito il 17 dic · Marco (non è più in casa)",
    );
    expect(lastEventLabel({ type: "discarded", ...at(new Date("2026-12-19T08:00:00").toISOString()), quantity: { value: "1", unit: "piece" } }, now)).toMatch(/^Buttato 1\s/);
  });
});
