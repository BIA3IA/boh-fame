import type { CalendarDays, CalendarSummary, HouseRecipeShare, Meal } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { ApiError } from "../../lib/api.ts";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { daysQuery, HOUSE_POLL_MS, houseCalendarHref, PERSONAL_POLL_MS } from "./data.ts";

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const RECIPE = "22222222-2222-4222-8222-222222222222";
const OWN = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-19T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const ME = "99999999-9999-4999-8999-999999999999";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: ME,
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
// The cached list may be older than the week (one member here): the people come from the week.
const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 1, newCalendarComments: 0 };

const today = zonedDate(new Date());
const monday = mondayOf(today);

const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];

const meal = (id: string, over: Partial<Meal> = {}): Meal => ({
  id,
  calendarId: HOME,
  date: monday,
  slot: "dinner",
  position: 0,
  kind: "recipe",
  title: "Carbonara",
  recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true },
  servings: 3,
  followTable: false,
  note: null,
  createdBy: { name: "Anna", inHouse: true },
  comments: { count: 0, unread: 0, open: true },
  readOnly: false,
  houseId: HOUSE,
  houseName: "Casa Milano",
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function daysFor(calendar: CalendarSummary, url: string, meals: Meal[]): CalendarDays {
  const q = new URL(url, "http://x").searchParams;
  const from = q.get("from")!;
  const to = q.get("to")!;
  return {
    calendar,
    from,
    to,
    today,
    writableFrom: addDays(today, -14),
    writableTo: addDays(today, 180),
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date), tableSize: calendar.owner.kind === "house" ? 3 : null })),
    unreadComments: calendar.owner.kind === "house" ? { total: 0, first: null } : null,
  };
}

type Handler = Parameters<typeof stubApi>[0][string];

function renderHouse({ path = "/calendario", mine = [] as Meal[], home = [] as Meal[], shares = [] as HouseRecipeShare[], handlers = {} as Record<string, Handler> } = {}) {
  let homeMeals = home;
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [house], maxHouses: 3 }),
    "GET /calendars": () => json({ items: calendars }),
    [`GET /calendars/${MINE}/days`]: (_init, url) => json(daysFor(calendars[0]!, url, mine)),
    [`GET /calendars/${HOME}/days`]: (_init, url) => json(daysFor(calendars[1]!, url, homeMeals)),
    [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: shares }),
    "GET /recipes": () =>
      json({
        items: [
          { id: RECIPE, slug: "carbonara", title: "Carbonara", isOwn: false, visibility: "public" },
          { id: OWN, slug: "torta-della-nonna", title: "Torta della nonna", isOwn: true, visibility: "private" },
        ],
        nextCursor: null,
      }),
    ...handlers,
  });
  const utils = renderRoutes(routes, path);
  return { ...utils, fetchMock, setHome: (m: Meal[]) => (homeMeals = m) };
}

