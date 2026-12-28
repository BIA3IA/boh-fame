import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** «La lista: prima il cibo» (docs/decisions.md): its title, its total, the rows without a price, its card in the index. */
const LIST = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-24T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

const row = (n: number, name: string, department: string, cents: number | null) => ({
  id: id(n), origin: "recipe", name, quantityText: null, department, note: null, checked: false, checkedAt: null, checkVersion: 0, checkedBy: null,
  addedBy: null, state: "needed", topUp: null, paidCents: null as number | null, addedToPantry: null, version: 0, createdAt: NOW, updatedAt: NOW, restock: null,
  content: {
    key: `k${n}`, requirementIds: [`k${n}`], ingredientId: id(100 + n), name, department, required: { value: "300", unit: "g" }, missing: { value: "300", unit: "g" },
    hasUnknownPart: false, uncertainty: cents === null ? "no_product" : null, recipes: [{ recipeId: id(200), title: "Torta salata" }],
    product: cents === null ? null : {
      productId: id(300 + n), name: `${name} di prova`, brand: null, packageLabel: "500 g", packages: 1, purchased: { value: "500", unit: "g" }, leftover: null,
      costCents: cents, estimatedCostCents: cents, observedAt: NOW, sourceType: "demo", fresh: true, attribution: null,
    },
  },
});

