import type { PantryDetail, PantryLot } from "@boh/contracts";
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

  it("keeps the name you are typing in the settings", async () => {
    const user = userEvent.setup();
    const { client, setPantry } = renderPantry();
    await screen.findByRole("heading", { level: 1, name: "Boh, dispensa: Dispensa di casa" }, LAZY);
    await user.click(screen.getByText("Nome e altre azioni"));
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

describe("«Aggiungi con il codice» (codice-a-barre.md §1, reader step)", { timeout: 20_000 }, () => {
  it("reads a typed code, says so, adds nothing and sends you to pick the food", async () => {
    const user = userEvent.setup();
    // No camera API in jsdom: only the field.
    const { fetchMock } = renderPantry();
    const toggle = await screen.findByRole("button", { name: "Aggiungi con il codice" }, LAZY);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: "Scansiona" })).toBeNull();
    const before = fetchMock.mock.calls.length;

    await user.type(screen.getByLabelText("Numero del codice a barre"), wrongCheck(syntheticCode(1)));
    await user.keyboard("{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("L'ultima cifra non torna: ricontrolla il numero.");

    await user.clear(screen.getByLabelText("Numero del codice a barre"));
    await user.type(screen.getByLabelText("Numero del codice a barre"), spacedCode(syntheticCode(1)));
    await user.keyboard("{Enter}");
    const said = screen.getAllByRole("status").find((s) => s.textContent?.includes("Codice"));
    expect(said).toHaveTextContent("Codice 9 520000 000011 letto.");
    expect(said).toHaveTextContent("per ora scegli tu l'ingrediente qui sopra");
    expect(screen.getByRole("combobox", { name: "Aggiungi un ingrediente" })).toHaveFocus();
    // Nothing went to the server: no lookup exists yet, and the pantry did not change.
    expect(fetchMock.mock.calls.slice(before).filter(([, init]) => (init as RequestInit | undefined)?.method && (init as RequestInit).method !== "GET")).toEqual([]);
  });
});
