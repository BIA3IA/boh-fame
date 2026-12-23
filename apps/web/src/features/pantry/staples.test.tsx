import type { PantryDetail, PantryLot, PantryOutlook } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/**
 * «Da tenere sempre» and «Da ricomprare» on the pantry page (docs/algoritmi/frigo.md §5.1, §5.5,
 * step 3): the reasons in words, the staples you choose, the basics only as proposals.
 */

const PANTRY = "11111111-1111-4111-8111-111111111111";
const HOUSE = "22222222-2222-4222-8222-222222222222";
const SALT = "33333333-3333-4333-8333-333333333333";
const OIL = "44444444-4444-4444-8444-444444444444";
const MILK = "55555555-5555-4555-8555-555555555555";
const RICE = "66666666-6666-4666-8666-666666666666";
const LIST = "77777777-7777-4777-8777-777777777777";
const NOW = "2026-12-20T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const riceLot: PantryLot = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ingredient: { id: RICE, name: "riso" },
  quantityState: "known",
  quantity: { value: "300", unit: "g" },
  storage: null,
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  expired: false,
  note: null, declaredAllergens: null, allergensAttribution: null,
  lastEvent: null,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};

const pantry = (over: Partial<PantryDetail> = {}): PantryDetail => ({
  id: PANTRY,
  name: "Dispensa di casa",
  owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" },
  canDelete: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  lots: [riceLot],
  ...over,
});

const staple = (id: string, name: string, over: Partial<PantryOutlook["staples"][number]> = {}): PantryOutlook["staples"][number] => ({
  ingredient: { id, name, dimension: id === MILK || id === OIL ? "volume" : "mass" },
  threshold: null,
  recorded: null,
  version: 0,
  updatedAt: NOW,
  ...over,
});

const OUTLOOK: PantryOutlook = {
  pantryId: PANTRY,
  staples: [staple(MILK, "latte intero"), staple(OIL, "olio"), staple(RICE, "riso", { threshold: { value: "1", unit: "kg" }, recorded: { value: "300", unit: "g" } })],
  restock: [
    {
      ingredient: { id: MILK, name: "latte intero" },
      reason: "finished",
      recorded: null,
      threshold: null,
      suggested: { value: "1", unit: "l" },
      lastEvent: { type: "finished", at: NOW, byMe: false, by: { name: "Marco", inHouse: true }, reason: null, quantity: null },
      inList: null,
    },
    { ingredient: { id: OIL, name: "olio" }, reason: "missing", recorded: null, threshold: null, suggested: null, lastEvent: null, inList: { id: LIST, name: "Spesa di sabato" } },
    { ingredient: { id: RICE, name: "riso" }, reason: "below_threshold", recorded: { value: "300", unit: "g" }, threshold: { value: "1", unit: "kg" }, suggested: { value: "700", unit: "g" }, lastEvent: null, inList: null },
  ],
  expiring: [],
};

function renderPantry(handlers: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  let current = pantry();
  let outlook = OUTLOOK;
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
    [`GET /pantries/${PANTRY}/outlook`]: () => json(outlook),
    ...handlers,
  });
  const utils = renderRoutes(routes, `/dispense/${PANTRY}`);
  return { ...utils, fetchMock, setPantry: (p: PantryDetail) => (current = p), setOutlook: (o: PantryOutlook) => (outlook = o) };
}
/** The closed row with this title, opened. */
async function openFold(title: string) {
  const summary = await screen.findByText(title, {}, LAZY);
  await userEvent.click(summary);
  return summary.closest("details")!;
}
const calls = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/^\/api\/v1/, "") === path);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("«Da ricomprare» (frigo.md §5.5)", { timeout: 20_000 }, () => {
  it("says why each one is there, how much to buy and when a list already has it", async () => {
    // The event fixtures and «oggi» share a clock; real timers still drive the page.
    vi.setSystemTime(new Date(NOW));
    renderPantry();
    const section = await openFold("Da ricomprare 3");
    const rows = within(section).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      "Latte interoFinito oggi · Marcoda comprare: 1\u00a0l",
      "OlioNon è in dispensagià nella lista «Spesa di sabato»",
      "RisoNe risultano 300\u00a0g, la soglia è 1\u00a0kgda comprare: 700\u00a0g",
    ]);
    expect(within(rows[1]!).getByRole("link", { name: "«Spesa di sabato»" })).toHaveAttribute("href", `/liste/${LIST}`);
    // A lot of a staple says so.
    expect(within(screen.getByRole("button", { name: "Finito: riso" }).closest("li")!).getByText("da tenere sempre")).toBeInTheDocument();
  });

  it("follows the pantry: after a «Finito» it is read again", async () => {
    const user = userEvent.setup();
    const { fetchMock, setPantry } = renderPantry({
      [`POST /pantries/${PANTRY}/inventory-events`]: () => {
        const p = pantry({ version: 2, lots: [{ ...riceLot, quantityState: "absent", quantity: null, version: 2 }] });
        setPantry(p);
        return json({ eventId: SALT, operationId: "x", replayed: false, pantry: p, notSubtracted: [] }, 201);
      },
    });
    await user.click(await screen.findByRole("button", { name: "Finito: riso" }, LAZY));
    await waitFor(() => expect(calls(fetchMock, "GET", `/pantries/${PANTRY}/outlook`)).toHaveLength(2));
  });

  it("nothing to buy again: no section", async () => {
    const { setOutlook } = renderPantry();
    setOutlook({ ...OUTLOOK, restock: [] });
    await screen.findByText("Le basi: ne hai 1 su 3", {}, LAZY);
    expect(screen.queryByText(/^Da ricomprare/)).toBeNull();
  });
});