const list = (over: Record<string, unknown> = {}) => ({
  id: LIST, name: "Spesa della settimana", owner: { kind: "me" }, canDelete: true, status: "active", recipeTitles: ["Torta salata", "Riso"], recipes: [],
  itemCount: 3, checkedCount: 0, version: 1, createdAt: NOW, updatedAt: NOW, selections: [], notice: null, coveredByPantry: [],
  items: [row(1, "zucca", "ortofrutta", 250), row(2, "farina", "dispensa", null), row(3, "burro", "latticini_uova", null)],
  context: { salesContextId: null, storeName: "Bottega", pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  totals: { knownCents: 250, undeterminedRows: 2, estimatedCents: 250, unpricedRows: 2, complete: false },
  ...over,
});

function open(path: string, handlers: Record<string, Handler>) {
  stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json({ principalId: "99999999-9999-4999-8999-999999999999", kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} }),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    ...handlers,
  });
  return renderRoutes(routes, path);
}
const bodyOf = (init: RequestInit | undefined) => JSON.parse(String(init?.body)) as Record<string, unknown>;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the title of a list", { timeout: 20_000 }, () => {
  function editable(patch: (body: Record<string, unknown>, now: ReturnType<typeof list>) => Response) {
    let now = list();
    const sent: Array<Record<string, unknown>> = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}`]: (init) => {
        sent.push(bodyOf(init));
        const answer = patch(sent.at(-1)!, now);
        if (answer.ok) now = { ...now, name: String(sent.at(-1)!.name), version: now.version + 1 };
        return answer.ok ? json(now) : answer;
      },
    });
    return { sent, change: (over: Record<string, unknown>) => (now = { ...now, ...over }) };
  }

  it("the pencil opens it with its words chosen; Enter saves, and the pencil has the focus again", async () => {
    const user = userEvent.setup();
    const { sent } = editable(() => json({}));
    await user.click(await screen.findByRole("button", { name: "Cambia titolo" }, LAZY));
    const field = screen.getByLabelText<HTMLInputElement>("Titolo della lista");
    expect(field).toHaveFocus();
    expect(field).toHaveValue("Spesa della settimana");
    await user.keyboard("Cenone{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Cenone" })).toBeInTheDocument();
    expect(sent).toEqual([{ name: "Cenone", expectedVersion: 1 }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cambia titolo" })).toHaveFocus());
  });

  it("Esc leaves it as it was, and an empty one can't be saved", async () => {
    const user = userEvent.setup();
    const { sent } = editable(() => json({}));
    await user.click(await screen.findByRole("button", { name: "Cambia titolo" }, LAZY));
    await user.clear(screen.getByLabelText("Titolo della lista"));
    expect(screen.getByRole("button", { name: "Salva" })).toBeDisabled();
    await user.keyboard("{Enter}Altro{Escape}");
    expect(screen.getByRole("heading", { level: 1, name: "Spesa della settimana" })).toBeInTheDocument();
    expect(sent).toEqual([]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Cambia titolo" })).toHaveFocus());
  });

  it("the list moved meanwhile: saved anyway, unless somebody else changed the title", async () => {
    const user = userEvent.setup();
    const conflict = () => apiError(409, "VERSION_CONFLICT", "La lista è cambiata nel frattempo.");
    const api = editable((body, now) => (body.expectedVersion === now.version ? json({}) : conflict()));
    await user.click(await screen.findByRole("button", { name: "Cambia titolo" }, LAZY));
    api.change({ version: 5 });
    await user.keyboard("Cenone{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "Cenone" })).toBeInTheDocument();
    expect(api.sent.map((b) => b.expectedVersion)).toEqual([1, 5]);

    await user.click(screen.getByRole("button", { name: "Cambia titolo" }));
    api.change({ version: 9, name: "Spesa di tutti" });
    await user.keyboard("Pranzo{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("La lista è cambiata nel frattempo.");
    expect(screen.getByLabelText("Titolo della lista")).toHaveValue("Pranzo");
    expect(api.sent).toHaveLength(3);
  });
});

describe("rows without a price", { timeout: 20_000 }, () => {
  it("no question marks: how many are missing, and a press leaves only those on the page", async () => {
    const user = userEvent.setup();
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(list()) });
    const summary = await screen.findByRole("region", { name: "Riepilogo" }, LAZY);
    expect(summary).toHaveTextContent(/Almeno 2,50\s€ da spendere/);
    expect(summary).toHaveTextContent("0 di 3 presi");
    expect(document.querySelector("article")!.textContent).not.toMatch(/\+ \?/);
    // One place says there is nothing to fear: why, in each row.
    expect(screen.getAllByText("non è nel listino")).toHaveLength(2);

    await user.click(within(summary).getByRole("button", { name: "2 prodotti senza prezzo" }));
    expect(screen.getAllByRole("checkbox").map((c) => (c as HTMLInputElement).labels![0]!.textContent)).toEqual([expect.stringMatching(/^Burro/), expect.stringMatching(/^Farina/)]);
    await user.click(within(summary).getByRole("button", { name: "Mostra tutta la lista" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
  });

  it("the whole list is back when the rows it was showing are gone", async () => {
    const user = userEvent.setup();
    let now = list();
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      // Meanwhile somebody else took away the two rows without a price.
      [`PATCH /shopping-lists/${LIST}/items/${id(2)}`]: () => {
        now = { ...now, version: 2, items: now.items.slice(0, 1), totals: { ...now.totals, undeterminedRows: 0, unpricedRows: 0, complete: true } };
        return apiError(409, "version_conflict", "La lista è cambiata.");
      },
    });
    await user.click(await screen.findByRole("button", { name: "2 prodotti senza prezzo" }, LAZY));
    expect(screen.queryByRole("checkbox", { name: /^Zucca/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Scrivi il prezzo di farina" }));
    await user.keyboard("1,80{Enter}");
    expect(await screen.findByRole("checkbox", { name: /^Zucca/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mostra tutta la lista" })).toBeNull();
  });

  it("«Scrivi il prezzo» goes straight to the field; written, it is in the row and in the total", async () => {
    const user = userEvent.setup();
    let now = list();
    const sent: unknown[] = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}/items/${id(2)}`]: (init) => {
        sent.push(bodyOf(init));
        now = { ...now, items: now.items.map((i) => (i.id === id(2) ? { ...i, paidCents: 180, version: 1 } : i)) };
        return json(now.items.find((i) => i.id === id(2)));
      },
    });
    await user.click(await screen.findByRole("button", { name: "Scrivi il prezzo di farina" }, LAZY));
    expect(screen.getByLabelText(/^Prezzo pagato/)).toHaveFocus();
    await user.keyboard("1,80{Enter}");
    const flour = screen.getByText("Farina").closest("li")!;
    await waitFor(() => expect(flour).toHaveTextContent(/1,80\s€/));
    expect(sent).toEqual([{ paidCents: 180, expectedVersion: 0 }]);
    expect(within(flour).queryByText("non è nel listino")).toBeNull();
    expect(screen.queryByRole("button", { name: "Scrivi il prezzo di farina" })).toBeNull();
    const summary = screen.getByRole("region", { name: "Riepilogo" });
    expect(summary).toHaveTextContent(/Almeno 4,30\s€/);
    expect(within(summary).getByRole("button", { name: "1 prodotto senza prezzo" })).toBeInTheDocument();
  });
});

