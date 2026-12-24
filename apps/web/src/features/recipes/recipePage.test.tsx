import type { IngredientLine, Me, Quote, RecipeDetail, SalesContext, UnresolvedReason } from "@boh/contracts";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RECIPE = id(1);
const STORE = id(9);
const versionRef = { id: id(2), revision: 1, createdAt: "2026-12-18T10:00:00.000Z" };
const ME: Me = {
  principalId: id(5),
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: "persona@example.com" },
  personalVoice: false,
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const line = (n: number, name: string, over: Partial<IngredientLine> = {}): IngredientLine => ({
  id: id(100 + n),
  position: n,
  rawText: name,
  section: null,
  name,
  ingredient: { id: id(200 + n), name },
  resolutionStatus: "confirmed",
  quantityKind: "unspecified",
  quantityMin: null,
  quantityMax: null,
  unit: null,
  unitText: null,
  preparationNote: null,
  optional: false,
  alternativeGroup: null,
  scaling: "manual",
  review: null,
  ...over,
});
const unknown = { ingredient: null, resolutionStatus: "unresolved" } as const;

const recipe = (over: object = {}) =>
  ({
    id: RECIPE,
    slug: "riso",
    title: "Riso al forno",
    description: null,
    visibility: "public",
    status: "ready",
    isOwn: false,
    isFavorite: false,
    attribution: { sourceKey: "own", sourceName: "Boh, fame.", author: null, url: null },
    imageUrl: "https://immagini.example/piatto.jpg",
    imageAlt: "Il piatto pronto",
    categories: ["primi"],
    difficulty: "easy",
    times: { prepMinutes: 15, cookMinutes: 20, restMinutes: 30, activeMinutes: null, totalMinutes: 35, totalIsDerived: false },
    yield: { raw: "4 persone", kind: "servings", value: "4" },
    version: 0,
    currentVersion: versionRef,
    shownVersion: versionRef,
    versions: [versionRef],
    occasions: [],
    attributes: [],
    ingredients: [line(1, "sale"), line(2, "Salsa Zorbax", unknown), line(3, "pepe", { quantityKind: "to_taste", scaling: "to_taste" })],
    steps: [],
    dietary: { status: "unverified", contains: [], notes: [], unrecognised: ["Salsa Zorbax"] },
    capabilities: { canEdit: false, canScale: true, canShowInstructions: true, canShowImage: true, canEstimateCost: true },
    ...over,
  }) as unknown as RecipeDetail;

const store: SalesContext = {
  id: STORE,
  providerId: null,
  storeId: null,
  retailerId: null, retailerName: null,
  storeName: "Bottega di prova",
  address: null,
  city: "Borgo Finto",
  postalCode: null,
  area: null,
  channel: "physical",
  fulfillment: "in_store",
  currency: "EUR",
  scope: "public",
  dataMode: "manual",
  osmId: null,
};

const metric = (coveredGroups: number, totalGroups: number, cents: number, reason: UnresolvedReason = "no_product") => ({
  knownSubtotalCents: cents,
  totalCents: coveredGroups === totalGroups ? cents : null,
  estimatedTotalCents: null,
  coverage: coveredGroups === totalGroups ? "complete" : "partial",
  coveredGroups,
  totalGroups,
  freshness: "fresh",
  unresolved: Array.from({ length: totalGroups - coveredGroups }, (_, i) => ({ requirementId: `r${i}`, metric: "missing_purchase", reason })),
});
const quote = (m: ReturnType<typeof metric>) =>
  ({
    quoteId: id(300),
    engineVersion: "0",
    dataMode: "manual",
    createdAt: "2026-12-23T10:00:00.000Z",
    recheckAfter: "2026-12-24T10:00:00.000Z",
    context: { salesContextId: STORE, storeName: "Bottega di prova", city: "Borgo Finto", channel: "physical", fulfillment: "in_store", currency: "EUR", scope: "public" },
    recipes: [],
    pantry: null,
    loyaltyEligibility: false,
    costs: { consumption: m, fullPurchase: m, missingPurchase: m },
    budget: null,
    extras: { extraMin: 0, extraMax: 0 },
    requirements: [],
    purchaseLines: [],
    excluded: [],
    unresolvedRequirements: [],
    assumptions: [],
    availability: "unknown",
  }) as unknown as Quote;

