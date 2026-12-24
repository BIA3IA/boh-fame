import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** The aisles of a list as cards that close (docs/decisions.md, «Reparti che si chiudono»). */
const LIST = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-19T10:00:00.000Z";
const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = { principalId: "99999999-9999-4999-8999-999999999999", kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} };
const credit = { providerKey: "open-prices", label: "Open Prices (Open Food Facts)", licence: "ODbL", url: "https://prices.openfoodfacts.org" };

const row = (n: number, name: string, department: string, over: { cents?: number | null; estimated?: number; checked?: boolean; recipe?: string } = {}) => ({
  id: id(n),
  origin: "recipe",
  name,
  quantityText: null,
  department,
  note: null,
  checked: over.checked ?? false,
  checkedAt: over.checked ? NOW : null,
  checkVersion: 0,
  checkedBy: null,
  addedBy: null,
  state: "needed",
  topUp: null,
  paidCents: null,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  content: {
    key: `k${n}`,
    requirementIds: [`k${n}`],
    ingredientId: id(100 + n),
    name,
    department,
    required: { value: "300", unit: "g" },
    missing: { value: "300", unit: "g" },
    hasUnknownPart: false,
    uncertainty: over.cents === undefined ? null : null,
    recipes: [{ recipeId: id(200), title: over.recipe ?? "Pasta al pomodoro" }],
    product:
      over.cents === undefined
        ? null
        : {
            productId: id(300 + n),
            name: `${name} buono`,
            brand: null,
            packageLabel: "500 g",
            packages: 1,
            purchased: { value: "500", unit: "g" },
            leftover: null,
            costCents: over.cents,
            estimatedCostCents: over.estimated ?? over.cents ?? 0,
            observedAt: NOW,
            sourceType: "provider",
            fresh: true,
            attribution: credit,
          },
  },
});

