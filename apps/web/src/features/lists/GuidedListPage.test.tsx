import type { CalendarShoppingPreview, CalendarSummary, ShoppingList } from "@boh/contracts";
import { addDays, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { guidedDays } from "./GuidedListPage.tsx";

/** «Fai una lista» (docs/algoritmi/spesa.md §3.6). */

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const LIST = "55555555-5555-4555-8555-555555555555";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = "2026-12-20T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
const days = guidedDays(today);

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 };
const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];
const empty: CalendarShoppingPreview = { mealCount: 0, meals: [], freeEntries: [], alreadyListed: [], inThisList: 0, lists: [] };
const oneMeal: CalendarShoppingPreview = { ...empty, mealCount: 1, meals: [{ id: M1, date: days.to, slot: "dinner", title: "Carbonara" }] };

const list: ShoppingList = {
  id: LIST,
  name: "Spesa",
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: 1,
  checkedCount: 0,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [],
  items: [],
  context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: false },
  notice: null,
  coveredByPantry: [],
  totals: { knownCents: null, undeterminedRows: 0, complete: false },
  calendar: null,
  freeEntries: [],
};

function render(handlers: Record<string, Handler>, { houses = [] as (typeof house)[] } = {}) {
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: houses, maxHouses: 3 }),
    "GET /pantries": () => json({ items: [] }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /shopping-lists": () => json({ items: [] }),
    "GET /calendars": () => json({ items: houses.length ? calendars : [calendars[0]] }),
    [`GET /shopping-lists/${LIST}`]: () => json(list),
    ...handlers,
  });
  const bodies = (method: string, p: string) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${p}`).map(([, init]) => JSON.parse(String(init?.body ?? "null")));
  return { ...renderRoutes(routes, "/liste/nuova"), fetchMock, bodies };
}

const createButton = () => screen.getByRole("button", { name: "Crea la lista" });

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("the days of «Fai una lista»", () => {
  it("go from today to Sunday, and on Sunday to the next one", () => {
    expect(guidedDays("2026-12-23")).toEqual({ from: "2026-12-23", to: "2026-12-27" });
    expect(guidedDays("2026-12-21")).toEqual({ from: "2026-12-21", to: "2026-12-27" });
    expect(guidedDays("2026-12-27")).toEqual({ from: "2026-12-27", to: "2027-01-03" });
    expect(guidedDays(addDays(mondayOf(today), 6)).to).toBe(addDays(mondayOf(today), 13));
  });
});

describe("«Fai una lista»", { timeout: 20_000 }, () => {
  const PREVIEW = `GET /calendars/${MINE}/shopping-list/preview`;

  it("doesn't create while the calendar couldn't be read, and does after «Riprova»", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const { bodies } = render({
      [PREVIEW]: () => (++calls === 1 ? apiError(500, "INTERNAL", "Rotto.") : json(oneMeal)),
      "POST /shopping-lists/guided": () => json(list, 201),
    });
    await user.type(await screen.findByRole("textbox", { name: "Una cosa per riga" }, LAZY), "latte");
    const retry = await screen.findByRole("button", { name: "Riprova" }, LAZY);
    expect(createButton()).toBeDisabled();
    await user.click(retry);
    expect(await screen.findByRole("checkbox", { name: "Le ricette di 1 pasto" })).toBeChecked();
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa" }, LAZY)).toBeInTheDocument();
    expect(bodies("POST", "/shopping-lists/guided")).toEqual([
      { houseId: null, calendar: { calendarId: MINE, from: days.from, to: days.to }, restockIngredientIds: [], freeItems: ["latte"], pantryId: null, salesContextId: null, loyaltyEligibility: false },
    ]);
  });

  it("keeps «Crea la lista» off until the meals of the days on screen are known", async () => {
    const user = userEvent.setup();
    const held = deferred<Response>();
    render({ [PREVIEW]: () => held.promise });
    await user.type(await screen.findByRole("textbox", { name: "Una cosa per riga" }, LAZY), "latte");
    expect(createButton()).toBeDisabled();
    held.resolve(json(empty));
    await waitFor(() => expect(createButton()).toBeEnabled());
    // Nothing in these days: only the closed row to pick others, no «Dal calendario».
    expect(screen.queryByRole("heading", { name: "Dal calendario" })).not.toBeInTheDocument();
    expect(screen.getByText("Ricette dal calendario")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Cosa ti serve" })).toBeInTheDocument();
  });

  it("keeps what was written when the list becomes the house's", async () => {
    const user = userEvent.setup();
    const { bodies } = render(
      {
        [PREVIEW]: () => json(oneMeal),
        [`GET /calendars/${HOME}/shopping-list/preview`]: () => json(empty),
        "POST /shopping-lists/guided": () => json({ ...list, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" } }, 201),
      },
      { houses: [house] },
    );
    await user.type(await screen.findByRole("textbox", { name: "Una cosa per riga" }, LAZY), "latte{Enter}carta forno");
    expect(await screen.findByRole("checkbox", { name: "Le ricette di 1 pasto" }, LAZY)).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Casa Milano" }));
    expect(screen.getByRole("textbox", { name: "Una cosa per riga" })).toHaveValue("latte\ncarta forno");
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /Le ricette di/ })).not.toBeInTheDocument());
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());
    await waitFor(() => expect(bodies("POST", "/shopping-lists/guided")).toHaveLength(1));
    expect(bodies("POST", "/shopping-lists/guided")[0]).toMatchObject({ houseId: HOUSE, calendar: null, freeItems: ["latte", "carta forno"] });
  });
});