async function open(r: RecipeDetail, { signedIn = true, onQuote = () => json(quote(metric(3, 3, 640))), onPantries = () => json({ items: [] }) }: { signedIn?: boolean; onQuote?: Handler; onPantries?: Handler } = {}) {
  const api = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => (signedIn ? json(ME) : json({ error: { code: "UNAUTHENTICATED", message: "", fieldErrors: {}, retryable: false, requestId: "r" } }, 401)),
    "POST /sessions/guest": () => json({ ...ME, kind: "guest", account: null }),
    [`GET /recipes/${RECIPE}`]: () => json(r),
    "GET /sales-contexts": () => json({ items: [store] }),
    "GET /shopping-lists": () => json([]),
    "GET /pantries": onPantries,
    "GET /houses": () => json({ items: [], maxHouses: 0 }),
    "POST /quotes": onQuote,
  });
  renderRoutes(routes, `/ricette/${RECIPE}/riso`, { staleTime: 30_000 });
  // The recipe page is a lazy chunk: on a busy machine it takes more than the default 1 s.
  await screen.findByRole("heading", { level: 1, name: r.title }, { timeout: 8000 });
  return api;
}
const cost = () => screen.getByRole("region", { name: "Costo" });
const row = () => cost().querySelector("summary")!;
const quotes = (api: Awaited<ReturnType<typeof open>>) => api.mock.calls.filter(([url]) => url.endsWith("/quotes")).length;

beforeEach(() => {
  writePreference("salesContextId", null);
  writePreference("pantryId", null);
});
afterEach(() => vi.unstubAllGlobals());

