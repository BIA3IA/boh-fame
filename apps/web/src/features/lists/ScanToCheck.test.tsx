import type { BarcodeLookup, ScanMatches, ShoppingItem } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { syntheticCode } from "../barcode/fakes.ts";

/** «Spunta con il codice», in one's own list, a house's and a room's (codice-a-barre.md §6). */

const LIST = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";
const HOUSE = "55555555-5555-4555-8555-555555555555";
const ME = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-23T10:00:00.000Z";
const LATER = new Date(Date.now() + 86_400_000).toISOString();
const LAZY = { timeout: 8000 };
const idOf = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const RISO = { ingredientId: idOf(100), name: "riso" };
const CODE = syntheticCode(1);

const row = (n: number, name: string, over: Partial<ShoppingItem> = {}): ShoppingItem => ({
  id: idOf(n), origin: "manual", content: null, restock: null, name, quantityText: "200 g", department: "dispensa", note: null, checked: false, checkedAt: null, checkVersion: 0,
  checkedBy: null, addedBy: null, state: "needed", topUp: null, paidCents: null, addedToPantry: null, version: 0, createdAt: NOW, updatedAt: NOW, ...over,
});
const room = {
  id: ROOM, name: "Cena", mode: "vote", state: "decided", version: 1, createdAt: NOW, expiresAt: LATER, maxMembers: 12,
  me: { memberId: ME, role: "member", displayName: "Bruno", constraints: { diet: null, excludedIngredientIds: [], allergens: [] }, useTaste: false, sharedItems: [] },
  members: [{ id: ME, displayName: "Bruno", role: "member", isMe: true, waiting: false, joinedAt: NOW }],
  settings: { people: 2, peopleFixed: false, maxTotalMinutes: null, salesContextId: null, storeName: null, budget: null, representedGuestConstraints: null },
  constraintsSummary: null, ingredientNames: {}, sharedAvailability: [], sharedRecipes: [], inviteActive: true, round: null, notice: null, chosen: null, wheel: { picks: [], draws: [] }, list: null,
};
const credit = { providerKey: "open-food-facts", label: "Open Food Facts", url: `https://world.openfoodfacts.org/product/${CODE}`, licence: "ODbL" };
const known = (over: Partial<BarcodeLookup> = {}): BarcodeLookup => ({
  code: CODE, kind: "gtin", outcome: "found",
  product: { productId: null, name: "riso di prova", brand: "Marca Finta", packageLabel: "1 kg", netQuantity: { value: "1", unit: "kg" }, source: "open_food_facts", providerKey: null, attribution: credit, declaredAllergens: null, allergensAttribution: null, fetchedAt: NOW },
  food: { proposal: { ...RISO, reason: "name" }, isFood: null, needsConfirmation: true, allergenWarning: null, candidates: [] },
  prices: [],
  ...over,
});
const unknown = known({ outcome: "not_found", product: null, food: { proposal: null, isFood: null, needsConfirmation: true, allergenWarning: null, candidates: [] } });

