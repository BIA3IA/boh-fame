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

  it("the row names them all, whole and never counted", async () => {
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(week(three)) });
    expect(await line("Zucca")).toHaveTextContent("per Torta salata");
    expect(await line("Farina")).toHaveTextContent("per Torta salata, Riso, Zuppa di zucca, Focaccia");
    expect(await line("Tovaglioli")).not.toHaveTextContent(/per /);
    // «Burro» is not needed any more: nothing to buy, for no recipe.
    expect((await line("Burro")).querySelector("label")).not.toHaveTextContent("Riso");
  });

  it("«Per ricetta»: a card for each recipe, what is shared is under both, and this device remembers it", async () => {
    const user = userEvent.setup();
    let now = week(three);
    const handlers: Record<string, Handler> = {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PUT /shopping-lists/${LIST}/items/${id(2)}/check`]: () => {
        now = { ...now, items: now.items.map((i) => (i.id === id(2) ? { ...i, checked: true, checkVersion: 1 } : i)) };
        return json(now.items[1]);
      },
    };
    const { unmount } = open(`/liste/${LIST}`, handlers);
    const cards = () => [...document.querySelectorAll("[data-aisle]")].map((c) => c.querySelector("h2")!.textContent);
    await user.click(await screen.findByRole("button", { name: "Per ricetta" }, LAZY));
    expect(cards()).toEqual([/^Torta salata/, /^Riso/, /^Zuppa di zucca/, /^Focaccia/, /^Altre cose da comprare/].map((t) => expect.stringMatching(t)));
    const cake = screen.getByRole("heading", { level: 2, name: /^Torta salata/ }).closest<HTMLElement>("[data-aisle]")!;
    expect(cake).toHaveTextContent("0/2");
    // Its card already says «Torta salata»: only the others are named.
    expect(within(cake).getByText("Farina").closest("li")).toHaveTextContent("anche per Riso, Zuppa di zucca, Focaccia");
    // One food: ticked under a recipe, it is ticked under all of them.
    await user.click(within(cake).getByRole("checkbox", { name: /^Farina/ }));
    await waitFor(() => expect(cake).toHaveTextContent("1/2"));
    expect(screen.getByRole("heading", { level: 2, name: /^Riso/ })).toHaveTextContent("1/1");

    unmount();
    open(`/liste/${LIST}`, handlers);
    expect(await screen.findByRole("button", { name: "Per ricetta" }, LAZY)).toHaveAttribute("aria-pressed", "true");
  });

  it("a list of one recipe does not repeat it on every row", async () => {
    const user = userEvent.setup();
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(week(["Torta salata"])) });
    const pumpkin = await line("Zucca");
    expect(within(pumpkin).queryByText("per Torta salata")).toBeNull();
    expect(screen.queryByRole("button", { name: "Per ricetta" })).toBeNull();
    await user.click(within(pumpkin).getByRole("button", { name: /^Dettagli di/ }));
    expect(within(pumpkin).getByText("per Torta salata")).toBeInTheDocument();
  });
});

describe("what is being written in a row", { timeout: 20_000 }, () => {
  it("is still there, once, when the list is seen by recipe and back; «Annulla» forgets it", async () => {
    const user = userEvent.setup();
    const shared = row(1, "zucca", "ortofrutta", 250);
    shared.content.recipes.push({ recipeId: id(201), title: "Riso" });
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(list({ items: [shared, row(2, "farina", "dispensa", 100)] })) });
    await user.click(await screen.findByRole("button", { name: "Dettagli di zucca" }, LAZY));
    await user.type(screen.getByLabelText("Nota"), "quella piccola");
    await user.click(screen.getByRole("button", { name: "Per ricetta" }));
    expect(screen.getAllByRole("button", { name: "Dettagli di zucca" })).toHaveLength(2);
    expect(screen.getByLabelText("Nota")).toHaveValue("quella piccola");
    await user.click(screen.getByRole("button", { name: "Per reparto" }));
    expect(screen.getByLabelText("Nota")).toHaveValue("quella piccola");
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    await user.click(screen.getByRole("button", { name: "Per ricetta" }));
    expect(screen.queryByLabelText("Nota")).toBeNull();
  });
});

describe("«Aggiungi a mano»", { timeout: 20_000 }, () => {
  const SHOP = id(900);
  const product = (n: number, name: string, over: Record<string, unknown> = {}) => ({
    id: id(400 + n), name, brand: "Marca", packageLabel: "200 g", department: "snack_dolci",
    observation: { price: { amountCents: 199, currency: "EUR" }, attribution: null }, ...over,
  });
  /** The list, whose rows added by hand are in it; `sent` is what was asked for. */
  function shop({ store = true, found = [] as unknown[], add }: { store?: boolean; found?: unknown[]; add?: (n: number) => Response | null } = {}) {
    let now = list(store ? { context: { ...list().context, salesContextId: SHOP } } : {});
    const sent: Array<Record<string, unknown>> = [];
    const keys: Array<string | null> = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`GET /sales-contexts/${SHOP}/suggestions`]: () => json({ items: found }),
      [`POST /shopping-lists/${LIST}/items`]: (init) => {
        sent.push(bodyOf(init));
        keys.push(new Headers(init?.headers).get("idempotency-key"));
        const failed = add?.(sent.length);
        if (failed) return failed;
        now = { ...now, items: [...now.items, { ...row(9, String(sent.at(-1)!.name), "altro", null), origin: "manual", content: null } as never] };
        return json(now, 201);
      },
    });
    return { sent, keys };
  }

  it("without a store: a plain field in sight; Enter adds it, says so, and waits for the next one", async () => {
    const user = userEvent.setup();
    const { sent } = shop({ store: false });
    const field = await screen.findByLabelText("Aggiungi a mano", {}, LAZY);
    expect(screen.queryByRole("combobox", { name: "Aggiungi a mano" })).toBeNull();
    await user.type(field, "bicchieri{Enter}");
    expect(await screen.findByText("Bicchieri: in lista.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /^Bicchieri/ })).toBeInTheDocument();
    expect(sent).toEqual([{ name: "bicchieri" }]);
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
  });

  it("with a store: what it sells, with its price; one is chosen with a press", async () => {
    const user = userEvent.setup();
    const { sent } = shop({ found: [product(1, "Patatine classiche"), product(2, "Patatine Marca al lime", { packageLabel: "150 g" })] });
    await user.type(await screen.findByRole("combobox", { name: "Aggiungi a mano" }, LAZY), "patatine");
    const box = screen.getByRole("listbox", { name: "Cose di Bottega" });
    const first = await within(box).findByRole("option", { name: /^Patatine classiche/ });
    expect(first).toHaveTextContent(/Marca · 200\sg.*1,99\s€/);
    expect(within(box).getAllByRole("option")[0]).toHaveTextContent("«patatine»");
    await user.click(first);
    expect(await screen.findByText("Patatine classiche Marca: in lista.")).toBeInTheDocument();
    expect(sent).toEqual([{ name: "Patatine classiche Marca", quantityText: "200 g", department: "snack_dolci" }]);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("with the arrows too; Esc closes the list and keeps the words, which Enter adds as they are", async () => {
    const user = userEvent.setup();
    const { sent } = shop({ found: [product(1, "Patatine classiche"), product(2, "Patatine Marca al lime")] });
    const field = await screen.findByRole("combobox", { name: "Aggiungi a mano" }, LAZY);
    await user.type(field, "patatine");
    const lime = await screen.findByRole("option", { name: /al lime/ });
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(field).toHaveAttribute("aria-activedescendant", lime.id);
    await user.keyboard("{Escape}");
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(field).toHaveValue("patatine");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(sent).toEqual([{ name: "patatine" }]));
    await waitFor(() => expect(field).toHaveValue(""));
    await user.type(field, "patatine");
    await screen.findByRole("option", { name: /al lime/ });
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    // Its brand is in its name already.
    await waitFor(() => expect(sent[1]).toMatchObject({ name: "Patatine Marca al lime" }));
  });

  it("what the store does not have goes in all the same", async () => {
    const user = userEvent.setup();
    const { sent } = shop();
    await user.type(await screen.findByRole("combobox", { name: "Aggiungi a mano" }, LAZY), "candeline");
    expect(await screen.findByText("Da Bottega non lo troviamo: puoi aggiungerlo lo stesso.")).toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /candeline/ }));
    await waitFor(() => expect(sent).toEqual([{ name: "candeline" }]));
  });

  it("not saved: it says why and keeps the words; tried again it is the same request, another thing is another one", async () => {
    const user = userEvent.setup();
    const { keys } = shop({ store: false, add: (n) => (n <= 2 ? apiError(500, "INTERNAL", "Non salvata.") : null) });
    const field = await screen.findByLabelText("Aggiungi a mano", {}, LAZY);
    await user.type(field, "piatti{Enter}");
    expect(await screen.findByText("Non salvata.")).toBeInTheDocument();
    expect(field).toHaveValue("piatti");
    await user.type(field, "{Enter}");
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(await screen.findByText("Non salvata.")).toBeInTheDocument();
    await user.type(field, " fondi{Enter}");
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("how much of it is written later, in its row; not in the row of a recipe", async () => {
    const user = userEvent.setup();
    let now = list({ items: [row(1, "zucca", "ortofrutta", 250), { ...row(4, "tovaglioli", "altro", null), origin: "manual", content: null }] });
    const sent: unknown[] = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}/items/${id(4)}`]: (init) => {
        sent.push(bodyOf(init));
        now = { ...now, items: now.items.map((i) => (i.id === id(4) ? { ...i, quantityText: "2 pacchi" as never, version: 1 } : i)) };
        return json(now.items[1]);
      },
    });
    await user.click(await screen.findByRole("button", { name: "Dettagli di zucca" }, LAZY));
    expect(screen.queryByLabelText("Quanto")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Dettagli di tovaglioli" }));
    await user.type(screen.getByLabelText("Quanto"), "2 pacchi{Enter}");
    await waitFor(() => expect(sent).toEqual([{ quantityText: "2 pacchi", expectedVersion: 0 }]));
    expect((await screen.findByText("Tovaglioli")).closest("li")).toHaveTextContent("2 pacchi");
  });
});

