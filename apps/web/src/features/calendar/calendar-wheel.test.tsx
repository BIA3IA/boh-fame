import type { CalendarDays, CalendarSummary, HistoricalOption, Meal, MealComment, MealOption, MealWheelDraw, OptionHistory } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { addDays, daysFrom, zonedDate } from "@boh/domain";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { drawLine, wheelFor } from "./choice.ts";
import { systemLine } from "./data.ts";

/** Step 4c (docs/algoritmi/calendario-proposte.md §6, §12.6): the wheel of one meal on the page. */

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const MEAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const O1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const O2 = "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2";
const O3 = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3";
const D1 = "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1";
const D2 = "d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2";
const NOW = "2026-12-21T10:00:00.000Z";
const LAZY = { timeout: 8000 };
/** The wheel turns for 5.2 seconds. */
const TURN = 5400;

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const today = zonedDate(new Date());
const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];

const option = (id: string, title: string, over: Partial<MealOption> = {}): MealOption => ({
  id,
  kind: "free",
  title,
  recipe: null,
  wasMeal: false,
  proposedBy: { name: "Giulia", inHouse: true },
  mine: false,
  selectable: true,
  votes: { count: 0, voters: [], mine: false },
  standing: "none",
  warning: null,
  canWithdraw: false,
  canRemove: false,
  ...over,
});
/** Two tied and one behind. */
const three = [option(O1, "Gricia", { standing: "tied" }), option(O2, "Vellutata", { standing: "tied" }), option(O3, "Pizza fuori")];
const two = [option(O1, "Gricia"), option(O2, "Vellutata")];

const undecided = (options: MealOption[], over: Partial<Meal> = {}): Meal => ({
  id: MEAL,
  calendarId: HOME,
  date: today,
  slot: "dinner",
  position: 0,
  kind: "undecided",
  title: "Da decidere",
  recipe: null,
  servings: 2,
  followTable: true,
  note: null,
  createdBy: { name: "Bianca", inHouse: true },
  table: null,
  warning: null,
  comments: { count: 0, unread: 0, unreadWritten: 0, open: true },
  vote: { round: 1, open: true, closeRule: "manual", closesAt: null, closing: false, awaitingMyVote: false, options },
  decided: null,
  wheel: null,
  discardedCount: 0,
  readOnly: false,
  houseId: HOUSE,
  houseName: "Casa Milano",
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const personal: Partial<Meal> = { calendarId: MINE, houseId: null, houseName: null, createdBy: null, followTable: false };

const draw = (over: Partial<MealWheelDraw> = {}): MealWheelDraw => ({
  id: D1,
  seq: 1,
  round: 1,
  scope: "tied",
  entries: [
    { optionId: O1, kind: "free", title: "Gricia" },
    { optionId: O2, kind: "free", title: "Vellutata" },
  ],
  winnerIndex: 1,
  automatic: false,
  drawnBy: { name: "Bianca", inHouse: true },
  undone: false,
  createdAt: NOW,
  ...over,
});
/** The meal the wheel decided with that draw. */
const decidedBy = (d: MealWheelDraw, over: Partial<Meal> = {}): Meal =>
  undecided([], {
    kind: "free",
    title: d.entries[d.winnerIndex]!.title,
    vote: null,
    decided: { round: d.round, how: d.automatic ? "deadline_wheel" : "wheel", at: NOW, by: d.drawnBy, tally: null, undoUntil: NOW, decidedVersion: 1 },
    wheel: { draws: d.seq, last: d },
    discardedCount: d.entries.length - 1,
    version: 1,
    ...over,
  });
const refusal = (code: string, message: string, details: Record<string, unknown>) => json({ error: { code, message, fieldErrors: {}, retryable: false, requestId: "r", details } }, 409);
const DRAWS = `POST /meals/${MEAL}/wheel/draws`;
/** The server that spins to that draw, and from then on shows its meal. */
const spinsTo = (d: MealWheelDraw, over: Partial<Meal> = {}) => (week: { meals: Meal[] }): Record<string, Handler> => ({
  [DRAWS]: () => {
    week.meals = [decidedBy(d, over)];
    return json({ draw: d, meal: week.meals[0] }, 201);
  },
});

function open(meals: Meal[], handlers: (week: { meals: Meal[] }) => Record<string, Handler> = () => ({}), where: "house" | "mine" = "house", view = "") {
  const week = { meals };
  const days: Handler = (_init, url) => {
    const q = new URL(url, "http://x").searchParams;
    const [from, to] = [q.get("from")!, q.get("to")!];
    const calendar = calendars[url.includes(HOME) ? 1 : 0]!;
    const inHouse = calendar.owner.kind === "house";
    return json({
      calendar,
      from,
      to,
      today,
      writableFrom: addDays(today, -14),
      writableTo: addDays(today, 180),
      days: daysFrom(from, to).map((date) => ({ date, meals: week.meals.filter((m) => m.date === date), tableSize: inHouse ? 2 : null })),
      unreadComments: inHouse ? { total: 0, written: 0, first: null } : null,
      leftUndecided: [],
    } satisfies CalendarDays);
  };
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: where === "house" ? [{ id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 }] : [], maxHouses: 3 }),
    "GET /calendars": () => json({ items: where === "house" ? calendars : calendars.slice(0, 1) }),
    [`GET /calendars/${MINE}/days`]: days,
    [`GET /calendars/${HOME}/days`]: days,
    [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
    [`GET /meals/${MEAL}/comments`]: () => json({ items: [], count: 0, open: true, full: false }),
    ...handlers(week),
  });
  renderRoutes(routes, `/calendario?${where === "house" ? `casa=${HOUSE}` : ""}${view}`);
  return { fetchMock, week, user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }) };
}
type User = ReturnType<typeof open>["user"];