describe("the recipe page", { timeout: 20_000 }, () => {
  it("a photo that doesn't load leaves the drawing in its place", async () => {
    await open(recipe());
    fireEvent.error(screen.getByRole("img", { name: "Il piatto pronto" }));
    expect(screen.queryByRole("img", { name: "Il piatto pronto" })).toBeNull();
    // Laid out like a recipe without a photo, not with a big empty frame.
    expect(document.querySelector("[data-picture]")).toHaveAttribute("data-picture", "art");
  });

  it("without a photo there is the drawing, and everything else is there", async () => {
    await open(recipe({ imageUrl: null, imageAlt: null }));
    expect(document.querySelector("[data-picture]")).toHaveAttribute("data-picture", "art");
    expect(document.querySelector("[data-picture] img")).toBeNull();
    expect(screen.getByText("35 min, più 30 min di riposo")).toBeInTheDocument();
  });

  it("a number without a unit: says so, keeps the written doses, and who may edit goes to set it", async () => {
    const bare = { yield: { raw: "32", kind: "unknown", value: null } };
    const capabilities = { canEdit: true, canScale: false, canShowInstructions: true, canShowImage: true, canEstimateCost: true };
    await open(recipe({ ...bare, capabilities }));
    expect(screen.getByText("32, senza unità")).toBeInTheDocument();
    expect(screen.getByText(/La ricetta dice solo «32»: non sappiamo se sono persone o pezzi/)).toBeInTheDocument();
    expect(screen.queryByText(/32 persone/)).toBeNull();
    expect(screen.getByRole("link", { name: "Scegli persone o pezzi" })).toHaveAttribute("href", `/ricette/${RECIPE}/modifica`);
  });

  it("who can't edit it only reads that the number has no unit", async () => {
    await open(recipe({ yield: { raw: "32", kind: "unknown", value: null }, capabilities: { canEdit: false, canScale: false, canShowInstructions: true, canShowImage: true, canEstimateCost: true } }));
    expect(screen.getByText(/La ricetta dice solo «32»/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Scegli persone o pezzi" })).toBeNull();
  });

  it("in a room, the same top with that room's copy", async () => {
    const ROOM = id(7);
    stubApi({
      "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
      "GET /me": () => json(ME),
      [`GET /rooms/${ROOM}/recipes/${versionRef.id}`]: () => json(recipe({ steps: null, dietary: null })),
    });
    renderRoutes(routes, `/gruppi/${ROOM}/ricette/${versionRef.id}`, { staleTime: 30_000 });
    await screen.findByRole("heading", { level: 1, name: "Riso al forno" }, { timeout: 8000 });
    expect(document.querySelector("[data-picture]")).toHaveAttribute("data-picture", "photo");
    expect(screen.getByRole("img", { name: "Il piatto pronto" })).toBeInTheDocument();
    expect(screen.getByText("35 min, più 30 min di riposo")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Costo" })).toBeNull();
    // Nobody's allergies are at stake here: the line says what it is, without the warning colour.
    expect(screen.getByText("ingrediente non riconosciuto").className).not.toContain("lineToCheck");
  });

  it("a site that signs with its own name is written once, a real author stays beside it", async () => {
    const from = (author: string) => recipe({ attribution: { sourceKey: "giallozafferano", sourceName: "GialloZafferano", author, url: "https://ricette.example/Riso.html" } });
    await open(from(" Giallozafferano "));
    expect(screen.getByText(/^Da GialloZafferano/)).toHaveTextContent(/^Da GialloZafferano( · (?!Giallo).*)?$/);
    expect(screen.getByText(/^Importata da GialloZafferano\. /)).toBeInTheDocument();
    cleanup();
    await open(from("Autrice Finta"));
    expect(screen.getByText(/^Da GialloZafferano · Autrice Finta/)).toBeInTheDocument();
    expect(screen.getByText(/^Importata da GialloZafferano, di Autrice Finta\. /)).toBeInTheDocument();
  });

  it("says who the recipe is written for, in words, even when the source gives a bare number", async () => {
    await open(recipe({ yield: { raw: "6", kind: "servings", value: "6" } }));
    expect(screen.getByText("Ricetta per").nextElementSibling).toHaveTextContent(/^6 persone$/);
    expect(screen.queryByText("Resa originale")).toBeNull();
  });

  it("the total says the rest the source left out, once", async () => {
    await open(recipe());
    expect(screen.getByText("35 min, più 30 min di riposo")).toBeInTheDocument();
    expect(screen.queryByText("Riposo")).toBeNull();
  });

  it("names the unrecognised lines and marks them in the list; a missing dose is no second line", async () => {
    await open(recipe());
    expect(screen.getByText(/Non riconosciamo un ingrediente/)).toHaveTextContent("«Salsa Zorbax»");
    const item = (name: string) => screen.getByText(name, { selector: "li span" }).closest("li")!;
    expect(item("sale")).toHaveTextContent(/^–quantità non indicatasale$/);
    expect(within(item("Salsa Zorbax")).getByText("ingrediente non riconosciuto").className).toContain("lineToCheck");
    expect(item("pepe")).toHaveTextContent(/^q\.b\.pepe$/);
  });
});

describe("the cost row", { timeout: 20_000 }, () => {
  it("closed without a store: says so, and choosing one inside gives the answer in the row", async () => {
    await open(recipe());
    await waitFor(() => expect(row()).toHaveTextContent("Scegli un negozio"));
    expect(cost().querySelector("details")).not.toHaveAttribute("open");
    expect(row()).not.toHaveTextContent("€");
    await userEvent.click(row());
    await userEvent.click(within(cost()).getByRole("button", { name: /Negozio/ }));
    await userEvent.click(await screen.findByRole("option", { name: /Bottega di prova/ }));
    await waitFor(() => expect(row()).toHaveTextContent(/Circa 6,40.€ · .*Bottega di prova/));
  });

  it("missing prices are counted, never shown as a total or a zero", async () => {
    writePreference("salesContextId", STORE);
    await open(recipe(), { onQuote: () => json(quote(metric(0, 3, 0))) });
    await waitFor(() => expect(row()).toHaveTextContent("Mancano 3 prezzi su 3"));
    expect(row()).not.toHaveTextContent("€");
  });

  it("is a heading of the page, so «Da confermare» has one above it", async () => {
    await open(recipe());
    expect(within(cost()).getByRole("heading", { level: 2, name: "Costo" })).toBeInTheDocument();
  });

  it("waits for the chosen pantry before asking for a price", async () => {
    writePreference("salesContextId", STORE);
    writePreference("pantryId", id(50));
    let answer!: (r: Response) => void;
    const api = await open(recipe(), { onPantries: () => new Promise<Response>((resolve) => (answer = resolve)) });
    await waitFor(() => expect(row()).toHaveTextContent(/Calcolo….*Bottega di prova/));
    // Longer than the pause after a change of the choices.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(quotes(api)).toBe(0);
    expect(row()).toHaveTextContent("Calcolo…");
    answer(json({ items: [{ id: id(50), name: "Casa di prova", version: 0 }] }));
    await waitFor(() => expect(row()).toHaveTextContent(/Circa 6,40/), { timeout: 4000 });
    const [, init] = api.mock.calls.find(([url]) => url.endsWith("/quotes"))!;
    expect(JSON.parse(String(init!.body))).toMatchObject({ pantryId: id(50) });
  });

  it("keeps the chosen pantry when the pantries can't be read", async () => {
    writePreference("salesContextId", STORE);
    writePreference("pantryId", id(50));
    await open(recipe(), { onPantries: () => json({ error: { code: "FORBIDDEN", message: "", fieldErrors: {}, retryable: false, requestId: "r" } }, 400) });
    await waitFor(() => expect(row()).toHaveTextContent(/Circa 6,40/), { timeout: 4000 });
    expect(readPreference("pantryId")).toBe(id(50));
  });

  it("a visitor asks for the estimate: no request before, and the focus goes to the answer", async () => {
    writePreference("salesContextId", STORE);
    const api = await open(recipe(), { signedIn: false });
    await waitFor(() => expect(row()).toHaveTextContent("Da calcolare"));
    expect(quotes(api)).toBe(0);
    await userEvent.click(row());
    await userEvent.click(within(cost()).getByRole("button", { name: "Calcola il costo" }));
    await waitFor(() => expect(row()).toHaveTextContent(/Circa 6,40/));
    expect(cost()).toContainElement(document.activeElement as HTMLElement);
  });

  it("with the row closed, new servings announce the new cost", async () => {
    writePreference("salesContextId", STORE);
    let cents = 640;
    await open(recipe(), { onQuote: () => json(quote(metric(3, 3, cents))) });
    await waitFor(() => expect(row()).toHaveTextContent(/Circa 6,40/));
    const status = () => cost().querySelector('[role="status"]')!;
    expect(status()).toHaveTextContent("");
    cents = 960;
    const field = screen.getByRole("textbox", { name: "Per quante persone?" });
    await userEvent.clear(field);
    await userEvent.type(field, "6{Enter}");
    await waitFor(() => expect(status()).toHaveTextContent(/Costo: Circa 9,60/), { timeout: 4000 });
  });

  it("a recipe that can't be priced has nothing to open", async () => {
    await open(recipe({ capabilities: { ...recipe().capabilities, canEstimateCost: false } }));
    expect(cost()).toHaveTextContent("non possiamo stimarne il costo");
    expect(cost().querySelector("details")).toBeNull();
  });
});