describe("«Togli dalla lista»", { timeout: 20_000 }, () => {
  function page(over: Record<string, unknown>[] = []) {
    let now = list({ items: [row(1, "zucca", "ortofrutta", 250), { ...row(2, "farina", "dispensa", null), ...over[0] }] });
    const sent: unknown[] = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}/items/${id(1)}`]: (init) => {
        const { removed, ...rest } = bodyOf(init);
        sent.push({ removed, ...rest });
        now = { ...now, items: now.items.map((i) => (i.id === id(1) ? { ...i, state: removed ? "not_needed" : "needed", version: i.version + 1, content: { ...i.content, removed: removed ? true : undefined } as never } : i)) };
        return json(now.items[0]);
      },
    });
    return sent;
  }

  it("what a recipe asks for goes under «Tolte dalla lista», and «Rimetti» puts it back", async () => {
    const user = userEvent.setup();
    const sent = page();
    await user.click(await screen.findByRole("button", { name: "Dettagli di zucca" }, LAZY));
    await user.click(screen.getByRole("button", { name: "Togli dalla lista" }));
    const off = await screen.findByRole("button", { name: /^Tolte dalla lista/ });
    expect(screen.queryByRole("checkbox", { name: /^Zucca/ })).toBeNull();
    expect(screen.getByText("Tolto dalla lista: zucca.")).toBeInTheDocument();
    // Its card went with it: the focus is where it can be put back.
    await waitFor(() => expect(off).toHaveFocus());
    await user.click(off);
    await user.click(screen.getByRole("button", { name: "Rimetti: zucca" }));
    expect(await screen.findByRole("checkbox", { name: /^Zucca/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Tolte dalla lista/ })).toBeNull();
    expect(sent).toEqual([{ removed: true, expectedVersion: 0 }, { removed: false, expectedVersion: 1 }]);
  });

  it("one in the cart says what to do first", async () => {
    const user = userEvent.setup();
    page([{ checked: true }]);
    // All of its aisle is in the cart: folded.
    await user.click(await screen.findByRole("button", { name: /^Dispensa/ }, LAZY));
    await user.click(screen.getByRole("button", { name: "Dettagli di farina" }));
    expect(screen.queryByRole("button", { name: "Togli dalla lista" })).toBeNull();
    expect(screen.getByText(/togli prima la spunta/)).toBeInTheDocument();
  });
});

describe("«Per quale ricetta»", { timeout: 20_000 }, () => {
  const [cake, rice] = [{ recipeId: id(200), title: "Torta salata" }, { recipeId: id(201), title: "Riso" }];
  const selection = (r: typeof cake) => ({ ...r, recipeVersionId: id(500), input: { recipeVersionId: id(500), targetYield: null }, yieldKind: "servings", originalYield: "4", meal: null });

  it("a thing is added to a recipe of the list, the next one too, and it can be changed in its row", async () => {
    const user = userEvent.setup();
    let now = list({ selections: [selection(cake), selection(rice)] });
    const sent: unknown[] = [];
    open(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`POST /shopping-lists/${LIST}/items`]: (init) => {
        const body = bodyOf(init);
        sent.push(body);
        const forRecipe = [cake, rice].find((r) => r.recipeId === body.recipeId) ?? null;
        now = { ...now, items: [...now.items, { ...row(10 + sent.length, String(body.name), "altro", null), origin: "manual", content: null, forRecipe } as never] };
        return json(now, 201);
      },
      [`PATCH /shopping-lists/${LIST}/items/${id(11)}`]: (init) => {
        sent.push(bodyOf(init));
        now = { ...now, items: now.items.map((i) => (i.id === id(11) ? ({ ...i, forRecipe: cake, version: 1 } as never) : i)) };
        return json(now.items.find((i) => i.id === id(11)));
      },
    });
    const choose = async (where: HTMLElement, title: string) => {
      await user.click(within(where).getByRole("button", { name: /Per quale ricetta/ }));
      await user.click(await screen.findByRole("option", { name: title }));
    };
    const choice = await screen.findByRole("button", { name: /Per quale ricetta/ }, LAZY);
    expect(choice).toHaveTextContent("Nessuna in particolare");
    await choose(document.body, "Riso");
    const field = screen.getByLabelText("Aggiungi a mano");
    await user.type(field, "patatine{Enter}");
    expect(await screen.findByText("Patatine: in lista, per Riso.")).toBeInTheDocument();
    expect(choice).toHaveTextContent("Riso");
    await choose(document.body, "Nessuna in particolare");
    await user.type(field, "bicchieri{Enter}");
    await screen.findByText("Bicchieri: in lista.");
    expect(sent).toEqual([{ name: "patatine", recipeId: rice.recipeId }, { name: "bicchieri" }]);
    expect(screen.getByRole("checkbox", { name: /^Patatine/ }).closest("li")).toHaveTextContent("per Riso");

    await user.click(screen.getByRole("button", { name: "Dettagli di patatine" }));
    const chips = screen.getByRole("checkbox", { name: /^Patatine/ }).closest("li")!;
    await choose(chips, "Torta salata");
    await user.click(within(chips).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(sent[2]).toEqual({ recipeId: cake.recipeId, expectedVersion: 0 }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /^Patatine/ }).closest("li")).toHaveTextContent("per Torta salata"));
  });

  it("a list without recipes has nothing to ask", async () => {
    open(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(list()) });
    await screen.findByLabelText("Aggiungi a mano", {}, LAZY);
    expect(screen.queryByText("Per quale ricetta")).toBeNull();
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