const screenOf = ({ wide = false, still = false } = {}) =>
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width") ? wide : query.includes("reduced-motion") && still, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** The week read again by itself, as every 15 seconds. */
const poll = () => pass(CALENDAR_LIMITS.housePollSeconds * 1000 + 100);
const panelOf = async (user: User) => {
  await user.click(await screen.findByRole("button", { name: /Da decidere/ }, LAZY));
  return screen.findByRole("dialog");
};
/** On a phone the wheel has its own sheet, over the panel of the meal. */
const wheelSheet = () => screen.findByRole("dialog", { name: /^La ruota per / });
const askWheel = async (user: User, panel: HTMLElement) => user.click(within(panel).getByRole("button", { name: "Gira la ruota" }));
/** From `hold` on, the answers about the week are the ones of that moment, given only at `release`. */
function slowWeek(fetchMock: ReturnType<typeof stubApi>) {
  const answer = fetchMock.getMockImplementation()!;
  const gate = deferred<void>();
  let held = false;
  fetchMock.mockImplementation(async (url, init) => {
    const wait = held && url.includes("/days");
    const said = await answer(url, init);
    if (wait) await gate.promise;
    return said;
  });
  return { hold: (on = true) => void (held = on), release: () => gate.resolve() };
}
const announced = (where: HTMLElement) => within(where).getAllByRole("status").map((s) => s.textContent).join(" ");
const spinsSent = (fetchMock: ReturnType<typeof stubApi>) => fetchMock.mock.calls.filter(([url, init]) => init?.method === "POST" && url.endsWith("/wheel/draws")).map(([, init]) => ({ body: JSON.parse(String(init!.body)) as unknown, key: new Headers(init!.headers).get("Idempotency-Key") }));

