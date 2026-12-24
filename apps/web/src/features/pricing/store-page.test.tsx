import type { NearbyResult, ProductWithPrice, SalesContext } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { writePreference } from "../../lib/preferences.ts";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";

const ID = "77777777-7777-4777-8777-777777777777";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const store = (n: number, over: Partial<SalesContext> = {}): SalesContext => ({
  id: n === 0 ? ID : uuid(n),
  providerId: null,
  storeId: null,
  retailerId: null, retailerName: null,
  storeName: n === 0 ? "Bottega di prova" : `Negozio ${n}`,
  address: null,
  city: "Borgo Finto",
  postalCode: null,
  area: null,
  channel: "physical",
  fulfillment: "in_store",
  scope: "public",
  dataMode: "provider",
  osmId: null,
  coverage: { pricedProducts: 45, lastObservedAt: null },
  ...over,
} as SalesContext);

const food = (n: number, name = `Cibo ${n}`): ProductWithPrice =>
  ({
    id: uuid(n),
    name,
    brand: "Marca Finta",
    packageLabel: "500 g",
    usableQuantity: { value: "500", unit: "g" },
    variableWeight: false,
    scope: "public",
    observation: {
      id: uuid(1000 + n),
      price: { amountCents: 129, currency: "EUR" },
      observedAt: "2026-12-20T10:00:00.000Z",
      observedAtPrecision: "date",
      availability: "available",
      sourceType: "provider",
      promotion: null,
      attribution: { providerKey: "finto", label: "Fonte Finta", licence: "ODbL", url: "https://example.com/fonte" },
    },
  }) as unknown as ProductWithPrice;

