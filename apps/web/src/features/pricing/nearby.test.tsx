import type { Me, NearbyResult, SalesContext } from "@boh/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { writePreference } from "../../lib/preferences.ts";
import { apiError, json as jsonResponse, renderRoutes, stubApi } from "../../test-utils.tsx";
import { distanceLabel, offerLabel } from "./labels.ts";
import { matchingStores } from "./StoreFinder.tsx";

const ACCOUNT_ME: Me = {
  principalId: "55555555-5555-4555-8555-555555555555",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
  personalVoice: false,
};

const RESULT: NearbyResult = {
  origin: { kind: "position", label: null },
  alternatives: [],
  radiusKm: 2,
  items: [
    {
      osmId: "node/9000000001",
      name: "Esselunga",
      brand: "Esselunga",
      chain: "Esselunga",
      kind: "supermarket",
      address: "Via Finta 1",
      city: "Borgo Finto",
      postalCode: "20121",
      distanceMeters: 101,
      contextId: null,
      hasPrices: true,
    },
    {
      osmId: "node/9000000002",
      name: "Conad City",
      brand: "Conad",
      chain: "Conad",
      kind: "convenience",
      address: "Corso Inventato 12",
      city: null,
      postalCode: "20121",
      distanceMeters: 1468,
      contextId: null,
      hasPrices: false,
    },
  ],
  truncated: false,
  dataFetchedAt: "2026-12-17T10:00:00.000Z",
  attribution: { text: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright", licence: "ODbL" },
};

const CHOSEN: SalesContext = {
  id: "77777777-7777-4777-8777-777777777777",
  providerId: null,
  storeId: "88888888-8888-4888-8888-888888888888",
  retailerId: null, retailerName: "Esselunga",
  storeName: "Esselunga",
  address: "Via Finta 1",
  city: "Borgo Finto",
  postalCode: "20121",
  area: null,
  channel: "physical",
  fulfillment: "in_store",
  currency: "EUR",
  scope: "private",
  dataMode: "manual",
  osmId: "node/9000000001",
  coverage: { pricedProducts: 0, lastObservedAt: null },
};

type Call = { url: string; method: string; body: unknown };

function renderAt(path: string, opts: { me: Me | null; search?: (body: Record<string, unknown>) => Response }) {
  const calls: Call[] = [];
  let chosen = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
      if (url.endsWith("/meta")) return json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } });
      if (url.endsWith("/me")) return opts.me ? json(opts.me) : json({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401);
      if (url.endsWith("/nearby-stores/search")) return opts.search ? opts.search(body) : json(RESULT);
      if (url.endsWith("/nearby-stores/choose")) {
        chosen = true;
        return json(CHOSEN, 201);
      }
      if (url.endsWith(`/sales-contexts/${CHOSEN.id}`)) return json(CHOSEN);
      if (url.includes("/sales-contexts")) return json({ items: chosen ? [CHOSEN] : [] });
      return json({}, 404);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
  return { calls, searches: () => calls.filter((c) => c.url.endsWith("/nearby-stores/search")) };
}

function stubGeolocation(answer: { coords: { latitude: number; longitude: number } } | { code: number }) {
  const getCurrentPosition = vi.fn((ok: PositionCallback, fail: PositionErrorCallback) => {
    if ("coords" in answer) ok(answer as unknown as GeolocationPosition);
    else fail(answer as unknown as GeolocationPositionError);
  });
  Object.defineProperty(navigator, "geolocation", { value: { getCurrentPosition }, configurable: true });
  return getCurrentPosition;
}