beforeAll(() => import("./CalendarPage.tsx"), 60_000);
const scrolled = vi.fn();
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  scrolled.mockReset();
  Element.prototype.scrollIntoView = scrolled;
  // The wheel is never on screen whole: whoever asked for it gets the page scrolled to it.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: -10, bottom: 10, left: 0, right: 0, width: 0, height: 20, x: 0, y: -10, toJSON: () => ({}) });
  screenOf();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("«Gira la ruota»", () => {
  it("turns between the tied ones unless one asks for all, and sends what the page knew", async () => {
    const { user, fetchMock } = open([undecided(three)], spinsTo(draw()));
    const panel = await panelOf(user);
    await askWheel(user, panel);
    const sheet = await wheelSheet();
    const slices = () => within(within(sheet).getByRole("list", { name: "Piatti sulla ruota" })).getAllByRole("listitem").map((li) => li.textContent);
    expect(within(sheet).getByRole("button", { name: "Solo le pari (2)" })).toHaveAttribute("aria-pressed", "true");
    expect(slices()).toEqual(["Gricia", "Vellutata"]);
    await user.click(within(sheet).getByRole("button", { name: "Tutte (3)" }));
    expect(slices()).toEqual(["Gricia", "Vellutata", "Pizza fuori"]);
    await user.click(within(sheet).getByRole("button", { name: "Solo le pari (2)" }));
    expect(sheet).toHaveTextContent("Decide la ruota: il risultato vale per tutta la casa.");
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(spinsSent(fetchMock)).toHaveLength(1));
    expect(spinsSent(fetchMock)[0]).toEqual({ body: { expectedRound: 1, expectedDraws: 0, scope: "tied" }, key: expect.any(String) });
  });

  it("sends «Tutte» and the spins already made", async () => {
    const { user, fetchMock } = open([undecided(three, { wheel: { draws: 2, last: draw({ seq: 2, undone: true }) } })], spinsTo(draw({ id: D2, seq: 3, scope: "all" })));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Tutte (3)" }));
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(spinsSent(fetchMock)[0]?.body).toEqual({ expectedRound: 1, expectedDraws: 2, scope: "all" }));
  });

  it("has nothing to choose when no option is ahead of another", async () => {
    const { user } = open([undecided(two)]);
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    expect(within(sheet).queryByRole("group", { name: "Quali opzioni vanno sulla ruota" })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Gira" })).toBeEnabled();
  });

  it("tells the result only when the wheel stops: neither its panel nor the week says it before", async () => {
    const { user } = open([undecided(three)], spinsTo(draw()));
    const panel = await panelOf(user);
    await askWheel(user, panel);
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    await pass(3000);
    expect(within(sheet).getByRole("button", { name: "La ruota gira…" })).toHaveAttribute("aria-disabled", "true");
    expect(within(panel).getByRole("heading", { name: "Da decidere" })).toBeInTheDocument();
    expect(screen.getAllByText("Da decidere").length).toBeGreaterThan(1);
    expect(sheet).not.toHaveTextContent("Ha deciso la ruota");
    await pass(TURN);
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
    expect(sheet).toHaveTextContent("Girata da Bianca, tra Gricia e Vellutata.");
    expect(within(panel).getByRole("heading", { name: "Vellutata" })).toBeInTheDocument();
    expect(screen.queryByText("Da decidere")).not.toBeInTheDocument();
    // «Gira» is gone with the focus on it: it goes to what one may want now.
    expect(within(sheet).queryByRole("button", { name: /^Gira/ })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Annulla" })).toHaveFocus();
  });

  it("focuses «Annulla» without scrolling to it: the pointer and the slice stay where they are", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const { user } = open([undecided(three)], spinsTo(draw()));
    const panel = await panelOf(user);
    await askWheel(user, panel);
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    await pass(TURN);
    const annulla = within(sheet).getByRole("button", { name: "Annulla" });
    expect(annulla).toHaveFocus();
    const calls = focus.mock.calls.filter((_, i) => focus.mock.contexts[i] === annulla);
    expect(calls.length).toBeGreaterThan(0);
    for (const [options] of calls) expect(options).toEqual({ preventScroll: true });
  });

  it("never turns again when the week is read again", async () => {
    const { user, week } = open([undecided(three)], spinsTo(draw()));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    await pass(TURN);
    // The same draw, in an answer that is not the same object nor the same meal.
    week.meals = [{ ...week.meals[0]!, version: 2, comments: { count: 1, unread: 0, unreadWritten: 0, open: true } }];
    await poll();
    expect(sheet).toBeInTheDocument();
    expect(announced(sheet)).not.toContain("La ruota gira…");
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
  });

  it("with reduced motion gives the result at once", async () => {
    screenOf({ still: true });
    const { user } = open([undecided(three)], spinsTo(draw()));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await pass(500);
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("on a wide screen turns in the drawer, without a second dialog", async () => {
    screenOf({ wide: true });
    const { user } = open([undecided(three)], spinsTo(draw()));
    const panel = await panelOf(user);
    await askWheel(user, panel);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(panel).getByRole("heading", { name: /^La ruota per / })).toHaveFocus();
    await user.click(within(panel).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(panel)).toContain("La ruota gira…"));
    await pass(TURN);
    expect(announced(panel)).toContain("Ha deciso la ruota: Vellutata");
    await user.click(within(within(panel).getByRole("region", { name: /^La ruota per / })).getByRole("button", { name: "Chiudi" }));
    expect(panel).toHaveTextContent("Ha deciso la ruota: Vellutata.");
    expect(within(panel).getByRole("button", { name: "Annulla" })).toHaveFocus();
  });

  it("in the day view and in one's own calendar works the same, without speaking of the house", async () => {
    const mine = draw({ drawnBy: null });
    const { user } = open([undecided(three, personal)], spinsTo(mine, personal), "mine", `vista=giorno&data=${today}`);
    const card = await screen.findByRole("article", { name: /Da decidere/ }, LAZY);
    await askWheel(user, card);
    const sheet = await wheelSheet();
    expect(sheet).not.toHaveTextContent("casa");
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    await pass(TURN);
    expect(sheet).toHaveTextContent("Girata tra Gricia e Vellutata.");
  });
});