const account = {
  principalId: uuid(1),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const foods = Array.from({ length: 45 }, (_, i) => food(i + 1));

/** The 45 foods in pages of 20; a search answers with the first three. */
const productsPage: Handler = (_init, url) => {
  const params = new URL(url, "http://x").searchParams;
  if (params.get("q") === "niente") return json({ items: [], total: 0, nextCursor: null });
  if (params.has("q")) return json({ items: foods.slice(0, 3), total: 3, nextCursor: null });
  const from = Number(params.get("cursor") ?? 0);
  return json({ items: foods.slice(from, from + 20), total: 45, nextCursor: from + 20 < 45 ? String(from + 20) : null });
};

function open(handlers: Record<string, Handler>, path = `/negozi/${ID}`) {
  const fetchMock = stubApi({
    "GET /me": () => apiError(401, "UNAUTHENTICATED"),
    [`GET /sales-contexts/${ID}`]: () => json(store(0)),
    [`GET /sales-contexts/${ID}/products`]: productsPage,
    [`GET /sales-contexts/${ID}/departments`]: () =>
      json({ departments: [{ department: "ortofrutta", count: 45 }, { department: "dispensa", count: 7 }], total: 52 }),
    ...handlers,
  });
  renderRoutes(routes, path);
  return { reads: () => fetchMock.mock.calls.map(([url]) => url).filter((u) => /\/products/.test(u)) };
}

beforeEach(() => {
  // A phone, unless the test says otherwise.
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the page of a store", () => {
  it("«Ho la carta» is said for the chain, kept on the server; the visitor's switch of this browser does not count", async () => {
    const chain = () => json(store(0, { retailerId: uuid(9), retailerName: "Catena Finta" }));
    const save = vi.fn((init?: RequestInit) => json({ retailerIds: JSON.parse(String(init?.body)).has ? [uuid(9)] : [] }));
    writePreference("loyalty", "1");
    open({
      "GET /me": () => json(account),
      "GET /me/loyalty-cards": () => json({ retailerIds: [] }),
      [`GET /sales-contexts/${ID}`]: chain,
      [`PUT /sales-contexts/${ID}/loyalty-card`]: save,
    });
    const check = await screen.findByRole("checkbox", { name: "Ho la carta fedeltà di Catena Finta" }, { timeout: 5000 });
    await waitFor(() => expect(check).toBeEnabled());
    expect(check).not.toBeChecked();
    await userEvent.click(check);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(check).toBeChecked());
    await userEvent.click(check);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(check).not.toBeChecked());
  });

  it("no card to say in a store without a chain", async () => {
    open({ "GET /me": () => json(account), "GET /me/loyalty-cards": () => json({ retailerIds: [] }) });
    await screen.findByText("Ortofrutta", {}, { timeout: 5000 });
    await screen.findByRole("button", { name: "Inserisci un prezzo" }, { timeout: 5000 });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("closed departments with their counts; a department reads 20 foods when it opens, then more", async () => {
    const { reads } = open({});
    const row = await screen.findByText("Ortofrutta", {}, { timeout: 5000 });
    expect(row).toHaveTextContent("Ortofrutta 45");
    expect(screen.queryByText("Surgelati")).toBeNull();
    expect(reads()).toEqual([]);

    await userEvent.click(row);
    const list = await screen.findByRole("list", { name: "Ortofrutta" }, { timeout: 5000 });
    expect(within(list).getAllByRole("listitem")).toHaveLength(20);
    expect(screen.getAllByRole("link", { name: "Fonte Finta" })).toHaveLength(1);

    await userEvent.click(screen.getByRole("button", { name: "Mostra altri cibi" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(40));
    expect(within(list).getAllByRole("listitem")[20]).toHaveFocus();
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain("Ne vedi 40 su 45");

    await userEvent.click(screen.getByRole("button", { name: "Mostra altri cibi" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(45));
    expect(screen.queryByRole("button", { name: "Mostra altri cibi" })).toBeNull();
    expect(screen.getByText("Li vedi tutti: 45")).toHaveAttribute("role", "status");
  });

  it("a price half written survives closing the department and a search; once saved it says so", async () => {
    const saved = vi.fn(() => json({ context: store(0), product: { ...food(1), observation: { ...food(1).observation, sourceType: "manual", price: { amountCents: 199, currency: "EUR" } } } }, 201));
    open({ "GET /me": () => json(account), "POST /sessions/guest": () => json(account), "POST /price-observations/manual": saved });
    const row = await screen.findByText("Ortofrutta", {}, { timeout: 5000 });
    await userEvent.click(row);
    await userEvent.click(await screen.findByRole("button", { name: "Aggiorna il prezzo di Cibo 1" }, { timeout: 5000 }));
    const price = screen.getByLabelText("Prezzo della confezione (€)");
    await userEvent.clear(price);
    await userEvent.type(price, "1,99");
    await userEvent.click(row);
    await userEvent.type(screen.getByRole("searchbox"), "cibo");
    await screen.findByRole("list", { name: "Cibi trovati" }, { timeout: 5000 });
    await userEvent.clear(screen.getByRole("searchbox"));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Cibi trovati" })).toBeNull());
    await userEvent.click(row);
    expect(screen.getByLabelText("Prezzo della confezione (€)")).toHaveValue("1,99");
    await userEvent.click(screen.getByRole("button", { name: "Salva prezzo" }));
    expect(await screen.findByText("Prezzo salvato.")).toHaveAttribute("role", "status");
    expect(saved).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Prezzo della confezione (€)")).toBeNull();
  });

  it("a search takes the place of the departments and says how many", async () => {
    open({});
    const field = await screen.findByRole("searchbox", { name: "Cerca un cibo" }, { timeout: 5000 });
    await userEvent.type(field, "cibo");
    expect(await screen.findByRole("list", { name: "Cibi trovati" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText("3 cibi trovati")).toHaveAttribute("role", "status");
    expect(screen.getByText("Ortofrutta")).not.toBeVisible();
    await userEvent.clear(field);
    await userEvent.type(field, "niente");
    expect(await screen.findByText("Prova con un altro nome.", {}, { timeout: 5000 })).toBeInTheDocument();
    await userEvent.clear(field);
    await waitFor(() => expect(screen.getByText("Ortofrutta")).toBeVisible());
  });

  it("20 foods or fewer are shown straight away, without a search or departments", async () => {
    open({
      [`GET /sales-contexts/${ID}/departments`]: () => json({ departments: [{ department: "dispensa", count: 20 }], total: 20 }),
      [`GET /sales-contexts/${ID}/products`]: () => json({ items: foods.slice(0, 20), total: 20, nextCursor: null }),
    });
    expect(within(await screen.findByRole("list", { name: "Cibi e prezzi" }, { timeout: 5000 })).getAllByRole("listitem")).toHaveLength(20);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("Dispensa")).toBeNull();
  });

  it("a row says its date only when it isn't the latest one, already on top", async () => {
    const older = food(2);
    older.observation!.observedAt = "2026-12-11T10:00:00.000Z";
    open({
      [`GET /sales-contexts/${ID}`]: () => json(store(0, { coverage: { pricedProducts: 2, lastObservedAt: "2026-12-20T16:00:00.000Z" } })),
      [`GET /sales-contexts/${ID}/departments`]: () => json({ departments: [{ department: "dispensa", count: 2 }], total: 2 }),
      [`GET /sales-contexts/${ID}/products`]: () => json({ items: [food(1), older], total: 2, nextCursor: null }),
    });
    const rows = within(await screen.findByRole("list", { name: "Cibi e prezzi" }, { timeout: 5000 })).getAllByRole("listitem");
    expect(screen.getByText("Ultimo prezzo: 20 dic 2026")).toBeInTheDocument();
    expect(rows[0]).not.toHaveTextContent("visto il");
    expect(rows[1]).toHaveTextContent("visto il 11 dic 2026");
  });

  it("an open form takes the whole line, with the row it would leave alone, and the order stays", async () => {
    open({
      "GET /me": () => json(account),
      [`GET /sales-contexts/${ID}/departments`]: () => json({ departments: [{ department: "dispensa", count: 6 }], total: 6 }),
      [`GET /sales-contexts/${ID}/products`]: () => json({ items: foods.slice(0, 6), total: 6, nextCursor: null }),
    });
    const list = await screen.findByRole("list", { name: "Cibi e prezzi" }, { timeout: 5000 });
    const wide = () => within(list).getAllByRole("listitem").flatMap((row, i) => (row.hasAttribute("data-wide") ? [i + 1] : []));
    const pencil = async (n: number) => userEvent.click(await within(list).findByRole("button", { name: `Aggiorna il prezzo di Cibo ${n}` }));
    await pencil(4);
    expect(wide()).toEqual([3, 4]);
    expect(within(list).getByLabelText("Prezzo della confezione (€)")).toHaveFocus();
    await pencil(1);
    expect(wide()).toEqual([1, 4]);
    await pencil(4);
    expect(wide()).toEqual([1]);
    expect(within(list).getByRole("button", { name: "Aggiorna il prezzo di Cibo 4" })).toHaveFocus();
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent?.match(/Cibo \d/)?.[0])).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Cibo ${n}`));
  });

  it("no foods: one sentence and no search", async () => {
    const { reads } = open({ [`GET /sales-contexts/${ID}/departments`]: () => json({ departments: [], total: 0 }) });
    expect(await screen.findByText("Ancora nessun cibo con un prezzo in questo negozio.", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(reads()).toEqual([]);
  });
});

it("the list of stores shows nine, then the others, and does not repeat the one in use", async () => {
  open({ "GET /sales-contexts": () => json({ items: Array.from({ length: 12 }, (_, i) => store(i)) }) }, "/negozi");
  const first = await screen.findByRole("list", { name: "Negozi" }, { timeout: 5000 });
  expect(within(first).getAllByRole("listitem")).toHaveLength(9);
  await userEvent.click(within(first).getByRole("button", { name: "Usa Bottega di prova per le stime" }));
  const current = await screen.findByRole("region", { name: "Il tuo negozio" });
  await waitFor(() => expect(current).toHaveFocus());
  expect(screen.queryByRole("list", { name: "Negozi" })).toBeNull();
  await userEvent.click(within(current).getByRole("button", { name: "Cambia negozio" }));
  const list = screen.getByRole("list", { name: "Negozi" });
  expect(within(list).queryByText("Bottega di prova")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Mostra altri negozi" }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(11);
  expect(within(list).getAllByRole("listitem")[9]).toHaveFocus();
  expect(screen.getByText(/una volta alla settimana/)).toBeInTheDocument();
});

describe("the stores of one chain", () => {
  const prices = (n: number) => ({ pricedProducts: n, lastObservedAt: null });
  const chain = (n: number, storeName: string, count: number, over: Partial<SalesContext> = {}) => store(n, { retailerName: "Esselunga", storeName, coverage: prices(count), ...over });
  const inUse = chain(0, "Esselunga Borgo Finto", 40);
  const online = chain(1, "Esselunga online, prezzi indicativi", 2500, { channel: "online", city: null });

  const list = async (items: SalesContext[]) => {
    writePreference("salesContextId", ID);
    open({ "GET /sales-contexts": () => json({ items }), [`GET /sales-contexts/${ID}`]: () => json(inUse) }, "/negozi");
    const current = await screen.findByRole("region", { name: "Il tuo negozio" }, { timeout: 5000 });
    await userEvent.click(within(current).getByRole("button", { name: "Cambia negozio" }));
    return { current, cards: screen.getByRole("list", { name: "Negozi" }) };
  };

  it("are one card, the fullest first, and the one in use says there is a fuller one", async () => {
    const { current, cards } = await list([inUse, online, store(2)]);
    expect(current).toHaveTextContent("«Esselunga online, prezzi indicativi» è più completo: 2500 cibi con prezzo.");
    const rows = within(within(cards).getByRole("list", { name: "Negozi Esselunga" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Il più completo");
    expect(rows[0]).toHaveTextContent("È il sito della catena");
    expect(within(rows[1]!).getByText("In uso")).toBeInTheDocument();
  });

  it("are never cut in two by «Mostra altri»", async () => {
    const singles = Array.from({ length: 8 }, (_, i) => store(i + 10, { coverage: prices(3000) }));
    const { cards } = await list([...singles, inUse, online, chain(2, "Esselunga Altro Borgo", 10), store(30)]);
    expect(within(within(cards).getByRole("list", { name: "Negozi Esselunga" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Ne vedi 11 su 12", { selector: "[role=status]" })).toBeInTheDocument();
  });

  it("an area's online catalogue of no chain is not called a chain's site, and says how one gets the shopping", async () => {
    const { cards } = await list([inUse, store(3, { channel: "online", fulfillment: "delivery" })]);
    const row = within(cards).getByText("Negozio 3").closest("li")!;
    expect(row).toHaveTextContent("Catalogo online per questa area.");
    expect(row).toHaveTextContent("Consegna");
    expect(row).not.toHaveTextContent("sito della catena");
  });
});

it("the nearby shops are nine at a time, and another search starts again from nine", async () => {
  const items: NearbyResult["items"] = Array.from({ length: 13 }, (_, i) => ({
    osmId: `node/${i + 1}`,
    name: `Vicino ${i + 1}`,
    brand: null,
    chain: null,
    kind: "supermarket",
    address: null,
    city: null,
    postalCode: null,
    distanceMeters: 100 * (i + 1),
    contextId: null,
    hasPrices: true,
  }));
  open(
    {
      "GET /me": () => json(account),
      "GET /sales-contexts": () => json({ items: [] }),
      "POST /nearby-stores/search": () =>
        json({
          origin: { kind: "place", label: "Borgo Finto" },
          alternatives: [],
          radiusKm: 2,
          items,
          truncated: false,
          dataFetchedAt: "2026-12-17T10:00:00.000Z",
          attribution: { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright", licence: "ODbL" },
        } satisfies NearbyResult),
    },
    "/negozi",
  );
  await userEvent.type(await screen.findByLabelText("Comune, indirizzo o CAP", {}, { timeout: 5000 }), "Borgo Finto{Enter}");
  const rows = async () => within(await screen.findByRole("list", { name: "Negozi vicini" })).getAllByRole("listitem");
  expect(await rows()).toHaveLength(9);
  expect(screen.getByText("13 negozi trovati")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Mostra altri negozi vicini" }));
  expect(await rows()).toHaveLength(13);
  expect((await rows())[9]).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Mostra altri negozi vicini" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "5 km" }));
  await waitFor(async () => expect(await rows()).toHaveLength(9));
});

describe("the only store with prices, for who never chose one", () => {
  const HINT = /è l'unico negozio con i prezzi/;
  const none = { pricedProducts: 0, lastObservedAt: null };
  const stores = { "GET /sales-contexts": () => json({ items: [store(0), store(1, { coverage: none })] }) };

  it("is in use in the list of stores, and «Non usare un negozio» lasts", async () => {
    open(stores, "/negozi");
    const current = await screen.findByRole("region", { name: "Il tuo negozio" }, { timeout: 5000 });
    expect(current).toHaveTextContent("Bottega di prova");
    expect(within(current).getByText(HINT)).toBeInTheDocument();
    expect(localStorage.getItem("bohfame.salesContextId")).toBeNull();

    await userEvent.click(within(current).getByRole("button", { name: "Cambia negozio" }));
    await userEvent.click(screen.getByRole("button", { name: "Non usare un negozio" }));
    expect(localStorage.getItem("bohfame.salesContextId")).toBe("");
    // Back among the others, and still not in use with the stores already read.
    expect(await screen.findByRole("button", { name: "Usa Bottega di prova per le stime" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Il tuo negozio" })).toBeNull();
  });

  it("is in use on its own page too, until the choice is «none»", async () => {
    open(stores);
    expect(await screen.findByText("In uso per le stime", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Usa questo negozio" })).toBeNull();
    act(() => writePreference("salesContextId", ""));
    expect(await screen.findByRole("button", { name: "Usa questo negozio" })).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("without the sentence once it is chosen", async () => {
    writePreference("salesContextId", ID);
    open(stores);
    expect(await screen.findByText("In uso per le stime", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