beforeEach(() => {
  localStorage.clear();
  // A phone, unless the test says otherwise.
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("distanceLabel", () => {
  it("writes metres to the ten, then kilometres with a comma", () => {
    expect(distanceLabel(4)).toBe("10\u00a0m");
    expect(distanceLabel(101)).toBe("100\u00a0m");
    expect(distanceLabel(994)).toBe("990\u00a0m");
    expect(distanceLabel(996)).toBe("1\u00a0km");
    expect(distanceLabel(1468)).toBe("1,5\u00a0km");
  });
});

describe("matchingStores", () => {
  const priced = { ...CHOSEN, id: "p", storeName: "Bottega di Forlì", retailerName: null, address: null, city: "Forlì", postalCode: "47121", coverage: { pricedProducts: 3, lastObservedAt: null } };
  it("finds every word in the name or the place, whatever the accents, and puts the stores with prices first", () => {
    const ids = (text: string) => matchingStores([CHOSEN, priced], text).map((c) => c.id);
    expect(ids("")).toEqual(["p", CHOSEN.id]);
    expect(ids("forli bottega")).toEqual(["p"]);
    expect(ids("20121")).toEqual([CHOSEN.id]);
    expect(ids("lunga")).toEqual([CHOSEN.id]);
    expect(ids("esselunga forli")).toEqual([]);
  });
});

describe("offerLabel", () => {
  const now = new Date("2026-12-22T10:00:00Z");
  const promotion = { kind: "price_cut" as const, priceCents: 199, requiresLoyaltyCard: false, validFrom: null, validUntil: "2026-12-31T22:59:59.999Z", description: null, modeled: true };
  const price = { amountCents: 249, currency: "EUR" as const };

  it("says the price, the last day and the card, and nothing once it is over", () => {
    expect(offerLabel({ price, promotion }, now)!.replace(/\s/g, " ")).toBe("In offerta a 1,99 € fino al 31 dicembre");
    expect(offerLabel({ price: { ...price, amountCents: 199 }, promotion: { ...promotion, requiresLoyaltyCard: true }, offerOnly: true }, now)).toBe("In offerta fino al 31 dicembre, con carta");
    expect(offerLabel({ price, promotion: { ...promotion, description: "Sconto 20%" } }, now)).toBe("Sconto 20%");
    expect(offerLabel({ price, promotion }, new Date("2027-01-01T10:00:00Z"))).toBeNull();
    expect(offerLabel({ price, promotion: null }, now)).toBeNull();
  });
});

describe("Trova un negozio vicino", () => {
  it("is for accounts: a visitor sees the sign-in panel and no search", async () => {
    const geo = stubGeolocation({ code: 1 });
    renderAt("/negozi", { me: null });
    expect(await screen.findByText("Negozi e prezzi tuoi sono per chi ha un account", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Usa la mia posizione" })).not.toBeInTheDocument();
    expect(geo).not.toHaveBeenCalled();
  });

  it("asks for the position only on the click, sends it rounded, and chooses a store", async () => {
    const user = userEvent.setup();
    const geo = stubGeolocation({ coords: { latitude: 45.471234, longitude: 9.187456 } });
    const { calls, searches } = renderAt("/negozi", { me: ACCOUNT_ME });
    const locate = await screen.findByRole("button", { name: "Usa la mia posizione" }, { timeout: 5000 });
    expect(geo).not.toHaveBeenCalled();
    await user.click(locate);
    expect(geo).toHaveBeenCalledTimes(1);

    const list = await screen.findByRole("list", { name: "Negozi vicini" });
    expect(searches()[0]!.body).toEqual({ position: { lat: 45.471, lon: 9.187 }, label: null, radiusKm: 2 });
    expect(screen.getByRole("heading", { name: "Vicino a te" })).toBeInTheDocument();
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Esselunga");
    expect(rows[0]).toHaveTextContent("Via Finta 1 Borgo Finto");
    expect(rows[0]).toHaveTextContent("100 m");
    expect(rows[1]).toHaveTextContent("Conad Alimentari Corso Inventato 12");
    expect(rows[1]).toHaveTextContent("1,5 km");
    // One short line for screen readers; the list itself is not a live region.
    expect(screen.getByText("2 negozi trovati")).toHaveAttribute("role", "status");
    expect(list.closest("[aria-live]")).toBeNull();
    expect(screen.getByRole("link", { name: "© OpenStreetMap contributors" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    // A shop we have no prices for only exists: nothing to use, no price.
    expect(rows[1]).toHaveTextContent("Nessun prezzo");
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
    expect(screen.queryByText(/non sono automatici/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Usa Esselunga, Via Finta 1 per le stime" }));
    // The search goes away, and the focus is on the store with what to do next.
    const current = await screen.findByRole("region", { name: "Il tuo negozio" });
    await waitFor(() => expect(current).toHaveFocus());
    expect(current).toHaveTextContent("Esselunga");
    expect(current).toHaveTextContent("Qui non c'è ancora nessun prezzo");
    expect(within(current).getByRole("link", { name: "Inserisci un prezzo" })).toHaveAttribute("href", `/negozi/${CHOSEN.id}#prezzo`);
    expect(screen.queryByRole("list", { name: "Negozi vicini" })).toBeNull();
    expect(calls.find((c) => c.url.endsWith("/nearby-stores/choose"))!.body).toEqual({ osmId: "node/9000000001" });
    expect(localStorage.getItem("bohfame.salesContextId")).toBe(CHOSEN.id);
    // The position is never kept in the browser.
    expect(JSON.stringify({ ...localStorage })).not.toContain("45.47");
  });

  it("says what to do when the position is refused, without searching", async () => {
    const user = userEvent.setup();
    stubGeolocation({ code: 1 });
    const { searches } = renderAt("/negozi", { me: ACCOUNT_ME });
    await user.click(await screen.findByRole("button", { name: "Usa la mia posizione" }, { timeout: 5000 }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Non abbiamo il permesso di usare la posizione");
    expect(searches()).toHaveLength(0);
  });

  it("searches a typed place only on «Cerca», offers the other places, and keeps the place for a new radius", async () => {
    const user = userEvent.setup();
    const withAlternatives: NearbyResult = {
      ...RESULT,
      origin: { kind: "place", label: "Borgo Finto, Milano" },
      alternatives: [{ label: "Borgo Finto, Asti", position: { lat: 44.6, lon: 8.27 } }],
    };
    const { searches } = renderAt("/negozi", {
      me: ACCOUNT_ME,
      search: (body) => new Response(JSON.stringify({ ...withAlternatives, radiusKm: body.radiusKm })),
    });
    const input = await screen.findByLabelText("Comune, indirizzo o CAP", {}, { timeout: 5000 });
    await user.type(input, "Borgo Finto");
    // No search while typing: Nominatim forbids autocomplete.
    expect(searches()).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Cerca" }));
    expect(await screen.findByRole("heading", { name: "Vicino a Borgo Finto, Milano" })).toBeInTheDocument();
    expect(searches()[0]!.body).toEqual({ place: "Borgo Finto", radiusKm: 2 });

    await user.click(screen.getByRole("button", { name: "5 km" }));
    await waitFor(() => expect(searches()).toHaveLength(2));
    expect(searches()[1]!.body).toEqual({ place: "Borgo Finto", radiusKm: 5 });

    await user.click(await screen.findByRole("button", { name: "Borgo Finto, Asti" }));
    await waitFor(() => expect(searches()).toHaveLength(3));
    expect(searches()[2]!.body).toEqual({ position: { lat: 44.6, lon: 8.27 }, label: "Borgo Finto, Asti", radiusKm: 5 });
  });

  it("shows the server's words when a place is not found", async () => {
    const user = userEvent.setup();
    renderAt("/negozi", {
      me: ACCOUNT_ME,
      search: () =>
        new Response(
          JSON.stringify({
            error: { code: "VALIDATION_FAILED", message: "Non troviamo questo posto. Prova con il nome del comune o con il CAP.", fieldErrors: { place: ["Posto non trovato"] }, retryable: false, requestId: "r" },
          }),
          { status: 422 },
        ),
    });
    await user.type(await screen.findByLabelText("Comune, indirizzo o CAP", {}, { timeout: 5000 }), "Nessunposto{Enter}");
    expect(await screen.findByText("Non troviamo questo posto. Prova con il nome del comune o con il CAP.")).toBeInTheDocument();
  });

  it("says when nothing is near, and suggests a wider radius", async () => {
    const user = userEvent.setup();
    stubGeolocation({ coords: { latitude: 44.6, longitude: 8.27 } });
    renderAt("/negozi", { me: ACCOUNT_ME, search: () => new Response(JSON.stringify({ ...RESULT, items: [] })) });
    await user.click(await screen.findByRole("button", { name: "Usa la mia posizione" }, { timeout: 5000 }));
    expect(await screen.findByText("Nessun negozio entro 2 km")).toBeInTheDocument();
    expect(screen.getByText(/Prova a cercare più lontano/)).toBeInTheDocument();
  });
});

describe("the chosen store on «Boh, negozio e prezzi»", () => {
  function renderStores(store: () => Response | Promise<Response>, path = "/negozi", over: Parameters<typeof stubApi>[0] = {}) {
    writePreference("salesContextId", CHOSEN.id);
    stubApi({
      "GET /meta": () => jsonResponse({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
      "GET /me": () => jsonResponse(ACCOUNT_ME),
      "GET /sales-contexts": () => jsonResponse({ items: [] }),
      [`GET /sales-contexts/${CHOSEN.id}`]: store,
      ...over,
    });
    renderRoutes(routes, path);
  }

  it("is kept when it can't be loaded (offline in the shop), with a way to try again", async () => {
    renderStores(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await screen.findByText(/Non riusciamo a raggiungere il servizio/, {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
    expect(localStorage.getItem("bohfame.salesContextId")).toBe(CHOSEN.id);
  });

  it("«Non usare un negozio» saves «none», which is not the same as never having chosen", async () => {
    const user = userEvent.setup();
    renderStores(() => jsonResponse(CHOSEN));
    const change = await screen.findByRole("button", { name: "Cambia negozio" }, { timeout: 8000 });
    // The way to another store is closed until it is asked for.
    expect(screen.queryByRole("button", { name: "Usa la mia posizione" })).toBeNull();
    await user.click(change);
    await user.click(screen.getByRole("button", { name: "Non usare un negozio" }));
    expect(localStorage.getItem("bohfame.salesContextId")).toBe("");
    expect(screen.queryByRole("region", { name: "Il tuo negozio" })).toBeNull();
    await waitFor(() => expect(screen.getByRole("region", { name: "Dove fai la spesa?" })).toHaveFocus());
  });

  it("«Trova un negozio vicino», from the other pages, opens the search with a store in use too", async () => {
    renderStores(() => jsonResponse(CHOSEN), "/negozi#vicini");
    expect(await screen.findByRole("button", { name: "Usa la mia posizione" }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cambia negozio" })).toHaveAttribute("aria-expanded", "true");
  });

  it("with room for two columns the other stores stand beside it, without a button to open them", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: media === "(min-width: 768px)", addEventListener: () => {}, removeEventListener: () => {} }));
    renderStores(() => jsonResponse(CHOSEN));
    expect(await screen.findByRole("region", { name: "Il tuo negozio" }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Scegli un altro negozio" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cambia negozio" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Non usare un negozio" })).toHaveLength(1);
  });

  it("once used, the search stays open when the screen gets narrow", async () => {
    let wide = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      get matches() {
        return wide && media === "(min-width: 768px)";
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }));
    renderStores(() => jsonResponse(CHOSEN));
    await userEvent.type(await screen.findByLabelText("Comune, indirizzo o CAP", {}, { timeout: 8000 }), "Borgo");
    act(() => {
      wide = false;
      listeners.forEach((l) => l());
    });
    expect(screen.getByLabelText("Comune, indirizzo o CAP")).toHaveValue("Borgo");
    expect(screen.getByRole("button", { name: "Cambia negozio" })).toHaveAttribute("aria-expanded", "true");
  });

  it("doesn't say there are no stores when the list could not be read", async () => {
    renderStores(() => jsonResponse(CHOSEN), "/negozi#vicini", {
      "GET /me": () => jsonResponse({ error: { code: "SESSION_REQUIRED", message: "x", fieldErrors: {}, retryable: true, requestId: "r" } }, 401),
      "GET /sales-contexts": () => Promise.reject(new TypeError("Failed to fetch")),
    });
    expect(await screen.findByRole("button", { name: "Riprova" }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByText("Nessun negozio per ora")).toBeNull();
  });

  it("is forgotten when it no longer exists", async () => {
    renderStores(() => apiError(404, "NOT_FOUND", "Non trovato."));
    await screen.findByRole("heading", { name: "Boh, negozio e prezzi" }, { timeout: 8000 });
    await waitFor(() => expect(localStorage.getItem("bohfame.salesContextId")).toBe(""));
  });
});