describe("for which recipe each food is", { timeout: 20_000 }, () => {
  const recipes = (...titles: string[]) => titles.map((title, n) => ({ recipeId: id(200 + n), title }));
  const of = (r: ReturnType<typeof row>, over: Record<string, unknown>, titles: string[]) => ({ ...r, ...over, content: { ...r.content, recipes: recipes(...titles) } });
  const three = ["Torta salata", "Riso", "Zuppa di zucca", "Focaccia"];
  const week = (recipeTitles: string[]) =>
    list({
      recipeTitles,
      items: [
        of(row(1, "zucca", "ortofrutta", 250), {}, ["Torta salata"]),
        of(row(2, "farina", "dispensa", null), {}, three),
        of(row(3, "burro", "latticini_uova", null), { state: "not_needed" }, ["Riso"]),
        { ...row(4, "tovaglioli", "altro", null), origin: "manual", content: null },
      ],
    });
  const line = async (name: string) => (await screen.findByText(name, {}, LAZY)).closest("li")!;

  it("the row says it without opening anything; the ones it cuts are in its details", async () => {
    const user = userEvent.setup();
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(week(three)) });
    expect(within(await line("Zucca")).getByText("per Torta salata")).toBeInTheDocument();
    const flour = await line("Farina");
    expect(within(flour).getByText("per Torta salata, Riso e altre 2")).toBeInTheDocument();
    expect(await line("Tovaglioli")).not.toHaveTextContent(/per /);
    // «Burro» is not needed any more: nothing to buy, for no recipe.
    expect(screen.queryByText("per Riso")).toBeNull();

    await user.click(within(flour).getByRole("button", { name: /^Dettagli di/ }));
    expect(within(flour).getByText("per Torta salata, Riso, Zuppa di zucca, Focaccia")).toBeInTheDocument();
    // Said once when the row already names them all.
    await user.click(within(await line("Zucca")).getByRole("button", { name: /^Dettagli di/ }));
    expect(screen.getAllByText("per Torta salata")).toHaveLength(1);
  });

  it("a list of one recipe does not repeat it on every row", async () => {
    const user = userEvent.setup();
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(week(["Torta salata"])) });
    const pumpkin = await line("Zucca");
    expect(within(pumpkin).queryByText("per Torta salata")).toBeNull();
    await user.click(within(pumpkin).getByRole("button", { name: /^Dettagli di/ }));
    expect(within(pumpkin).getByText("per Torta salata")).toBeInTheDocument();
  });
});

describe("one main action at a time", { timeout: 20_000 }, () => {
  it("the pantry is offered once something is in the cart; before, it waits in «Opzioni»", async () => {
    const user = userEvent.setup();
    let now = list();
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PUT /shopping-lists/${LIST}/items/${id(1)}/check`]: () => {
        now = { ...now, items: now.items.map((i) => (i.id === id(1) ? { ...i, checked: true, checkVersion: 1 } : i)) };
        return json(now.items[0]);
      },
    });
    const tick = await screen.findByRole("checkbox", { name: /^Zucca/ }, LAZY);
    expect(screen.queryByRole("button", { name: "Aggiungi gli acquisti alla dispensa" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Opzioni" }));
    expect(screen.getAllByRole("button", { name: "Aggiungi gli acquisti alla dispensa" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Opzioni" }));
    await user.click(tick);
    expect(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" })).toBeVisible();
  });
});

describe("the card of a list in the index", { timeout: 20_000 }, () => {
  it("says how many recipes and which days, with a few pictures: no names", async () => {
    const titles = Array.from({ length: 15 }, (_, n) => `Ricetta di prova ${n + 1}`);
    const { items: _items, ...summary } = list({
      recipeTitles: titles,
      recipes: titles.map((title, n) => ({ id: id(500 + n), title, imageUrl: null, categories: [] })),
      days: { from: "2026-12-29", to: "2027-01-01" },
      itemCount: 80,
      checkedCount: 12,
    });
    open("/liste", { "GET /shopping-lists": () => json({ items: [summary] }) });
    const card = (await screen.findByRole("link", { name: "Spesa della settimana" }, LAZY)).closest("li")!;
    expect(card.textContent!.replaceAll("\u00a0", " ")).toContain("15 ricette · 29 dic – 1 gen");
    expect(card).toHaveTextContent("+11");
    expect(card).toHaveTextContent("12 di 80 presi");
    expect(card).not.toHaveTextContent("Ricetta di prova");
  });
});
