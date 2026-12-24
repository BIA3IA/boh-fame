import type { CalendarDays, CalendarSummary, HouseRecipeShare, Meal } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { ApiError } from "../../lib/api.ts";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { daysQuery, HOUSE_POLL_MS, houseCalendarHref, PERSONAL_POLL_MS } from "./data.ts";
import { addTo, openRow, regionOf } from "./test-rows.ts";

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
const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 1, newCalendarComments: 0, mealsToDecide: 0 };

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
  recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] },
  servings: 3,
  followTable: false,
  note: null,
  createdBy: { name: "Anna", inHouse: true },
  comments: { count: 0, unread: 0, unreadWritten: 0, open: true },
  table: null,
  warning: null,
  vote: null,
  decided: null,
  discardedCount: 0,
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
    unreadComments: calendar.owner.kind === "house" ? { total: 0, written: 0, first: null } : null,
    leftUndecided: [],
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
  it("switches between «Il mio» and the house, through the address", async () => {
    const user = userEvent.setup();
    const { router } = renderHouse({ home: [meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")] });
    const picker = await screen.findByRole("group", { name: "Di chi è il calendario" }, LAZY);
    expect(within(picker).getByRole("button", { name: "Il mio" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("link", { name: "Gestisci la casa" })).toBeNull();

    await user.click(within(picker).getByRole("button", { name: /Casa Milano/ }));
    await waitFor(() => expect(router.state.location.search).toBe(`?casa=${HOUSE}`));
    // The house is managed from the gear on the bar of the calendar.
    await screen.findByRole("button", { name: /^Carbonara/ });
    expect(screen.queryByRole("link", { name: "Gestisci la casa" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Impostazioni del calendario" }));
    const settings = await screen.findByRole("dialog", { name: "Impostazioni del calendario" });
    expect(within(settings).getByRole("link", { name: "Gestisci la casa" })).toHaveAttribute("href", `/casa/${HOUSE}`);
    await user.click(within(settings).getByRole("button", { name: "Chiudi" }));
    await user.click(await screen.findByRole("button", { name: /^Carbonara/ }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByText("Messo da Anna")).toBeInTheDocument();
    // A member changes it: the house meal has the same controls as one's own.
    await openRow(user, panel, "Modifica");
    expect(within(panel).getByRole("button", { name: "Elimina il pasto" })).toBeInTheDocument();
  });

  it("shows a house meal in «Mie» read-only, with a link to the house's week", async () => {
    const user = userEvent.setup();
    renderHouse({ mine: [meal("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { calendarId: HOME, readOnly: true })] });
    const row = await screen.findByRole("button", { name: "Carbonara, pasto di Casa Milano, 3 porzioni" }, LAZY);
    // The dish first, then whose it is.
    expect(row).toHaveTextContent(/^CarbonaraCasa Milano$/);
    expect(within(row).getByTitle("Casa Milano")).toBeInTheDocument();
    await user.click(row);
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByRole("link", { name: "Apri in Casa Milano" })).toHaveAttribute("href", houseCalendarHref(HOUSE, monday));
    expect(within(panel).queryByRole("button", { name: /^(Modifica|Commenti|Porzioni)/ })).toBeNull();
    expect(within(panel).queryByRole("region", { name: /^Commenti/ })).toBeNull();
    expect(within(panel).queryByText(/troppo lontano/)).toBeNull();
  });

  it("says when a shared recipe is no longer shared", async () => {
    const user = userEvent.setup();
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      home: [meal("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { title: "Torta della nonna", recipe: { id: null, available: false, unavailable: "not_shared", slug: null, yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] } })],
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
    const first = await regionOf(today);
    const panel = await addTo(user, first, "Cena");
    await user.click(await within(panel).findByRole("button", { name: /Torta della nonna/ }));
    expect(within(panel).getByRole("button", { name: /Torta della nonna/ })).toHaveTextContent("tua, privata");
    expect(within(panel).getByLabelText("Persone")).toHaveValue("3");
    expect(within(panel).getByText(/È una tua ricetta privata: per metterla nel calendario di Casa Milano la condividi con la casa/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Condividi con Casa Milano e metti in calendario" }));
    await waitFor(() => expect(order).toEqual(["share", "meal"]));
    // Untouched, the people follow who is at the table (§3.3): no number.
    expect(bodies).toEqual([{ date: today, slot: "dinner", kind: "recipe", recipeId: OWN, servings: null }]);
  });

  it("offers the recipes others shared with the house, and a public one without sharing", async () => {
    const user = userEvent.setup();
    const SHARED = "66666666-6666-4666-8666-666666666666";
    const { fetchMock } = renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      shares: [{ recipeId: SHARED, slug: "pasta-di-anna", title: "Pasta di Anna", sharedBy: { name: "Anna", inHouse: true }, mine: false, createdAt: NOW }],
      handlers: { [`POST /calendars/${HOME}/meals`]: () => json(meal("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"), 201) },
    });
    const first = await regionOf(today);
    const panel = await addTo(user, first, "Cena");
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
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument(), LAZY);
    expect(screen.queryByText(/Non sei più in Casa Milano/)).toBeNull();
  });
});

const BIANCA = "aaaa0000-0000-4000-8000-000000000001";
const GIULIA = "aaaa0000-0000-4000-8000-000000000002";
const MARCO = "aaaa0000-0000-4000-8000-000000000003";
const GUEST = "aaaa0000-0000-4000-8000-0000000000aa";
const person = (memberId: string, name: string, me = false) => ({ memberId, name, inHouse: true, me });
const tableOf = (over: Partial<NonNullable<Meal["table"]>> = {}): NonNullable<Meal["table"]> => ({
  present: [person(BIANCA, "Bianca", true), person(GIULIA, "Giulia"), person(MARCO, "Marco")],
  absent: [],
  guests: [],
  size: 3,
  ...over,
});
const MEAL = "abababab-abab-4bab-8bab-abababababab";

describe("«A tavola», presence and the guests (calendario.md §6)", { timeout: 20_000 }, () => {
  async function openMeal(over: Partial<Meal> = {}, handlers: Record<string, Handler> = {}) {
    const user = userEvent.setup();
    const utils = renderHouse({ path: `/calendario?casa=${HOUSE}`, home: [meal(MEAL, { followTable: true, table: tableOf(), ...over })], handlers });
    await user.click(await screen.findByRole("button", { name: /^Carbonara/ }, LAZY));
    return { user, panel: await screen.findByRole("dialog", { name: /^Cena,/ }), ...utils };
  }

  const withRow = async (over: Partial<Meal> = {}, handlers: Record<string, Handler> = {}) => {
    const opened = await openMeal(over, handlers);
    const { toggle, content } = await openRow(opened.user, opened.panel, "A tavola");
    return { ...opened, toggle, table: within(content), panelIn: within(opened.panel) };
  };

  it("with nobody at the table says so, once", async () => {
    const { panel } = await openMeal({ table: tableOf({ present: [], absent: [person(BIANCA, "Bianca", true), person(MARCO, "Marco")], size: 0 }), servings: 4 });
    expect(within(panel).getByLabelText("Porzioni", { selector: "input" })).toHaveValue("4");
    expect(within(panel).queryByText(/0 a tavola/)).toBeNull();
    expect(within(panel).getByText("Nessuno a tavola.")).toBeInTheDocument();
  });

  it("has one switch per person, its state in words, and says who is there while they are closed", async () => {
    const { panel, user } = await openMeal({ table: tableOf({ present: [person(MARCO, "Marco"), person(BIANCA, "Bianca", true)], absent: [person(GIULIA, "Giulia")], size: 2 }), servings: 5 });
    expect(within(panel).queryByRole("switch")).toBeNull();
    expect(within(within(panel).getByRole("list", { name: "Chi è a tavola" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["BTu", "MMarco"]);
    expect(within(panel).getByText("Giulia non c'è.")).toBeInTheDocument();
    const { toggle, content } = await openRow(user, panel, "A tavola");
    expect(toggle).toHaveAccessibleName("Fatto, chi è a tavola");
    const switches = within(within(content).getByRole("list", { name: "Chi è a tavola" })).getAllByRole("switch");
    // The reader first, then by name: a switch never moves a row.
    expect(switches.map((s) => s.getAttribute("aria-label"))).toEqual(["Tu a tavola", "Giulia a tavola", "Marco a tavola"]);
    expect(switches.map((s) => (s as HTMLInputElement).checked)).toEqual([true, false, true]);
    expect(switches.map((s) => s.closest("li")!.textContent)).toEqual(["BTuA tavola", "GGiuliaNon c'è", "MMarcoA tavola"]);
    // No statement dressed as a button, no «Stato: …», no «Segna che …» (Bianca, 22/12/2026).
    expect(within(content).queryByText(/Stato:|Segna che|Ci sarò/)).toBeNull();
  });

  it("shows a member who left in words, with no switch for them", async () => {
    const { table } = await withRow({ table: tableOf({ present: [person(BIANCA, "Bianca", true), { ...person(GIULIA, "Giulia"), inHouse: false }], size: 2 }) });
    const row = table.getByText("Giulia (non è più in casa)").closest("li")!;
    expect(within(row).queryByRole("switch")).toBeNull();
    expect(row).toHaveTextContent("A tavola");
  });

  it("changes presence at once, without moving the focus or going back while it saves", async () => {
    const puts: Array<{ url: string; body: unknown }> = [];
    const afterMe = meal(MEAL, { table: tableOf({ present: [person(GIULIA, "Giulia"), person(MARCO, "Marco")], absent: [person(BIANCA, "Bianca", true)], size: 2 }) });
    const afterGiulia = meal(MEAL, { table: tableOf({ present: [person(MARCO, "Marco")], absent: [person(BIANCA, "Bianca", true), person(GIULIA, "Giulia")], size: 1 }) });
    const pending = deferred<Response>();
    const put = (init: RequestInit | undefined, url: string) => puts.push({ url: url.replace(/^\/api\/v1/, ""), body: JSON.parse(String(init?.body)) });
    const { user, table, setHome } = await withRow(
      {},
      {
        [`PUT /meals/${MEAL}/table/me`]: (init, url) => (put(init, url), pending.promise),
        [`PUT /meals/${MEAL}/table/${GIULIA}`]: (init, url) => (put(init, url), setHome([afterGiulia]), json(afterGiulia)),
      },
    );
    const me = table.getByRole("switch", { name: "Tu a tavola" });
    await user.click(me);
    expect(puts).toEqual([{ url: `/meals/${MEAL}/table/me`, body: { present: false } }]);
    expect(me).not.toBeChecked();
    expect(me.closest("li")).toHaveTextContent("Non c'è");
    expect(me).toHaveAttribute("aria-disabled", "true");
    // Pressed again while it saves: nothing more is sent.
    await user.click(me);
    expect(puts).toHaveLength(1);
    setHome([afterMe]);
    pending.resolve(json(afterMe));
    await waitFor(() => expect(me).not.toHaveAttribute("aria-disabled"));
    expect(me).not.toBeChecked();
    expect(me).toHaveFocus();
    await user.click(table.getByRole("switch", { name: "Giulia a tavola" }));
    expect(puts[1]).toEqual({ url: `/meals/${MEAL}/table/${GIULIA}`, body: { present: false } });
    await waitFor(() => expect(table.getByRole("switch", { name: "Giulia a tavola" })).not.toHaveAttribute("aria-disabled"));
    expect(table.getByRole("switch", { name: "Giulia a tavola" })).not.toBeChecked();
  });

  it("goes back and says why when a presence isn't saved", async () => {
    const { user, panel, table } = await withRow({}, { [`PUT /meals/${MEAL}/table/${GIULIA}`]: () => apiError(503, "DEPENDENCY_UNAVAILABLE", "Riprova tra poco.") });
    await user.click(table.getByRole("switch", { name: "Giulia a tavola" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Riprova tra poco.");
    await waitFor(() => expect(table.getByRole("switch", { name: "Giulia a tavola" })).toBeChecked());
  });

  it("the portions follow who is there, though the version didn't move, and nothing is left to save", async () => {
    const after = meal(MEAL, { followTable: true, servings: 2, table: tableOf({ present: [person(GIULIA, "Giulia"), person(MARCO, "Marco")], absent: [person(BIANCA, "Bianca", true)], size: 2 }) });
    const { user, panel, panelIn, table, setHome } = await withRow({}, { [`PUT /meals/${MEAL}/table/me`]: () => (setHome([after]), json(after)) });
    expect(panelIn.getByRole("textbox", { name: "Porzioni" })).toHaveValue("3");
    await user.click(table.getByRole("switch", { name: "Tu a tavola" }));
    await waitFor(() => expect(panelIn.getByRole("textbox", { name: "Porzioni" })).toHaveValue("2"));
    expect(within(panel).queryByRole("button", { name: "Salva" })).toBeNull();
  });

  it("«Come chi è a tavola» goes on and off, and a number by hand turns it off", async () => {
    const patches: unknown[] = [];
    const byHand = { followTable: false, servings: 4, table: tableOf({ present: [person(BIANCA, "Bianca", true), person(MARCO, "Marco")], absent: [person(GIULIA, "Giulia")], size: 2 }) };
    const { user, table, panelIn, setHome } = await withRow(byHand, {
      [`PATCH /meals/${MEAL}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { followTable?: boolean; servings?: number };
        patches.push(body);
        const now = meal(MEAL, { ...byHand, version: patches.length, followTable: body.followTable ?? false, servings: body.servings ?? 2 });
        setHome([now]);
        return json(now);
      },
    });
    expect(screen.getByRole("button", { name: /^Carbonara, 4/ })).toHaveTextContent("Giulia non c'è");
    const follow = () => table.getByRole("switch", { name: "Porzioni come chi è a tavola" });
    expect(follow()).not.toBeChecked();
    // A number not saved yet gives way.
    await user.click(panelIn.getByRole("button", { name: "Porzioni: più" }));
    expect(panelIn.getByRole("button", { name: "Salva" })).toBeInTheDocument();
    await user.click(follow());
    await waitFor(() => expect(panelIn.getByRole("textbox", { name: "Porzioni" })).toHaveValue("2"));
    await waitFor(() => expect(follow()).not.toHaveAttribute("aria-disabled"));
    expect(follow()).toBeChecked();
    expect(panelIn.queryByRole("button", { name: "Salva" })).toBeNull();
    await user.click(panelIn.getByRole("button", { name: "Porzioni: più" }));
    expect(panelIn.getByText("Salvando, restano 3 porzioni anche se cambia chi è a tavola.")).toBeInTheDocument();
    await user.click(panelIn.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(panelIn.queryByRole("button", { name: "Salva" })).toBeNull());
    expect(panelIn.getByRole("form", { name: "Porzioni" })).toHaveFocus();
    expect(follow()).not.toBeChecked();
    expect(patches).toEqual([{ expectedVersion: 0, followTable: true }, { expectedVersion: 1, servings: 3 }]);
  });

  it("turned off with a number not saved yet, «Come chi è a tavola» saves that number instead of losing it", async () => {
    const patches: unknown[] = [];
    const { user, table, panelIn, setHome } = await withRow({ servings: 2 }, {
      [`PATCH /meals/${MEAL}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { followTable?: boolean; servings?: number };
        patches.push(body);
        const now = meal(MEAL, { version: patches.length, followTable: body.followTable ?? false, servings: body.servings ?? 2, table: tableOf() });
        setHome([now]);
        return json(now);
      },
    });
    const follow = () => table.getByRole("switch", { name: "Porzioni come chi è a tavola" });
    for (let i = 0; i < 3; i++) await user.click(panelIn.getByRole("button", { name: "Porzioni: più" }));
    await user.click(follow());
    await waitFor(() => expect(follow()).not.toHaveAttribute("aria-disabled"));
    expect(patches).toEqual([{ expectedVersion: 0, servings: 5 }]);
    expect(follow()).not.toBeChecked();
    expect(panelIn.getByRole("textbox", { name: "Porzioni" })).toHaveValue("5");
    expect(panelIn.queryByRole("button", { name: "Salva" })).toBeNull();
  });

  it("a guest half written is said on the button that closed it", async () => {
    const { user, table, toggle } = await withRow();
    await user.click(table.getByRole("button", { name: "Aggiungi un ospite" }));
    expect(toggle).toHaveAccessibleName("Fatto, chi è a tavola");
    await user.type(table.getByLabelText("Nome (se vuoi)"), "Sara");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAccessibleName("Da salvare, chi è a tavola");
    await user.click(toggle);
    expect(table.getByLabelText("Nome (se vuoi)")).toHaveValue("Sara");
    await user.click(table.getByRole("button", { name: "Lascia stare" }));
    expect(toggle).toHaveAccessibleName("Fatto, chi è a tavola");
  });

  it.each(["saved", "refused"] as const)("in the day, the answer to a switch that comes while adding elsewhere keeps what is being added (%s)", async (how) => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const user = userEvent.setup();
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    renderHouse({
      path: `/calendario?casa=${HOUSE}&vista=giorno&data=${monday}`,
      home: [meal(MEAL, { followTable: true, table: tableOf() })],
      handlers: { [`PUT /meals/${MEAL}/table/me`]: () => waiting.then(() => (how === "saved" ? json(meal(MEAL, { table: tableOf() })) : apiError(500, "INTERNAL", "Qualcosa non va."))) },
    });
    const card = await screen.findByRole("article", { name: "Carbonara" }, LAZY);
    const { content } = await openRow(user, card, "A tavola");
    const mine = within(content).getByRole("switch", { name: "Tu a tavola" });
    await user.click(mine);
    await user.click(screen.getByRole("button", { name: "Aggiungi pranzo" }));
    const panel = await screen.findByRole("dialog", { name: /^Aggiungi a pranzo/ });
    await user.type(within(panel).getByLabelText("Cosa mangiate"), "pizza fuori");
    answer();
    await waitFor(() => expect(mine).not.toHaveAttribute("aria-disabled"));
    if (how === "refused") expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog", { name: /^Aggiungi a pranzo/ })).getByLabelText("Cosa mangiate")).toHaveValue("pizza fuori");
  });

  it("only says who is there on a day outside the write window", async () => {
    const past = { followTable: true, table: tableOf({ present: [person(BIANCA, "Bianca", true)], absent: [person(GIULIA, "Giulia")], size: 1 }) };
    const { panel } = await openMeal(past, {
      [`GET /calendars/${HOME}/days`]: (_init, url) => json({ ...daysFor(calendars[1]!, url, [meal(MEAL, past)]), writableFrom: addDays(today, 1), writableTo: addDays(today, 180) }),
    });
    expect(within(panel).getByText("Questo giorno non si cambia più.")).toBeInTheDocument();
    expect(within(within(panel).getByRole("list", { name: "Chi è a tavola" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["BTu"]);
    expect(within(panel).getByText("Giulia non c'è.")).toBeInTheDocument();
    expect(within(panel).queryByRole("switch")).toBeNull();
    expect(within(panel).queryByRole("button", { name: /chi è a tavola/ })).toBeNull();
    expect(within(panel).queryByRole("button", { name: /^(Nota|Elimina|Sposta)/ })).toBeNull();
  });

  it("adds a guest with what they don't eat, and shows the needs only of one's own guests", async () => {
    const posts: unknown[] = [];
    const guests = [
      { id: GUEST, name: "Luca", mine: true, needs: { allergens: ["glutine" as const], avoidedIngredients: [] } },
      { id: "aaaa0000-0000-4000-8000-0000000000bb", name: null, mine: false, needs: null },
    ];
    const { user, table } = await withRow(
      { table: tableOf({ guests, size: 5 }) },
      {
        [`POST /meals/${MEAL}/guests`]: (init) => {
          posts.push(JSON.parse(String(init?.body)));
          return json(meal(MEAL, { table: tableOf() }), 201);
        },
      },
    );
    expect(table.getByText("Luca (ospite)")).toBeInTheDocument();
    expect(table.getByText("Non mangia: glutine")).toBeInTheDocument();
    expect(table.getByText("Un ospite")).toBeInTheDocument();
    await user.click(table.getByRole("button", { name: "Aggiungi un ospite" }));
    await user.type(table.getByLabelText("Nome (se vuoi)"), "Sara");
    await user.click(table.getByRole("button", { name: "Sesamo" }));
    await user.click(table.getByRole("button", { name: "Aggiungi a tavola" }));
    await waitFor(() => expect(posts).toEqual([{ name: "Sara", allergens: ["sesamo"], avoidedIngredientIds: [] }]));
    // The form is gone: the focus goes to the word that opened it.
    await waitFor(() => expect(table.getByRole("button", { name: "Aggiungi un ospite" })).toHaveFocus());
  });

  it("Escape in the list of what a guest doesn't eat closes the list, then the panel", async () => {
    const { user, panel, table } = await withRow({}, { "GET /ingredients/suggest": () => json({ items: [{ id: RECIPE, name: "sedano" }] }) });
    await user.click(table.getByRole("button", { name: "Aggiungi un ospite" }));
    const field = table.getByRole("combobox");
    await user.type(field, "sed");
    await waitFor(() => expect(field).toHaveAttribute("aria-expanded", "true"));
    await user.keyboard("{Escape}");
    expect(field).toHaveAttribute("aria-expanded", "false");
    expect(panel).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("warns without saying who or what, and gives the reader their own detail", async () => {
    const { panel } = await openMeal({
      warning: { you: ["uova"], yourGuests: [GUEST], someone: true },
      table: tableOf({ guests: [{ id: GUEST, name: "Luca", mine: true, needs: { allergens: ["uova"], avoidedIngredients: [] } }], size: 4 }),
    });
    expect(screen.getByRole("button", { name: /^Carbonara/ })).toHaveTextContent("Non puoi mangiarla");
    expect(within(panel).getByText("Non puoi mangiarla: contiene uova.")).toBeInTheDocument();
    expect(within(panel).getByText("Luca (ospite) non può mangiarla.")).toBeInTheDocument();
    expect(within(panel).getByText("Qualcuno a tavola non può mangiarla.")).toBeInTheDocument();
  });

  it("in «Mie», asks about a house meal next to one's own, and only lets you change your own presence", async () => {
    const puts: string[] = [];
    const user = userEvent.setup();
    renderHouse({
      mine: [
        meal("cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd", { calendarId: MINE, title: "Pasta al pesto", houseId: null, houseName: null, createdBy: null }),
        meal(MEAL, { readOnly: true, table: tableOf() }),
      ],
      handlers: { [`PUT /meals/${MEAL}/table/me`]: (_i, url) => (puts.push(url), json(meal(MEAL, { readOnly: false, table: tableOf() }))) },
    });
    const row = await screen.findByRole("button", { name: /^Carbonara, pasto di Casa Milano/ }, LAZY);
    expect(row).toHaveAccessibleName(/, hai anche un pasto tuo/);
    await user.click(row);
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByText(/Hai anche una cena tua lunedì: ci sei alla cena di casa\?/)).toBeInTheDocument();
    // Only one's own actions: the others change in the house calendar.
    const { content } = await openRow(user, panel, "A tavola");
    expect(within(content).getAllByRole("switch").map((s) => s.getAttribute("aria-label"))).toEqual(["Tu a tavola"]);
    expect(within(content).queryByRole("button")).toBeNull();
    expect(within(panel).queryByRole("button", { name: /^(Nota|Elimina|Sposta)/ })).toBeNull();
    await user.click(within(content).getByRole("switch", { name: "Tu a tavola" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(await screen.findByText(/Il pasto esce dal tuo calendario: se cambi idea, lo trovi nel calendario di casa/)).toBeInTheDocument();
  });

  it("in «Mie», a house meal still lets one add another to its place", async () => {
    const user = userEvent.setup();
    renderHouse({ mine: [meal(MEAL, { date: today, readOnly: true, table: tableOf() })] });
    await user.click(await screen.findByRole("button", { name: /^Carbonara, pasto di Casa Milano/ }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).queryByRole("button", { name: "Altro" })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Aggiungi un altro pasto a cena" }));
    expect(await screen.findByRole("dialog", { name: /^Aggiungi a cena,/ })).toBeInTheDocument();
  });

  it("after a move to another day, says everyone is back at the table and asks about the guests (§4.4)", async () => {
    const patches: Array<{ date: string }> = [];
    const deletes: string[] = [];
    const guests = [
      { id: GUEST, name: "Luca", mine: true, needs: null },
      { id: "aaaa0000-0000-4000-8000-0000000000bb", name: null, mine: false, needs: null },
    ];
    const { user, panel } = await openMeal(
      { table: tableOf({ present: [person(BIANCA, "Bianca", true), person(MARCO, "Marco")], absent: [person(GIULIA, "Giulia")], guests, size: 4 }) },
      {
        [`PATCH /meals/${MEAL}`]: (init) => {
          const body = JSON.parse(String(init?.body)) as { date: string };
          patches.push(body);
          return json(meal(MEAL, { date: body.date, version: 1, table: tableOf({ guests, size: 5 }) }));
        },
        [`DELETE /meals/${MEAL}/guests/${GUEST}`]: (_i, url) => (deletes.push(url), new Response(null, { status: 204 })),
        [`DELETE /meals/${MEAL}/guests/aaaa0000-0000-4000-8000-0000000000bb`]: (_i, url) => (deletes.push(url), new Response(null, { status: 204 })),
      },
    );
    expect(screen.getByRole("button", { name: /^Carbonara/ })).toHaveTextContent("Giulia non c'è");
    await openRow(user, panel, "Modifica");
    await user.click(within(panel).getByRole("button", { name: "Sposta in un altro giorno" }));
    const dayField = within(panel).getAllByRole("spinbutton")[0]!;
    await user.click(dayField);
    // One day back, or on the 1st to the end of the same month: always in the write window.
    await user.keyboard("{ArrowDown}");
    await user.click(within(panel).getByRole("button", { name: "Sposta qui" }));
    await waitFor(() => expect(patches).toHaveLength(1));
    const notice = await screen.findByText(/a tavola tornano tutti, controlla chi c'è\. Luca e un ospite vengono anche \S+\?/);
    expect(patches[0]!.date).not.toBe(monday);
    await user.click(within(notice.parentElement!).getByRole("button", { name: "Toglili" }));
    await waitFor(() => expect(deletes).toHaveLength(2));
    expect(await screen.findByText("Ospiti tolti.")).toBeInTheDocument();
  });

  it("names one's own guest on the row when only they can't eat it", async () => {
    await openMeal({
      warning: { you: null, yourGuests: [GUEST], someone: false },
      table: tableOf({ guests: [{ id: GUEST, name: "Luca", mine: true, needs: { allergens: ["uova"], avoidedIngredients: [] } }], size: 4 }),
    });
    expect(screen.getByRole("button", { name: /^Carbonara/ })).toHaveTextContent("Un tuo ospite non può mangiarla");
  });

  it("sends a number when the people are changed by hand in a house", async () => {
    const bodies: unknown[] = [];
    const user = userEvent.setup();
    renderHouse({
      path: `/calendario?casa=${HOUSE}`,
      handlers: { [`POST /calendars/${HOME}/meals`]: (init) => (bodies.push(JSON.parse(String(init?.body))), json(meal("f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0"), 201)) },
    });
    const first = await regionOf(today);
    const panel = await addTo(user, first, "Cena");
    await user.click(await within(panel).findByRole("button", { name: "Carbonara" }));
    expect(within(panel).getByText(/Seguono chi è a tavola/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Persone: più" }));
    expect(within(panel).getByText(/Restano queste/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Metti in calendario" }));
    await waitFor(() => expect(bodies).toEqual([{ date: today, slot: "dinner", kind: "recipe", recipeId: RECIPE, servings: 4 }]));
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


it("opens a house day without fetching or marking meal comments read, until their row opens", async () => {
  const user = userEvent.setup();
  const { router, fetchMock } = renderHouse({ home: [meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { comments: { count: 2, unread: 2, unreadWritten: 2, open: true } })], path: `/calendario?casa=${HOUSE}&vista=giorno&data=${monday}` });
  await screen.findByRole("article", { name: "Carbonara" }, LAZY);
  await openRow(user, screen.getByRole("article", { name: "Carbonara" }), "Modifica");
  expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/comments"))).toBe(false);
  await openRow(user, screen.getByRole("article", { name: "Carbonara" }), "Commenti");
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/comments"))).toBe(true));
  await user.click(screen.getByRole("button", { name: "Giorno dopo" }));
  await waitFor(() => expect(router.state.location.search).toContain(`data=${addDays(monday, 1)}`));
  expect(router.state.location.search).toContain(`casa=${HOUSE}`);
  await user.click(screen.getByRole("button", { name: "Settimana" }));
  expect(router.state.location.search).toContain(`casa=${HOUSE}`);
});