const callsTo = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${path}`);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("«Boh, calendario» di casa", { timeout: 20_000 }, () => {
  it("switches between «Mie» and the house, through the address", async () => {
    const user = userEvent.setup();
    const { router } = renderHouse({ home: [meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")] });
    const picker = await screen.findByRole("group", { name: "Di chi è il calendario" }, LAZY);
    expect(within(picker).getByRole("button", { name: /Mie/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/I tuoi pasti, più quelli delle tue case/)).toBeInTheDocument();

    await user.click(within(picker).getByRole("button", { name: /Casa Milano/ }));
    await waitFor(() => expect(router.state.location.search).toBe(`?casa=${HOUSE}`));
    expect(await screen.findByText(/Il calendario di Casa Milano: chi è in casa lo vede e lo cambia/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /^Carbonara/ }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByText("Messo da Anna.")).toBeInTheDocument();
    // A member changes it: the house meal has the same controls as one's own.
    expect(within(panel).getByRole("button", { name: "Salva" })).toBeInTheDocument();
  });

  it("shows a house meal in «Mie» read-only, with a link to the house's week", async () => {
    const user = userEvent.setup();
    renderHouse({ mine: [meal("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { calendarId: HOME, readOnly: true })] });
    const row = await screen.findByRole("button", { name: "Carbonara, pasto di Casa Milano, 3 persone" }, LAZY);
    expect(row).toHaveTextContent("Casa Milano");
    await user.click(row);
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByRole("link", { name: "Apri in Casa Milano" })).toHaveAttribute("href", houseCalendarHref(HOUSE, monday));
    expect(within(panel).queryByRole("button", { name: "Salva" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Elimina" })).toBeNull();
    expect(within(panel).queryByText(/troppo lontano/)).toBeNull();
  });

  it("says when a shared recipe is no longer shared", async () => {
    const user = userEvent.setup();
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      home: [meal("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { title: "Torta della nonna", recipe: { id: null, available: false, unavailable: "not_shared", slug: null, yieldInServings: true } })],
    });
    const row = await screen.findByRole("button", { name: /^Torta della nonna/ }, LAZY);
    expect(row).toHaveTextContent("ricetta non più condivisa");
    await user.click(row);
    expect(within(await screen.findByRole("dialog")).getByText(/Ricetta non più condivisa con la casa/)).toBeInTheDocument();
  });

  it("shares one's own private recipe with the house, then puts it in, with the house's people", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const bodies: unknown[] = [];
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      handlers: {
        [`PUT /houses/${HOUSE}/recipe-shares/${OWN}`]: () => {
          order.push("share");
          return json({ recipeId: OWN, slug: "torta-della-nonna", title: "Torta della nonna", sharedBy: { name: "Bianca", inHouse: true }, mine: true, createdAt: NOW });
        },
        [`POST /calendars/${HOME}/meals`]: (init) => {
          order.push("meal");
          bodies.push(JSON.parse(String(init?.body)));
          return json(meal("dddddddd-dddd-4ddd-8ddd-dddddddddddd", { title: "Torta della nonna" }), 201);
        },
      },
    });
    const first = (await screen.findAllByRole("region", undefined, LAZY))[0]!;
    await user.click(within(first).getByRole("button", { name: /^Aggiungi cena/ }));
    const panel = await screen.findByRole("dialog");
    await user.click(await within(panel).findByRole("button", { name: /Torta della nonna/ }));
    expect(within(panel).getByRole("button", { name: /Torta della nonna/ })).toHaveTextContent("tua, privata");
    expect(within(panel).getByLabelText("Persone")).toHaveValue("3");
    expect(within(panel).getByText(/È una tua ricetta privata: per metterla nel calendario di Casa Milano la condividi con la casa/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Condividi con Casa Milano e metti in calendario" }));
    await waitFor(() => expect(order).toEqual(["share", "meal"]));
    expect(bodies).toEqual([{ date: monday, slot: "dinner", kind: "recipe", recipeId: OWN, servings: 3 }]);
  });

  it("offers the recipes others shared with the house, and a public one without sharing", async () => {
    const user = userEvent.setup();
    const SHARED = "66666666-6666-4666-8666-666666666666";
    const { fetchMock } = renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      shares: [{ recipeId: SHARED, slug: "pasta-di-anna", title: "Pasta di Anna", sharedBy: { name: "Anna", inHouse: true }, mine: false, createdAt: NOW }],
      handlers: { [`POST /calendars/${HOME}/meals`]: () => json(meal("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"), 201) },
    });
    const first = (await screen.findAllByRole("region", undefined, LAZY))[0]!;
    await user.click(within(first).getByRole("button", { name: /^Aggiungi cena/ }));
    const panel = await screen.findByRole("dialog");
    expect(await within(panel).findByRole("button", { name: /Pasta di Anna/ })).toHaveTextContent("di Anna");
    await user.click(within(panel).getByRole("button", { name: "Carbonara" }));
    await user.click(within(panel).getByRole("button", { name: "Metti in calendario" }));
    await waitFor(() => expect(callsTo(fetchMock, "POST", `/calendars/${HOME}/meals`)).toHaveLength(1));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("goes back to «Mie» with a word when the house answers 404", async () => {
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      handlers: { [`GET /calendars/${HOME}/days`]: () => apiError(404, "NOT_FOUND", "Non trovato.") },
    });
    expect(await screen.findByText("Non sei più in Casa Milano: ecco il tuo calendario.", undefined, LAZY)).toBeInTheDocument();
  });

  it("falls back to «Mie» for a house one is not in", async () => {
    const { router } = renderHouse({ path: "/calendario?casa=77777777-7777-4777-8777-777777777777" });
    expect(await screen.findByText("Non sei in questa casa: ecco il tuo calendario.", undefined, LAZY)).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe(""));
    // The wrong address is replaced, so «Indietro» doesn't bring it back.
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("doesn't say one left the house when the session expired", async () => {
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      handlers: { [`GET /calendars/${HOME}/days`]: () => apiError(401, "UNAUTHENTICATED", "Accedi di nuovo.") },
    });
    expect(await screen.findByText(/Il calendario di Casa Milano/, undefined, LAZY)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText(/Non sei più in Casa Milano/)).toBeNull();
  });
});

describe("daysQuery polling", () => {
  // Only the query's state matters to the interval: a stand-in with just that.
  const interval = (poll: number | false, state: { error: unknown; fetchFailureCount: number }) => {
    const fn = daysQuery(HOME, monday, addDays(monday, 6), poll).refetchInterval as unknown as (query: { state: typeof state }) => number | false;
    return fn({ state });
  };

  it("asks again every 15 seconds in a house, never for a calendar without poll, never after a 404", () => {
    expect(HOUSE_POLL_MS).toBe(15_000);
    expect(interval(HOUSE_POLL_MS, { error: null, fetchFailureCount: 0 })).toBe(15_000);
    expect(interval(false, { error: null, fetchFailureCount: 0 })).toBe(false);
    expect(interval(HOUSE_POLL_MS, { error: new ApiError(404, "NOT_FOUND", "Non trovato."), fetchFailureCount: 1 })).toBe(false);
    expect(interval(HOUSE_POLL_MS, { error: new ApiError(503, "DEPENDENCY_UNAVAILABLE", "Giù."), fetchFailureCount: 2 })).toBeGreaterThan(15_000);
    // Slower after an error also for the personal one, whose 60 s are above the usual 30 s cap.
    expect(interval(PERSONAL_POLL_MS, { error: new ApiError(503, "DEPENDENCY_UNAVAILABLE", "Giù."), fetchFailureCount: 1 })).toBeGreaterThan(60_000);
  });
});
