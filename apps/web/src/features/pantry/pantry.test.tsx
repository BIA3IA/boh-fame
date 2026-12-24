import type { BarcodeLookup, PantryDetail, PantryLot } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { spacedCode } from "../barcode/code.ts";
import { syntheticCode, wrongCheck } from "../barcode/fakes.ts";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";

const PANTRY = "11111111-1111-4111-8111-111111111111";
const HOUSE = "22222222-2222-4222-8222-222222222222";
const SALT = "33333333-3333-4333-8333-333333333333";
const OIL = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-12-19T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const lot = (id: string, name: string, over: Partial<PantryLot> = {}): PantryLot => ({
  id,
  ingredient: { id: `${id.slice(0, 8)}-0000-4000-8000-000000000000`, name },
  quantityState: "known",
  quantity: { value: "500", unit: "g" },
  storage: null,
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  expired: false,
  note: null,
  declaredAllergens: null, allergensAttribution: null,
  lastEvent: null,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

const LOTS = [
  lot("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "farina"),
  lot("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "riso"),
  lot("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "zucchero"),
];

const pantry = (over: Partial<PantryDetail> = {}): PantryDetail => ({
  id: PANTRY,
  name: "Dispensa di casa",
  owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" },
  canDelete: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  lots: LOTS,
  ...over,
});

function renderPantry(handlers: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  let current = pantry();
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /ingredients/basics": () =>
      json({
        items: [
          { id: SALT, name: "sale" },
          { id: OIL, name: "olio" },
        ],
      }),
    [`GET /pantries/${PANTRY}`]: () => json(current),
    [`GET /pantries/${PANTRY}/outlook`]: () => json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] }),
    ...handlers,
  });
  const utils = renderRoutes(routes, `/dispense/${PANTRY}`);
  return { ...utils, fetchMock, setPantry: (p: PantryDetail) => (current = p) };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("house pantry while it refreshes", { timeout: 20_000 }, () => {
  it("keeps an open editor and what you typed when the poll brings a new version", async () => {
    const user = userEvent.setup();
    const { client, setPantry } = renderPantry();
    await user.click(await screen.findByRole("button", { name: "Correggi riso" }, LAZY));
    const amount = screen.getByLabelText("Quantità");
    await user.clear(amount);
    await user.type(amount, "750");

    // Someone else in the house changes another row: the poll brings new versions.
    setPantry(pantry({ version: 2, lots: LOTS.map((l) => (l.ingredient.name === "farina" ? { ...l, version: 2, quantity: { value: "200", unit: "g" } } : { ...l, version: 2 })) }));
    await act(() => client.refetchQueries({ queryKey: ["pantries", PANTRY] }));
    await screen.findByText("200 g");

    expect(screen.getByLabelText("Quantità")).toHaveValue("750");
    expect(screen.getByRole("button", { name: "Correggi riso" })).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the name you are typing while you rename it", async () => {
    const user = userEvent.setup();
    const { client, setPantry } = renderPantry();
    await screen.findByRole("heading", { level: 1, name: "Boh, dispensa: Dispensa di casa" }, LAZY);
    await user.click(screen.getByRole("button", { name: "Altre azioni sulla dispensa" }));
    await user.click(screen.getByRole("menuitem", { name: "Rinomina" }));
    const name = screen.getByLabelText("Nome");
    await user.clear(name);
    await user.type(name, "Dispensa nuova");

    setPantry(pantry({ version: 2, lots: LOTS.slice(0, 2) }));
    await act(() => client.refetchQueries({ queryKey: ["pantries", PANTRY] }));
    await waitFor(() => expect(screen.queryByText("zucchero")).toBeNull());
    expect(screen.getByLabelText("Nome")).toHaveValue("Dispensa nuova");
  });
});

describe("house pantry: a conflict while editing", { timeout: 20_000 }, () => {
  it("after «modificato in un'altra scheda» the form starts from the new version, and saving works", async () => {
    const user = userEvent.setup();
    const bodies: Array<{ expectedVersion: number; quantity: { value: string } | null }> = [];
    const riso = LOTS[1]!;
    const { setPantry } = renderPantry({
      [`PATCH /pantries/${PANTRY}/lots/${riso.id}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as (typeof bodies)[number];
        bodies.push(body);
        if (body.expectedVersion !== 2) return apiError(409, "VERSION_CONFLICT", "Versione vecchia.");
        return json(pantry({ version: 3, lots: LOTS.map((l) => (l.id === riso.id ? { ...l, version: 3, quantity: { value: body.quantity!.value, unit: "g" } } : l)) }));
      },
    });
    await user.click(await screen.findByRole("button", { name: "Correggi riso" }, LAZY));
    // Meanwhile someone else sets riso to 300 g (version 2): the next read brings it.
    setPantry(pantry({ lots: LOTS.map((l) => (l.id === riso.id ? { ...l, version: 2, quantity: { value: "300", unit: "g" } } : l)) }));
    const amount = screen.getByLabelText("Quantità");
    await user.clear(amount);
    await user.type(amount, "750");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("modificato in un'altra scheda");
    await waitFor(() => expect(screen.getByLabelText("Quantità")).toHaveValue("300"));

    await user.clear(screen.getByLabelText("Quantità"));
    await user.type(screen.getByLabelText("Quantità"), "750");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.queryByLabelText("Quantità")).toBeNull());
    expect(bodies.map((b) => b.expectedVersion)).toEqual([1, 2]);
    expect(screen.getByText("750 g")).toBeInTheDocument();
  });
});

describe("pantry focus", { timeout: 20_000 }, () => {
  it("a basic chip keeps focus while it is added and once it is in the pantry", async () => {
    const user = userEvent.setup();
    const add = deferred<Response>();
    const { setPantry } = renderPantry({ [`POST /pantries/${PANTRY}/lots`]: () => add.promise });
    // With food in the pantry the basics are folded away, under the staples.
    await user.click(await screen.findByText("Le basi", {}, LAZY));
    const chip = (name: string, pressed: boolean) => within(screen.getByRole("region", { name: "Segna quelle che hai in casa" })).getByRole("button", { name, pressed });
    const salt = await waitFor(() => chip("sale", false));
    await user.click(salt);
    expect(salt).toHaveFocus();
    expect(salt).toHaveAttribute("aria-disabled", "true");
    // The other chips stay reachable too.
    expect(chip("olio", false)).not.toBeDisabled();

    const withSalt = pantry({ lots: [...LOTS, lot("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "sale", { ingredient: { id: SALT, name: "sale" }, quantityState: "present_unknown", quantity: null })] });
    setPantry(withSalt);
    await act(async () => add.resolve(json(withSalt, 201)));
    await waitFor(() => expect(chip("sale", true)).toHaveFocus());
  });

  it("«Togli dalla dispensa» moves focus to the next row, and to the heading after the last one", async () => {
    const user = userEvent.setup();
    let lots = LOTS;
    const { setPantry } = renderPantry({
      "DELETE /pantries/11111111-1111-4111-8111-111111111111/lots/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": () => {
        lots = lots.filter((l) => l.ingredient.name !== "riso");
        setPantry(pantry({ lots }));
        return new Response(null, { status: 204 });
      },
      "DELETE /pantries/11111111-1111-4111-8111-111111111111/lots/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": () => {
        lots = lots.filter((l) => l.ingredient.name !== "farina");
        setPantry(pantry({ lots }));
        return new Response(null, { status: 204 });
      },
      "DELETE /pantries/11111111-1111-4111-8111-111111111111/lots/cccccccc-cccc-4ccc-8ccc-cccccccccccc": () => {
        lots = lots.filter((l) => l.ingredient.name !== "zucchero");
        setPantry(pantry({ lots }));
        return new Response(null, { status: 204 });
      },
    });
    // Removing is in the correction (frigo.md §4.3): «Togli dalla dispensa».
    const removeLot = async (name: string) => {
      await user.click(await screen.findByRole("button", { name: `Correggi ${name}` }, LAZY));
      await user.click(within(screen.getByRole("form", { name: `Correggi ${name}` })).getByRole("button", { name: "Togli dalla dispensa" }));
    };
    await removeLot("riso");
    await waitFor(() => expect(screen.queryByText("riso")).toBeNull());
    // The next row, on its pencil: a second Enter must not finish another food.
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi zucchero" })).toHaveFocus());

    await removeLot("zucchero");
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi farina" })).toHaveFocus());

    await removeLot("farina");
    const heading = await screen.findByRole("heading", { name: /In dispensa/ });
    await waitFor(() => expect(heading).toHaveFocus());
    // Nothing left: no «0» next to the title, the empty state says it.
    expect(heading).toHaveTextContent(/^In dispensa$/);
  });
});

describe("«Aggiungi con il codice» (codice-a-barre.md §1)", { timeout: 20_000 }, () => {
  const RISO = { ingredientId: LOTS[1]!.ingredient.id, name: "riso" };
  const off = (n: number) => ({ providerKey: "open-food-facts", label: "Open Food Facts", licence: "ODbL", url: `https://world.openfoodfacts.org/product/${syntheticCode(n)}` });
  const answer = (n: number, over: Partial<BarcodeLookup> = {}): BarcodeLookup => ({
    code: syntheticCode(n),
    kind: "gtin",
    outcome: "found",
    product: {
      productId: null,
      name: "riso di prova",
      brand: "Marca Finta",
      packageLabel: "1 kg",
      netQuantity: { value: "1", unit: "kg" },
      source: "open_food_facts",
      providerKey: null,
      attribution: off(n),
      declaredAllergens: { contains: ["latte"], mayContain: ["soia"], incomplete: false },
      allergensAttribution: off(n),
      fetchedAt: NOW,
    },
    food: { proposal: { ...RISO, reason: "name" }, isFood: null, needsConfirmation: true, allergenWarning: null, candidates: [] },
    prices: [],
    ...over,
  });
  const unknown = (n: number, over: Partial<BarcodeLookup> = {}) =>
    answer(n, { outcome: "not_found", product: null, food: { proposal: null, isFood: null, needsConfirmation: true, allergenWarning: null, candidates: [] }, ...over });

  /** The pantry with its reader open; what is sent to the server is kept in `sent`. */
  async function openReader(lookup: () => Response | Promise<Response>, remember: () => Response = () => json({})) {
    const user = userEvent.setup();
    const sent: Array<{ what: string; body: Record<string, unknown> }> = [];
    const keep = (what: string, reply: () => Response | Promise<Response>) => (init?: RequestInit) => {
      sent.push({ what, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return reply();
    };
    const utils = renderPantry({
      "POST /barcode-lookups": keep("lookup", lookup),
      "PUT /barcode-foods": keep("remember", remember),
      [`POST /pantries/${PANTRY}/lots`]: keep("lot", () => json(pantry())),
      "GET /ingredients/suggest": () => json({ items: [{ id: RISO.ingredientId, name: "riso" }] }),
    });
    await user.click(await screen.findByRole("button", { name: "Aggiungi con il codice" }, LAZY));
    const type = async (code: string) => {
      const field = screen.getByLabelText("Numero del codice a barre");
      await user.clear(field);
      await user.type(field, code);
      await user.keyboard("{Enter}");
    };
    return { ...utils, user, sent, type };
  }

  it("shows the product, fills the form in, and saves the lot with its code and the choice", async () => {
    const { user, sent, type } = await openReader(() => json(answer(1)));
    await type(wrongCheck(syntheticCode(1)));
    expect(screen.getByRole("alert")).toHaveTextContent("L'ultima cifra non torna: ricontrolla il numero.");
    expect(sent).toEqual([]);

    await type(spacedCode(syntheticCode(1)));
    const card = await screen.findByRole("region", { name: "Riso di prova" });
    expect(card).toHaveFocus();
    expect(card).toHaveTextContent("Marca Finta");
    expect(card).toHaveTextContent("Secondo Open Food Facts dichiara latte e derivati; può contenere soia. Controlla comunque l'etichetta.");
    expect(within(card).getByRole("link", { name: "Open Food Facts" })).toHaveAttribute("href", off(1).url);
    expect(screen.getByLabelText("Quantità")).toHaveValue("1");
    expect(sent.map((s) => s.what)).toEqual(["lookup"]);

    await user.click(screen.getByRole("button", { name: "Aggiungi riso" }));
    // The reader is back, ready for the next one.
    await waitFor(() => expect(screen.getByRole("group", { name: "Aggiungi con il codice" })).toHaveFocus());
    expect(screen.getByText("Riso: aggiunto.")).toBeVisible();
    await waitFor(() => expect(sent.map((s) => s.what)).toEqual(["lookup", "lot", "remember"]));
    expect(sent[1]!.body).toMatchObject({ ingredientId: RISO.ingredientId, gtin: syntheticCode(1), quantity: { value: "1", unit: "kg" }, packageQuantity: { value: "1", unit: "kg" } });
    expect(sent[2]!.body).toEqual({ code: syntheticCode(1), ingredientId: RISO.ingredientId });
  });

  it("does not save again a choice already made, and never makes up a size", async () => {
    const known = answer(2);
    const { user, sent, type } = await openReader(() => json({ ...known, product: { ...known.product!, netQuantity: null, packageLabel: null }, food: { ...known.food, needsConfirmation: false } }));
    await type(syntheticCode(2));
    await screen.findByRole("region", { name: "Riso di prova" });
    expect(screen.queryByLabelText("Quantità")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Aggiungi riso" }));
    await waitFor(() => expect(screen.getByRole("group", { name: "Aggiungi con il codice" })).toHaveFocus());
    expect(sent.map((s) => s.what)).toEqual(["lookup", "lot"]);
    expect(sent[1]!.body).toMatchObject({ quantityState: "present_unknown", quantity: null, gtin: syntheticCode(2) });
    expect(sent[1]!.body).not.toHaveProperty("packageQuantity");
  });

  it("a code nobody knows: you pick the food and may write its name", async () => {
    const { user, sent, type } = await openReader(() => json(unknown(3)));
    await type(syntheticCode(3));
    const card = await screen.findByRole("region", { name: `Codice ${spacedCode(syntheticCode(3))}` });
    expect(card).toHaveTextContent("Non lo conosciamo ancora.");
    const search = screen.getByRole("combobox", { name: "Aggiungi un ingrediente" });
    expect(search).toHaveFocus();
    await user.type(search, "riso");
    await user.click(await screen.findByRole("option", { name: "riso" }));
    await user.type(screen.getByLabelText("Quantità"), "500");
    await user.type(screen.getByLabelText(/Nome sulla confezione/), "Riso del mercato");
    await user.click(screen.getByRole("button", { name: "Aggiungi riso" }));
    await waitFor(() => expect(sent.map((s) => s.what)).toEqual(["lookup", "lot", "remember"]));
    expect(sent[2]!.body).toEqual({ code: syntheticCode(3), ingredientId: RISO.ingredientId, name: "Riso del mercato", quantity: { value: "500", unit: "g" } });
  });

  it("a food without a label's allergen is still added; only that «no» is silent", async () => {
    const warned = answer(4, {
      food: { proposal: null, isFood: null, needsConfirmation: true, allergenWarning: { allergens: ["latte"], mayContain: [], incomplete: false, ingredientName: "riso", attribution: off(4) }, candidates: [RISO] },
    });
    let reply = () => apiError(422, "VALIDATION_FAILED", "No");
    const { user, sent, type } = await openReader(() => json(warned), () => reply());
    const addIt = async () => {
      await type(syntheticCode(4));
      const card = await screen.findByRole("region", { name: "Riso di prova" });
      expect(card).toHaveTextContent("Questo prodotto dichiara latte e derivati, «riso» no.");
      await user.click(within(card).getByRole("button", { name: "Riso" }));
      expect(screen.getByRole("combobox", { name: "Aggiungi un ingrediente" })).toHaveValue("riso");
      await user.click(screen.getByRole("button", { name: "Aggiungi riso" }));
      await screen.findByRole("group", { name: "Aggiungi con il codice" });
    };
    await addIt();
    await waitFor(() => expect(sent.at(-1)!.what).toBe("remember"));
    expect(screen.queryByText(/La scelta per il codice/)).toBeNull();
    reply = () => apiError(500, "INTERNAL", "Rotto");
    await addIt();
    expect(await screen.findByText(/La scelta per il codice/)).toBeVisible();
  });

  it("when it cannot ask, you go on by hand; «Non è un alimento» and «Togli il codice» add nothing", async () => {
    let reply = () => apiError(500, "INTERNAL", "Rotto");
    const { user, sent, type } = await openReader(() => reply());
    await type(syntheticCode(5));
    expect(await screen.findByText(/Non siamo riusciti a cercarlo/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Togli il codice" }));
    expect(screen.getByRole("group", { name: "Aggiungi con il codice" })).toHaveFocus();

    reply = () => json(unknown(6));
    await type(syntheticCode(6));
    await user.click(await screen.findByRole("button", { name: "Non è un alimento" }));
    expect(await screen.findByText(/Segnato: non è un alimento/)).toBeVisible();
    expect(sent.filter((s) => s.what !== "lookup")).toEqual([{ what: "remember", body: { code: syntheticCode(6), isFood: false } }]);
  });

  it("going on by hand while the code is looked for keeps what you write", async () => {
    let arrive = (_: Response) => {};
    const { user, sent, type } = await openReader(() => new Promise<Response>((resolve) => (arrive = resolve)));
    await type(syntheticCode(7));
    const said = await screen.findByText(/Cerco il codice/);
    const search = screen.getByRole("combobox", { name: "Aggiungi un ingrediente" });
    await user.type(search, "ri");
    // The same line all along, or it would not be read out.
    expect(said).toHaveTextContent(/Hai continuato a mano/);
    await act(async () => arrive(json(answer(7))));
    await user.type(search, "so");
    expect(search).toHaveValue("riso");
    expect(screen.queryByRole("region", { name: "Riso di prova" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "riso" }));
    await user.type(screen.getByLabelText("Quantità"), "500");
    await user.click(screen.getByRole("button", { name: "Aggiungi riso" }));
    await waitFor(() => expect(sent.at(-1)!.what).toBe("lot"));
    expect(sent.at(-1)!.body).not.toHaveProperty("gtin");
  });

  it("the label's allergens stay with the food in the pantry", async () => {
    const user = userEvent.setup();
    const { setPantry, client } = renderPantry();
    await screen.findByRole("button", { name: "Correggi riso" }, LAZY);
    setPantry(pantry({ version: 2, lots: [lot("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "riso", { declaredAllergens: { contains: [], mayContain: [], incomplete: false }, allergensAttribution: off(8) })] }));
    await act(() => client.refetchQueries({ queryKey: ["pantries", PANTRY] }));
    await user.click(screen.getByRole("button", { name: "Correggi riso" }));
    expect(screen.getByText(/^Open Food Facts non dichiara allergeni: controlla l'etichetta. Letto quando è entrato in dispensa./)).toHaveTextContent("Fonte: Open Food Facts, licenza ODbL");
    // ODbL: the credit, with its link, stays beside the data.
    expect(screen.getByRole("link", { name: "Open Food Facts" })).toHaveAttribute("href", off(8).url);
  });
});