const list = (items: unknown[]) => ({
  id: LIST,
  name: "Spesa di giovedì",
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: items.length,
  checkedCount: 0,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [],
  items,
  context: { salesContextId: null, storeName: "Bottega", pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  notice: null,
  coveredByPantry: [],
  totals: { knownCents: 450, undeterminedRows: 1, complete: false },
});

const ROWS = [
  row(1, "pomodori", "ortofrutta", { cents: 250 }),
  row(2, "basilico", "ortofrutta", { cents: null, estimated: 120 }),
  row(3, "spaghetti", "dispensa", { cents: 200 }),
  row(4, "parmigiano", "latticini_uova"),
];

function open(start: unknown[] = ROWS) {
  let items = start as ReturnType<typeof row>[];
  stubApi({
    [`PUT /shopping-lists/${LIST}/items/${id(3)}/check`]: (init) => {
      const body = JSON.parse(String(init?.body)) as { checked?: boolean };
      items = items.map((r) => (r.id === id(3) ? { ...r, checked: body.checked ?? r.checked, checkedAt: NOW, checkVersion: 1, version: 1 } : r));
      return json(items.find((r) => r.id === id(3)));
    },
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    [`GET /shopping-lists/${LIST}`]: () => json(list(items)),
  });
  return renderRoutes(routes, `/liste/${LIST}`);
}

const aisle = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("aisles that close", { timeout: 20_000 }, () => {
  it("start open, as a heading with a button; its header says what is in the cart and what it costs", async () => {
    open();
    const fruit = await screen.findByRole("button", { name: /^Ortofrutta/ }, LAZY);
    expect(fruit).toHaveAttribute("aria-expanded", "true");
    expect(fruit.closest("h2")).not.toBeNull();
    // An indicative price makes the sum «circa»; an aisle with no price says only how many.
    expect(fruit).toHaveTextContent("0/2 · circa 3,70 €");
    expect(aisle(/^Latticini/)).toHaveTextContent("0/1");
    expect(aisle(/^Latticini/)).not.toHaveTextContent("€");
    expect(screen.getByRole("heading", { name: /^Ortofrutta/, level: 2 })).toBeInTheDocument();
  });

  it("closes from its header and stays closed while the list is read again; opened another day, the food is there", async () => {
    const user = userEvent.setup();
    const { unmount, client } = open();
    await user.click(await screen.findByRole("button", { name: /^Ortofrutta/ }, LAZY));
    expect(aisle(/^Ortofrutta/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox", { name: /^Pomodori/ })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /^Spaghetti/ })).toBeVisible();

    // The list read again (the poll, «Ricalcola»): rows may change, the aisle stays closed.
    await client.refetchQueries();
    await waitFor(() => expect(aisle(/^Ortofrutta/)).toHaveAttribute("aria-expanded", "false"));

    unmount();
    open();
    expect(await screen.findByRole("button", { name: /^Ortofrutta/ }, LAZY)).toHaveAttribute("aria-expanded", "true");
  });

  it("«Chiudi tutti i reparti» and «Apri tutti i reparti»", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Opzioni" }, LAZY));
    await user.click(screen.getByRole("button", { name: "Chiudi tutti i reparti" }));
    for (const name of [/^Ortofrutta/, /^Dispensa/, /^Latticini/]) expect(aisle(name)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Apri tutti i reparti" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  });

  it("an aisle already all in the cart starts closed; one finished meanwhile closes by itself, and opens again when a row is unticked", async () => {
    const user = userEvent.setup();
    open([row(1, "pomodori", "ortofrutta", { checked: true }), row(3, "spaghetti", "dispensa"), row(4, "parmigiano", "latticini_uova")]);
    expect(await screen.findByRole("button", { name: /^Ortofrutta/ }, LAZY)).toHaveAttribute("aria-expanded", "false");
    await user.click(screen.getByRole("checkbox", { name: /^Spaghetti/ }));
    await waitFor(() => expect(aisle(/^Dispensa/)).toHaveTextContent("1/1"));
    // Not at once: the tick is seen landing first.
    expect(aisle(/^Dispensa/)).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(aisle(/^Dispensa/)).toHaveAttribute("aria-expanded", "false"), { timeout: 2000 });
    // The row that had the focus is hidden: its header takes it.
    expect(aisle(/^Dispensa/)).toHaveFocus();
    await user.click(aisle(/^Dispensa/));
    await user.click(screen.getByRole("checkbox", { name: /^Spaghetti/ }));
    await waitFor(() => expect(aisle(/^Dispensa/)).toHaveTextContent("0/1"));
    expect(aisle(/^Dispensa/)).toHaveAttribute("aria-expanded", "true");
  });

  it("an aisle with a row that asks something stays open, even closed by hand", async () => {
    const user = userEvent.setup();
    const asking = { ...row(4, "parmigiano", "latticini_uova", { cents: 300 }), toCheck: true };
    open([row(1, "pomodori", "ortofrutta"), row(3, "spaghetti", "dispensa"), asking]);
    await user.click(await screen.findByRole("button", { name: /^Latticini/ }, LAZY));
    await user.click(aisle(/^Dispensa/));
    expect(aisle(/^Latticini/)).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Basta così: parmigiano" })).toBeVisible();
    expect(aisle(/^Dispensa/)).toHaveAttribute("aria-expanded", "false");
  });

  it("«Copia testo» copies the closed aisles too", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Opzioni" }, LAZY));
    await user.click(screen.getByRole("button", { name: "Chiudi tutti i reparti" }));
    await user.click(screen.getByRole("button", { name: /^Gestisci lista/ }));
    await user.click(screen.getByRole("button", { name: "Copia testo" }));
    // userEvent puts a clipboard of its own in the page.
    let text = "";
    await waitFor(async () => expect((text = await navigator.clipboard.readText())).not.toBe(""));
    for (const line of ["ORTOFRUTTA", "Pomodori", "DISPENSA", "Spaghetti", "Parmigiano"]) expect(text).toContain(line);
  });

  it("a row says name, how much and price; why and for which recipe are in its details; one source is said once", async () => {
    const user = userEvent.setup();
    open();
    const tomato = (await screen.findByText("Pomodori", undefined, LAZY)).closest("li")!;
    expect(tomato).toHaveTextContent("1 × pomodori buono · 500 g");
    expect(tomato).toHaveTextContent("2,50 €");
    expect(within(tomato).queryByText(/servono/)).toBeNull();
    expect(within(tomato).queryByText(/Pasta al pomodoro/)).toBeNull();
    expect(within(tomato).queryByText(/Open Prices/)).toBeNull();
    // Without a product, how much is what is needed, in sight.
    expect((screen.getByText("Parmigiano").closest("li") as HTMLElement).textContent).toMatch(/servono 300\sg/);

    const more = within(tomato).getByRole("button", { name: "Dettagli di pomodori" });
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(within(tomato).getByText(/^servono 300\sg/)).toBeVisible();
    expect(within(tomato).getByText("per Pasta al pomodoro")).toBeVisible();

    // The licence stays in sight, once, under the list.
    const credits = screen.getAllByText(/Open Prices \(Open Food Facts\)/);
    expect(credits).toHaveLength(1);
    expect(credits[0]!.closest("p")).toHaveTextContent("Prezzi da Open Prices (Open Food Facts), licenza ODbL");
  });

  it("«Spunta con il codice» opens in a window over the list, and «Chiudi» gives the focus back", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Opzioni" }, LAZY));
    const opener = screen.getByRole("button", { name: "Spunta con il codice" });
    expect(opener).toHaveAttribute("aria-haspopup", "dialog");
    await user.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Spunta con il codice" });
    expect(within(dialog).getByLabelText("Numero del codice a barre")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Chiudi" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