type Kind = "me" | "house" | "room";
async function open(kind: Kind, items: ShoppingItem[], { lookup = () => json(known()), matches }: { lookup?: () => Response | Promise<Response>; matches: () => ScanMatches | Response }) {
  const user = userEvent.setup();
  const path = kind === "room" ? `/rooms/${ROOM}/list` : `/shopping-lists/${LIST}`;
  const server = { items };
  const sent: Array<{ what: string; body: Record<string, unknown> }> = [];
  const read = (what: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push({ what, body });
    return body;
  };
  const list = () => ({
    id: LIST, name: "Spesa", owner: kind === "me" ? { kind } : kind === "room" ? { kind, roomId: ROOM } : { kind, houseId: HOUSE, houseName: "Casa" },
    canDelete: true, status: "active", recipeTitles: [], recipes: [], itemCount: server.items.length, checkedCount: 0, version: 1, createdAt: NOW, updatedAt: NOW, selections: [], items: server.items,
    context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
    notice: null, coveredByPantry: [], totals: { knownCents: null, undeterminedRows: 1, complete: false },
  });
  stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json({ principalId: ME, kind: "account", expiresAt: LATER, account: { email: null }, preferences: {} }),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    [`GET /rooms/${ROOM}`]: () => json(room),
    [`GET ${path}`]: () => json(list()),
    "POST /barcode-lookups": (init) => (read("lookup", init), lookup()),
    [`POST ${path}/scan-matches`]: (init) => {
      read("matches", init);
      const answer = matches();
      return answer instanceof Response ? answer : json(answer);
    },
    [`POST ${path}/items`]: (init) => {
      const body = read("add", init) as { name: string };
      server.items = [...server.items, row(50, body.name, { checked: true, checkVersion: 1, quantityText: null })];
      return json(list(), 201);
    },
    ...Object.fromEntries(
      items.map((first) => [
        `PUT ${path}/items/${first.id}/check`,
        (init: RequestInit | undefined) => {
          const { checked } = read("check", init) as { checked: boolean };
          const now = server.items.find((i) => i.id === first.id)!;
          const next = { ...now, checked, checkedAt: checked ? NOW : null, checkVersion: now.checkVersion + 1 };
          server.items = server.items.map((i) => (i.id === next.id ? next : i));
          return json(next);
        },
      ]),
    ),
  });
  renderRoutes(routes, kind === "room" ? `/gruppi/${ROOM}/lista` : `/liste/${LIST}`);
  await user.click(await screen.findByRole("button", { name: "Spunta con il codice" }, LAZY));
  const panel = screen.getByRole("group", { name: "Spunta con il codice" });
  const scan = async (code = CODE) => {
    await user.type(within(panel).getByLabelText("Numero del codice a barre"), code);
    await user.keyboard("{Enter}");
  };
  const of = (what: string) => sent.filter((s) => s.what === what).map((s) => s.body);
  return { user, panel, scan, sent, of, said: () => within(panel).getByRole("status") };
}
const box = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Spunta con il codice", { timeout: 20_000 }, () => {
  it.each<Kind>(["me", "house", "room"])("ticks the one row at once, says what was taken, and takes it back (%s)", async (kind) => {
    const { user, panel, scan, of, said } = await open(kind, [row(1, "riso"), row(2, "sale")], { matches: () => ({ toBuy: [idOf(1)], taken: [] }) });
    await scan();
    await waitFor(() => expect(box("Riso")).toBeChecked());
    expect(of("matches")).toEqual([{ gtin: CODE, ingredientId: RISO.ingredientId }]);
    // Only one's own list is told the code.
    await waitFor(() => expect(of("check")).toHaveLength(1));
    expect(of("check")[0]!.gtin).toBe(kind === "me" ? CODE : undefined);
    expect(said()).toHaveTextContent(/Spuntato: Riso \(200 g\)\. Hai preso riso di prova · Marca Finta · 1\s?kg, dati di Open Food Facts, licenza ODbL\./);
    expect(within(said()).getByRole("link", { name: "Open Food Facts" })).toHaveAttribute("href", credit.url);
    expect(panel).toHaveFocus();
    await user.click(within(panel).getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(box("Riso")).not.toBeChecked());
    expect(said()).toHaveTextContent("Tolta la spunta a «Riso».");
    await waitFor(() => expect(of("check")).toHaveLength(2));
    expect(of("check")[1]).toEqual({ checked: false });
  });

  it("several rows: nothing is ticked until one is chosen", async () => {
    const { user, panel, scan, of } = await open("me", [row(1, "riso"), row(2, "riso integrale", { quantityText: "1 pacco" })], { matches: () => ({ toBuy: [idOf(1), idOf(2)], taken: [] }) });
    await scan();
    const card = await within(panel).findByRole("region", { name: "Riso di prova" });
    expect(card).toHaveFocus();
    expect(of("check")).toEqual([]);
    await user.click(within(card).getByRole("button", { name: /^Riso integrale\s·\s1 pacco$/ }));
    await waitFor(() => expect(box("Riso integrale")).toBeChecked());
    expect(screen.getAllByRole("checkbox")[0]).not.toBeChecked();
    expect(within(panel).queryByRole("region")).toBeNull();
  });

  it("a code nobody knows: another row by hand, or added as already taken", async () => {
    const { user, panel, scan, of, said } = await open("me", [row(1, "riso"), row(2, "sale")], { lookup: () => json(unknown), matches: () => ({ toBuy: [], taken: [] }) });
    await scan();
    expect(await within(panel).findByText("Non è in lista.")).toBeVisible();
    expect(panel).not.toHaveTextContent("scegli");
    expect(of("matches")).toEqual([{ gtin: CODE }]);
    expect(within(panel).getByRole("button", { name: "Spunta la riga" })).toBeDisabled();
    const name = within(panel).getByLabelText("Lo aggiungo come già preso?");
    expect(name).toHaveValue("");
    await user.type(name, "Candele{Enter}");
    await waitFor(() => expect(said()).toHaveTextContent("Aggiunto come già preso: «Candele»."));
    expect(of("add")).toEqual([{ name: "Candele", checked: true, gtin: CODE }]);
    expect(box("Candele")).toBeChecked();
  });

  it("already ticked is not «not in the list»", async () => {
    const { panel, scan } = await open("me", [row(1, "riso", { checked: true, checkVersion: 1 }), row(2, "sale")], { matches: () => ({ toBuy: [], taken: [idOf(1)] }) });
    await scan();
    expect(await within(panel).findByText("Già nel carrello: «Riso».")).toBeVisible();
    expect(within(panel).queryByText("Non è in lista.")).toBeNull();
    expect(within(panel).getByLabelText("Lo aggiungo come già preso?")).toHaveValue("Riso");
  });

  it("in a room neither the food nor the name you gave the code yourself is proposed, and the code stays out", async () => {
    const yours = known({ product: { ...known().product!, name: "nome mio", source: "yours", attribution: null }, food: { ...known().food, proposal: { ...RISO, reason: "your_choice" } } });
    const { user, panel, scan, of } = await open("room", [row(2, "sale")], { lookup: () => json(yours), matches: () => ({ toBuy: [], taken: [] }) });
    await scan();
    const name = await within(panel).findByLabelText("Lo aggiungo come già preso?");
    expect(name).toHaveValue("");
    await user.type(name, "Riso{Enter}");
    await waitFor(() => expect(of("add")).toEqual([{ name: "Riso", checked: true }]));
  });

  it("without an answer it says to tick by hand", async () => {
    const { scan, said, of } = await open("me", [row(1, "riso")], { lookup: () => apiError(503, "X"), matches: () => apiError(503, "X") });
    await scan();
    await waitFor(() => expect(said()).toHaveTextContent("spunta la riga a mano"));
    expect(of("check")).toEqual([]);
  });

  it("an answer that comes after a new try began ticks nothing", async () => {
    const late = deferred<Response>();
    const { user, panel, scan, of, said } = await open("me", [row(1, "riso")], { lookup: () => late.promise, matches: () => ({ toBuy: [idOf(1)], taken: [] }) });
    await scan();
    expect(said()).toHaveTextContent("Cerco il codice");
    await user.type(within(panel).getByLabelText("Numero del codice a barre"), "9");
    await act(async () => late.resolve(json(known())));
    await new Promise((r) => setTimeout(r, 50));
    expect(of("matches")).toEqual([]);
    expect(of("check")).toEqual([]);
  });
});