describe("closing and «Annulla»", () => {
  const undo = `DELETE /meals/${MEAL}/decision`;
  const spinOnce = async (extra: Record<string, Handler> = {}) => {
    const page = open([undecided(three)], (week) => ({ ...spinsTo(draw())(week), ...extra }));
    const panel = await panelOf(page.user);
    await askWheel(page.user, panel);
    const sheet = await wheelSheet();
    await page.user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    return { ...page, panel, sheet };
  };

  it("takes the decision back, and the wheel can turn again", async () => {
    let asked = "";
    const page = await spinOnce({
      [undo]: (_init, url) => {
        asked = url;
        page.week.meals = [undecided(three, { version: 2, wheel: { draws: 1, last: draw({ undone: true }) }, vote: { ...undecided(three).vote!, round: 1 } })];
        return new Response(null, { status: 204 });
      },
    });
    await pass(TURN);
    await page.user.click(within(page.sheet).getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^La ruota per / })).not.toBeInTheDocument());
    expect(asked).toContain("round=1&decidedVersion=1");
    expect(page.panel).toHaveTextContent("Scelta annullata: si torna a votare.");
    expect(await within(page.panel).findByRole("button", { name: "Gira la ruota" })).toBeEnabled();
    // The undone spin is history, not something to show.
    await poll();
    expect(within(page.panel).queryByText(/La ruota gira/)).not.toBeInTheDocument();
  });

  it("offers «Annulla» for 10 seconds from when the wheel stops, not from when it starts", async () => {
    const { sheet } = await spinOnce();
    await pass(TURN);
    await pass(8000);
    expect(within(sheet).getByRole("button", { name: "Annulla" })).toBeInTheDocument();
    await pass(2500);
    expect(within(sheet).queryByRole("button", { name: "Annulla" })).not.toBeInTheDocument();
    // The focus doesn't fall out of the sheet with it.
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
  });

  it("closed while it turns, says the result at once with its «Annulla»", async () => {
    const { user, panel, sheet } = await spinOnce();
    await user.click(within(sheet).getByRole("button", { name: "Chiudi" }));
    expect(screen.queryByRole("dialog", { name: /^La ruota per / })).not.toBeInTheDocument();
    expect(within(panel).getByRole("heading", { name: "Vellutata" })).toBeInTheDocument();
    expect(announced(panel)).toContain("Ha deciso la ruota: Vellutata.");
    expect(within(panel).getByRole("button", { name: "Annulla" })).toHaveFocus();
    await pass(TURN);
    expect(announced(panel)).not.toContain("La ruota gira…");
  });

  it("Escape closes only the sheet, and gives the focus back to «Gira la ruota»", async () => {
    const { user } = open([undecided(three)]);
    const panel = await panelOf(user);
    await askWheel(user, panel);
    await wheelSheet();
    await user.keyboard("{Escape}");
    expect(screen.getAllByRole("dialog")).toEqual([panel]);
    expect(within(panel).getByRole("button", { name: "Gira la ruota" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("a wheel turned by someone else", () => {
  it("turns here too with the same result, without a sheet, moving the focus or scrolling", async () => {
    const { user, week } = open([undecided(three)]);
    const panel = await panelOf(user);
    const vote = within(panel).getByRole("button", { name: /^Mi va: Gricia/ });
    act(() => vote.focus());
    const theirs = draw({ drawnBy: { name: "Giulia", inHouse: true } });
    week.meals = [decidedBy(theirs)];
    await poll();
    expect(announced(panel)).toContain("La ruota gira…");
    expect(screen.getAllByRole("dialog")).toEqual([panel]);
    expect(within(panel).getByRole("heading", { name: "Da decidere" })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /^Gira/ })).not.toBeInTheDocument();
    await pass(TURN);
    expect(announced(panel)).toContain("Ha deciso la ruota: Vellutata");
    expect(panel).toHaveTextContent("Girata da Giulia, tra Gricia e Vellutata.");
    expect(scrolled).not.toHaveBeenCalled();
    // Who didn't spin has no «Annulla» here.
    const region = within(panel).getByRole("region", { name: /^La ruota per / });
    expect(within(region).queryByRole("button", { name: "Annulla" })).not.toBeInTheDocument();
    expect(region).not.toContainElement(document.activeElement as HTMLElement);
    await user.click(within(region).getByRole("button", { name: "Chiudi" }));
    expect(within(panel).getByText("Opzioni scartate (1)")).toBeInTheDocument();
  });

  it("turned by the deadline says so", async () => {
    const { user, week } = open([undecided(three)]);
    const panel = await panelOf(user);
    week.meals = [decidedBy(draw({ automatic: true, drawnBy: null }))];
    await poll();
    await pass(TURN);
    expect(panel).toHaveTextContent("Pari alla scadenza: ha deciso la ruota");
    expect(panel).toHaveTextContent("Girata alla scadenza, tra Gricia e Vellutata.");
  });

  it("among more than two options counts them, because the legend has the names", async () => {
    const { user, week } = open([undecided(three)]);
    const panel = await panelOf(user);
    week.meals = [decidedBy(draw({ drawnBy: { name: "Giulia", inHouse: true }, entries: three.map((o) => ({ optionId: o.id, kind: "free" as const, title: o.title })) }))];
    await poll();
    await pass(TURN);
    expect(panel).toHaveTextContent("Girata da Giulia, tra 3 opzioni.");
    expect(panel).not.toHaveTextContent("tra Gricia");
    expect(within(panel).getByRole("list", { name: "Piatti sulla ruota" })).toHaveTextContent("Pizza fuori");
  });

  it("already decided when the panel opens is only told", async () => {
    const { user } = open([decidedBy(draw())]);
    await user.click(await screen.findByRole("button", { name: /Vellutata/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    expect(within(panel).queryByRole("figure")).not.toBeInTheDocument();
    expect(panel).toHaveTextContent("Ha deciso la ruota");
  });

  it("a moment before mine: my wheel turns to theirs, and it isn't mine to take back", async () => {
    const theirs = draw({ winnerIndex: 0, drawnBy: { name: "Giulia", inHouse: true } });
    const { user, fetchMock } = open([undecided(three)], (week) => ({
      [DRAWS]: () => {
        week.meals = [decidedBy(theirs)];
        return refusal("VERSION_CONFLICT", "La ruota è appena stata girata: ecco il risultato.", { draw: theirs, meal: week.meals[0] });
      },
    }));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    slowWeek(fetchMock).hold(); // the refusal itself says the draw
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    await pass(TURN);
    expect(announced(sheet)).toContain("Ha deciso la ruota: Gricia");
    expect(sheet).toHaveTextContent("Girata da Giulia");
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Annulla" })).not.toBeInTheDocument();
  });

  it("undone meanwhile: says it and lets me spin again from there", async () => {
    let times = 0;
    const undone = draw({ undone: true });
    const { user, fetchMock } = open([undecided(three)], (week) => ({
      [DRAWS]: () => {
        if (times++ > 0) return spinsTo(draw({ id: D2, seq: 2 }))(week)[DRAWS]!(undefined, "");
        week.meals = [undecided(three, { version: 2, wheel: { draws: 1, last: undone } })];
        return refusal("VERSION_CONFLICT", "La ruota è già stata girata e annullata: riguarda le opzioni e girala di nuovo.", { draw: undone, meal: week.meals[0] });
      },
    }));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("La ruota è già stata girata e annullata");
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(spinsSent(fetchMock)).toHaveLength(2));
    const [first, second] = spinsSent(fetchMock);
    expect(second!.body).toEqual({ expectedRound: 1, expectedDraws: 1, scope: "tied" });
    expect(second!.key).not.toBe(first!.key);
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
  });

  it("chosen by hand meanwhile: the wheel closes and the panel says why", async () => {
    const chosen = undecided([], { kind: "free", title: "Pizza fuori", vote: null, version: 1, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Giulia", inHouse: true }, tally: null, undoUntil: NOW, decidedVersion: 1 } });
    const { user } = open([undecided(three)], (week) => ({
      [DRAWS]: () => {
        week.meals = [chosen];
        return refusal("VOTE_CLOSED", "Il pasto è già deciso.", { meal: chosen });
      },
    }));
    const panel = await panelOf(user);
    await askWheel(user, panel);
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^La ruota per / })).not.toBeInTheDocument());
    expect(within(panel).getByRole("heading", { name: "Pizza fuori" })).toBeInTheDocument();
    expect(within(panel).getByRole("alert")).toBeInTheDocument();
  });

  it("a week read before the spin and answered after it doesn't take the result away", async () => {
    const { user, week, fetchMock } = open([undecided(three)], spinsTo(draw()));
    const reading = slowWeek(fetchMock);
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    reading.hold();
    await poll(); // being read, with the meal still to be decided
    reading.hold(false);
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    reading.release();
    await pass(TURN);
    expect(week.meals[0]!.title).toBe("Vellutata");
    expect(sheet).toBeInTheDocument();
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
  });
});

describe("a spin whose answer gets lost", () => {
  /** The server spins to `d`, but the first answer never arrives; later ones are `then`. */
  const losing = (d: MealWheelDraw, then: (week: { meals: Meal[] }) => Response, first: () => Response = () => { throw new TypeError("Failed to fetch"); }) => {
    let times = 0;
    return (week: { meals: Meal[] }): Record<string, Handler> => ({
      [DRAWS]: () => {
        if (times++ > 0) return then(week);
        week.meals = [decidedBy(d)];
        return first();
      },
    });
  };
  const again = (d: MealWheelDraw) => (week: { meals: Meal[] }) => json({ draw: d, meal: week.meals[0] }, 201);

  it.each([
    ["no network", undefined],
    ["a proxy that gave up", () => new Response("Bad gateway", { status: 502 })],
  ])("%s: the wheel turns, says nothing went wrong and stays mine to take back, without spinning again", async (_what, first) => {
    const { user, fetchMock } = open([undecided(three)], losing(draw(), again(draw()), first));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(announced(sheet)).toContain("La ruota gira…"));
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
    await pass(TURN);
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Annulla" })).toHaveFocus();
    const [sent, asked, ...more] = spinsSent(fetchMock);
    expect(asked).toEqual(sent);
    expect(more).toEqual([]);
  });

  it("with reduced motion, when the wheel has already stopped, «Annulla» is there too", async () => {
    screenOf({ still: true });
    const { user } = open([undecided(three)], losing(draw(), again(draw())));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await pass(500);
    expect(announced(sheet)).toContain("Ha deciso la ruota: Vellutata");
    expect(await within(sheet).findByRole("button", { name: "Annulla" })).toBeInTheDocument();
  });

  it("is not mine when the draw is someone else's: the server says so, and there is no «Annulla»", async () => {
    const theirs = draw({ drawnBy: { name: "Giulia", inHouse: true } });
    const { user, fetchMock } = open([undecided(three)], losing(theirs, (week) => refusal("VERSION_CONFLICT", "La ruota è appena stata girata: ecco il risultato.", { draw: theirs, meal: week.meals[0] })));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(spinsSent(fetchMock)).toHaveLength(2));
    await pass(TURN);
    expect(sheet).toHaveTextContent("Girata da Giulia");
    expect(within(sheet).queryByRole("button", { name: "Annulla" })).not.toBeInTheDocument();
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says it isn't saved while no wheel turns, and not any more once undone by someone after it did", async () => {
    const { user, week } = open([undecided(three)], () => ({ [DRAWS]: () => { throw new TypeError("Failed to fetch"); } }));
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Non salvato");
    week.meals = [decidedBy(draw())];
    await poll();
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
    week.meals = [undecided(three, { version: 2, wheel: { draws: 1, last: draw({ undone: true }) } })];
    await poll();
    expect(within(sheet).getByRole("button", { name: "Gira" })).toBeEnabled();
    expect(within(sheet).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("sent again by hand after someone took it back: says so, and the next one is a new spin", async () => {
    const undone = draw({ undone: true });
    const { user, fetchMock } = open(
      [undecided(three)],
      losing(draw(), (week) => {
        week.meals = [undecided(three, { version: 2, wheel: { draws: 1, last: undone } })];
        return json({ draw: undone, meal: week.meals[0] }, 201);
      }),
    );
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    slowWeek(fetchMock).hold(); // the page still has the options of before
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Non salvato");
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(within(sheet).getByRole("alert")).toHaveTextContent("La ruota è già stata girata e annullata"));
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    await waitFor(() => expect(spinsSent(fetchMock)).toHaveLength(3));
    const [first, second, third] = spinsSent(fetchMock);
    expect(second!.key).toBe(first!.key);
    expect(third!.key).not.toBe(first!.key);
    expect(third!.body).toEqual({ expectedRound: 1, expectedDraws: 1, scope: "tied" });
  });

  it("sent again by hand, taken back, and the meal decided otherwise since: says so instead of staying silent", async () => {
    const undone = draw({ undone: true });
    const { user, fetchMock } = open(
      [undecided(three)],
      losing(draw(), (week) => {
        // Someone took the spin back and chose something else: the meal is no longer waiting.
        week.meals = [decidedBy(undone, { title: "Carbonara", wheel: { draws: 1, last: undone }, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Giulia", inHouse: true }, tally: null, undoUntil: NOW, decidedVersion: 2 } })];
        return json({ draw: undone, meal: week.meals[0] }, 201);
      }),
    );
    await askWheel(user, await panelOf(user));
    const sheet = await wheelSheet();
    slowWeek(fetchMock).hold(); // the page still has the options of before
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Non salvato");
    await user.click(within(sheet).getByRole("button", { name: "Gira" }));
    expect(await screen.findByText(/già stata girata e annullata, e il pasto è stato deciso in un altro modo/)).toBeInTheDocument();
    // The wheel has nothing left to say: its sheet is gone.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^La ruota per / })).not.toBeInTheDocument());
    // The button that was pressed went with the sheet: the focus is on the heading of the choice, not lost on the page.
    await waitFor(() => expect(document.activeElement?.tagName).toMatch(/^H[1-6]$/));
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  });
});

describe("when there is no wheel", () => {
  it.each([
    ["one option", undecided([option(O1, "Gricia")])],
    ["two, but one can't be chosen any more", undecided([option(O1, "Gricia"), option(O2, "Vellutata", { selectable: false })])],
    ["an API of before", undecided(three, { wheel: undefined })],
  ])("%s", async (_what, meal) => {
    const { user } = open([meal]);
    const panel = await panelOf(user);
    expect(within(panel).getByRole("list", { name: /^Opzioni \(/ })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Gira la ruota" })).not.toBeInTheDocument();
    expect(panel).not.toHaveTextContent("Basta ruota");
  });

  it("after the last spin of the meal says to choose", async () => {
    const { user } = open([undecided(three, { wheel: { draws: CALENDAR_LIMITS.wheelDrawsPerMeal, last: draw({ seq: 20, undone: true }) } })]);
    const panel = await panelOf(user);
    expect(within(panel).queryByRole("button", { name: "Gira la ruota" })).not.toBeInTheDocument();
    expect(panel).toHaveTextContent("Basta ruota per questo pasto: sceglietene una.");
  });

  it("while the deadline is closing the vote, nobody spins", () => {
    const m = undecided(three);
    expect(wheelFor(m)).toBe("ready");
    expect(wheelFor({ ...m, vote: { ...m.vote!, closing: true } })).toBe("none");
  });
});

describe("«Opzioni scartate» and the comments", () => {
  const past = (id: string, title: string, over: Partial<HistoricalOption> = {}): HistoricalOption => ({
    id,
    kind: "free",
    title,
    recipe: null,
    wasMeal: false,
    proposedBy: { name: "Giulia", inHouse: true },
    mine: false,
    selectable: true,
    status: "discarded",
    closedAt: NOW,
    withdrawnBy: null,
    removed: false,
    voters: [],
    ...over,
  });
  const history = (h: OptionHistory) => () => ({ [`GET /meals/${MEAL}/options/history`]: () => json(h) });

  it("keep every spin of a round, the undone ones too", async () => {
    const second = draw({ id: D2, seq: 2, drawnBy: { name: "Giulia", inHouse: true } });
    const { user } = open(
      [decidedBy(second)],
      history({ rounds: [{ round: 1, closedAt: NOW, how: "wheel", decidedBy: { name: "Giulia", inHouse: true }, chosenOptionId: O2, options: [past(O1, "Gricia"), past(O2, "Vellutata", { status: "chosen" })], draws: [draw({ winnerIndex: 0, undone: true }), second] }], currentWithdrawn: [], currentDraws: [] }),
    );
    await user.click(await screen.findByRole("button", { name: /Vellutata/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await user.click(within(panel).getByText("Opzioni scartate (1)"));
    expect(await within(panel).findByText("I giri della ruota")).toBeInTheDocument();
    expect(within(panel).getByText("Girata da Bianca, tra Gricia e Vellutata: Gricia (annullato)")).toBeInTheDocument();
    expect(within(panel).getByText("Girata da Giulia, tra Gricia e Vellutata: Vellutata")).toBeInTheDocument();
  });

  it("are there with an undone spin even when nothing was discarded", async () => {
    const undone = draw({ undone: true });
    const { user } = open([undecided(three, { wheel: { draws: 1, last: undone } })], history({ rounds: [], currentWithdrawn: [], currentDraws: [undone] }));
    const panel = await panelOf(user);
    await user.click(within(panel).getByText("Opzioni scartate"));
    expect(await within(panel).findByText(/Vellutata \(annullato\)$/)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent("Ritirate durante questo voto");
  });

  it("say in the comments who turned it, or that the deadline did", () => {
    const base = { kind: "decided", author: { name: "Giulia", inHouse: true }, moved: null, previousTitle: null } as unknown as MealComment;
    const line = (how: "wheel" | "deadline_wheel", slices?: number, author: MealComment["author"] = base.author) =>
      systemLine({ ...base, author, vote: { kind: "decided", round: 1, optionId: O1, title: "Gricia", how, votes: null, tableMembers: null, ...(slices ? { slices } : {}) } });
    expect(line("wheel", 2)).toBe("Ha deciso la ruota (girata da Giulia): Gricia.");
    expect(line("wheel", 2, { name: null, inHouse: null } as unknown as MealComment["author"])).toBe("Ha deciso la ruota: Gricia.");
    expect(line("deadline_wheel", 3, null)).toBe("Pari tra 3 opzioni: ha deciso la ruota alla scadenza: Gricia.");
    expect(line("deadline_wheel", undefined, null)).toBe("Pari: ha deciso la ruota alla scadenza: Gricia.");
  });

  it("name who turned it as the house knows them", () => {
    expect(drawLine(draw({ drawnBy: { name: "Luca", inHouse: false } }))).toMatch(/^Girata da .*Luca.*, tra Gricia e Vellutata$/);
  });

  it("name every option of a spin in the history, and count them under the wheel only when more than two", () => {
    const of = (...titles: string[]) => draw({ drawnBy: null, entries: titles.map((title, i) => ({ optionId: [O1, O2, O3][i]!, kind: "free" as const, title })) });
    expect(drawLine(of("Gricia", "Vellutata", "Pizza"))).toBe("Girata tra Gricia, Vellutata e Pizza");
    expect(drawLine(of("Gricia", "Vellutata", "Pizza"), { brief: true })).toBe("Girata tra 3 opzioni");
    expect(drawLine(of("Gricia", "Vellutata"), { brief: true })).toBe("Girata tra Gricia e Vellutata");
  });
});