describe("«Da tenere sempre» (frigo.md §5.1)", { timeout: 20_000 }, () => {
  it("the basics are proposals, off: a tap marks one, and it leaves the proposals", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    const { setOutlook } = renderPantry({
      [`PUT /pantries/${PANTRY}/staples/${SALT}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        const next = { ...OUTLOOK, staples: [...OUTLOOK.staples, staple(SALT, "sale")] };
        setOutlook(next);
        return json(next);
      },
    });
    const section = await openFold("Le basi: ne hai 1 su 3");
    expect(within(section).getByText(/in Casa Milano/)).toBeInTheDocument();
    // Olio is already a staple: only sale is proposed.
    expect(within(section).queryByRole("button", { name: "Tieni sempre olio" })).toBeNull();
    await user.click(await within(section).findByRole("button", { name: "Tieni sempre sale" }));
    expect(bodies).toEqual([{}]);
    await waitFor(() => expect(within(section).getByRole("button", { name: "Soglia: sale" })).toBeInTheDocument());
    expect(within(section).queryByRole("button", { name: "Tieni sempre sale" })).toBeNull();
  });

  it("a threshold with its unit, against the version it was opened with; a conflict says so", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    renderPantry({
      [`PUT /pantries/${PANTRY}/staples/${OIL}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1 ? apiError(409, "VERSION_CONFLICT", "Versione vecchia.") : json(OUTLOOK);
      },
    });
    const section = await openFold("Le basi: ne hai 1 su 3");
    await user.click(within(section).getByRole("button", { name: "Soglia: olio" }));
    const form = within(section).getByRole("form", { name: "Soglia di olio" });
    // Oil is written in volume: the unit starts there, not in grams.
    expect(within(form).getByRole("button", { name: /Unità/ })).toHaveTextContent("ml");
    await user.type(within(form).getByLabelText("Avvisami sotto"), "0,5");
    await user.click(within(form).getByRole("button", { name: /Unità/ }));
    await user.click(await screen.findByRole("option", { name: "l" }));
    await user.click(within(form).getByRole("button", { name: "Salva" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent("cambiata da un'altra parte");
    expect(bodies[0]).toEqual({ threshold: { value: "0.5", unit: "l" }, expectedVersion: 0 });
  });

  it("«Non tenere sempre», with the threshold, unmarks it", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderPantry({ [`DELETE /pantries/${PANTRY}/staples/${MILK}`]: () => new Response(null, { status: 204 }) });
    const section = await openFold("Le basi: ne hai 1 su 3");
    await user.click(within(section).getByRole("button", { name: "Soglia: latte intero" }));
    await user.click(within(section).getByRole("button", { name: "Non tenere sempre: latte intero" }));
    await waitFor(() => expect(calls(fetchMock, "DELETE", `/pantries/${PANTRY}/staples/${MILK}`)).toHaveLength(1));
    await act(async () => {});
  });

  it("with a threshold open above, the focus does not land in it", async () => {
    const user = userEvent.setup();
    let staples = OUTLOOK.staples;
    renderPantry({
      [`GET /pantries/${PANTRY}/outlook`]: () => json({ ...OUTLOOK, staples }),
      [`DELETE /pantries/${PANTRY}/staples/${OIL}`]: () => {
        staples = staples.filter((s) => s.ingredient.id !== OIL);
        return new Response(null, { status: 204 });
      },
      "GET /ingredients/suggest": () => json({ items: [{ id: SALT, name: "sale", dimension: "mass" }] }),
      [`PUT /pantries/${PANTRY}/staples/${SALT}`]: () => {
        staples = [...staples, staple(SALT, "sale")];
        return json({ ...OUTLOOK, staples });
      },
    });
    const section = await openFold("Le basi: ne hai 1 su 3");
    await user.click(within(section).getByRole("button", { name: "Soglia: latte intero" }));
    await user.click(within(section).getByRole("button", { name: "Soglia: olio" }));
    await user.click(within(section).getByRole("button", { name: "Non tenere sempre: olio" }));
    await waitFor(() => expect(within(section).getByRole("button", { name: "Soglia: riso" })).toHaveFocus());

    const field = () => within(section).getByRole("combobox", { name: /Cosa non deve mancare/ });
    await user.type(field(), "sale");
    await user.click(await screen.findByRole("option", { name: "sale" }));
    await user.click(within(section).getAllByRole("button", { name: "Tieni sempre sale" })[0]!);
    await within(section).findByRole("button", { name: "Soglia: sale" });
    await waitFor(() => expect(field()).toHaveFocus());
  });
});
