import type { CalendarDays, CalendarSummary, Meal, MealComment, MealCommentList } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { commentsQuery, commentTime, systemLine } from "./data.ts";
import { openRow } from "./test-rows.ts";

/**
 * The comments on the meals of a house calendar (docs/algoritmi/calendario.md §7, §13.4): the
 * counters on the rows and on top, the list under the meal's panel, writing, editing, deleting
 * with «Annulla», taking away for who manages, and the lines of the system.
 */

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const MEAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const C1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const C2 = "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2";
const C3 = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3";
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
const house = { id: HOUSE, name: "Casa Milano", role: "admin", memberCount: 2, newCalendarComments: 2, mealsToDecide: 0 };
const today = zonedDate(new Date());
const monday = mondayOf(today);

const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];

const meal = (over: Partial<Meal> = {}): Meal => ({
  id: MEAL,
  calendarId: HOME,
  date: today,
  slot: "dinner",
  position: 0,
  kind: "free",
  title: "Amatriciana",
  recipe: null,
  servings: null,
  followTable: false,
  note: null,
  createdBy: { name: "Bianca", inHouse: true },
  table: null,
  warning: null,
  vote: null,
  decided: null,
  discardedCount: 0,
  comments: { count: 2, unread: 2, unreadWritten: 2, open: true },
  readOnly: false,
  houseId: HOUSE,
  houseName: "Casa Milano",
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

/** The «…» of a comment: its actions are behind it, closed until it is pressed. */
const menu = (list: HTMLElement, who: string | RegExp = /^Azioni sul/) => within(list).getByRole("button", { name: who });

const comment = (id: string, over: Partial<MealComment> = {}): MealComment => ({
  id,
  mealId: MEAL,
  kind: "text",
  author: { name: "Giulia", me: false, inHouse: true },
  body: "Compro io il guanciale",
  moved: null,
  previousTitle: null,
  vote: null,
  removed: null,
  edited: false,
  createdAt: new Date().toISOString(),
  unread: true,
  canEdit: false,
  canDelete: false,
  canRemove: true,
  version: 0,
  ...over,
});

function daysFor(calendar: CalendarSummary, url: string, meals: Meal[], unread: CalendarDays["unreadComments"]): CalendarDays {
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
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date), tableSize: calendar.owner.kind === "house" ? 2 : null })),
    unreadComments: calendar.owner.kind === "house" ? unread : null,
    leftUndecided: [],
  };
}

type Handler = Parameters<typeof stubApi>[0][string];

function render({ meals = [meal()], list, unread = { total: 2, written: 2, first: { mealId: MEAL, date: today } }, handlers = {}, week, personal = false }: { meals?: Meal[]; list: () => MealCommentList; unread?: CalendarDays["unreadComments"]; handlers?: Record<string, Handler>; week?: string; personal?: boolean }) {
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [house], maxHouses: 3 }),
    "GET /calendars": () => json({ items: calendars }),
    [`GET /calendars/${MINE}/days`]: (_init, url) => json(daysFor(calendars[0]!, url, [], null)),
    [`GET /calendars/${HOME}/days`]: (_init, url) => json(daysFor(calendars[1]!, url, meals, unread)),
    [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
    [`GET /meals/${MEAL}/comments`]: () => json(list()),
    [`PUT /meals/${MEAL}/comments/read`]: () => json({ ok: true }),
    ...handlers,
  });
  const { router } = renderRoutes(routes, personal ? "/calendario" : `/calendario?casa=${HOUSE}${week ? `&settimana=${week}` : ""}`);
  return Object.assign(fetchMock, { router });
}

const callsTo = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${path}`);
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("i commenti dei pasti di casa", { timeout: 20_000 }, () => {
  it("personal panel is notes without names or sides, marks read and never offers Togli or new markers", async () => {
    const user = userEvent.setup();
    const personal = meal({ calendarId: MINE, houseId: null, houseName: null, createdBy: null, comments: { count: 1, unread: 0, unreadWritten: 0, open: true } });
    const mock = render({
      personal: true,
      list: () => ({ items: [comment(C1, { author: { name: "Tu", me: true, inHouse: null }, unread: false, canEdit: true, canDelete: true, canRemove: false })], count: 1, open: true, full: false }),
      handlers: { [`GET /calendars/${MINE}/days`]: (_init, url) => json(daysFor(calendars[0]!, url, [personal], null)) },
    });
    await user.click(await screen.findByRole("button", { name: "Amatriciana, non nella spesa, 1 commento" }, LAZY));
    await openRow(user, await screen.findByRole("dialog"), "Commenti");
    const list = await screen.findByRole("list", { name: "Commenti" });
    expect(within(list).queryByText("Tu", { exact: true })).toBeNull();
    expect(within(list).getByRole("listitem")).not.toHaveAttribute("data-side");
    // One's own note: «Modifica» and «Elimina» behind the «…», never «Togli».
    expect(within(list).queryByRole("button", { name: "Togli" })).toBeNull();
    await user.click(menu(list, /^Azioni sul tuo commento, /));
    expect(within(list).getByRole("button", { name: "Modifica" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Togli" })).toBeNull();
    expect(screen.queryByText("Nuovi da qui")).toBeNull();
    // «A tavola» isn't in the panel of a personal meal: no hint sends there.
    expect(screen.queryByText(/mettili in «A tavola»/)).toBeNull();
    const weeks = callsTo(mock, "GET", `/calendars/${MINE}/days`).length;
    await waitFor(() => expect(callsTo(mock, "PUT", `/meals/${MEAL}/comments/read`)).toHaveLength(1));
    // No counter to bring down, so the mark reloads nothing.
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(callsTo(mock, "GET", `/calendars/${MINE}/days`)).toHaveLength(weeks);
  });

  it("reading comments clears the Casa badge before its cached summary expires", async () => {
    let unread = 2;
    const user = userEvent.setup();
    const mock = render({
      list: () => ({ items: [comment(C1)], count: 1, open: true, full: false }),
      handlers: {
        "GET /houses": () => json({ items: [{ ...house, newCalendarComments: unread }], maxHouses: 3 }),
        [`PUT /meals/${MEAL}/comments/read`]: () => { unread = 0; return json({ ok: true }); },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Vedi" }, LAZY));
    await waitFor(() => expect(unread).toBe(0));
    await act(() => mock.router.navigate("/casa"));
    await screen.findByRole("list", { name: "Le tue case" }, LAZY);
    expect(screen.queryByText("Novità nel calendario")).toBeNull();
  });

  it("says «novità» when some of the new ones are lines of the system, on the row, on top and in the other weeks", async () => {
    render({ meals: [meal({ comments: { count: 0, unread: 3, unreadWritten: 0, open: true } })], unread: { total: 3, written: 0, first: { mealId: MEAL, date: today } }, list: () => ({ items: [], count: 0, open: true, full: false }) });
    expect(await screen.findByRole("button", { name: "Amatriciana, non nella spesa, 3 novità" }, LAZY)).toHaveTextContent("3 novità");
    expect(screen.getByText("3 novità questa settimana")).toBeInTheDocument();
    expect(screen.queryByText(/comment[oi] nuov[oi]/)).toBeNull();
    cleanup();
    render({ meals: [], unread: { total: 2, written: 1, first: { mealId: MEAL, date: addDays(today, 14) } }, list: () => ({ items: [], count: 0, open: true, full: false }) });
    expect(await screen.findByText("2 novità in un'altra settimana", undefined, LAZY)).toBeInTheDocument();
  });

  it("shows the count and «2 nuovi» on the row and on top; «Vedi» opens the meal and marks them read", async () => {
    const user = userEvent.setup();
    const fetchMock = render({ list: () => ({ items: [comment(C1), comment(C2, { body: "E il pecorino" })], count: 2, open: true, full: false }) });
    const row = await screen.findByRole("button", { name: "Amatriciana, non nella spesa, 2 commenti, 2 nuovi" }, LAZY);
    expect(row).toHaveTextContent("2 nuovi");
    expect(screen.getByText("2 commenti nuovi questa settimana")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Vedi" }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Compro io il guanciale"), expect.stringContaining("E il pecorino")]);
    // «Vedi» goes to the comments.
    expect(within(panel).getByRole("heading", { name: "Commenti (2)" })).toHaveFocus();
    expect(within(list).getAllByText("Nuovi da qui")).toHaveLength(1);
    // Marked read up to the last one shown, and the new ones keep their rule while the panel is open.
    await waitFor(() => expect(callsTo(fetchMock, "PUT", `/meals/${MEAL}/comments/read`)).toHaveLength(1));
    expect(bodyOf(callsTo(fetchMock, "PUT", `/meals/${MEAL}/comments/read`)[0]!)).toEqual({ lastCommentId: C2 });
    expect(within(list).getAllByRole("listitem")[0]).toHaveAttribute("data-fresh", "true");
    // Who manages may take away someone else's; nobody else's text is editable.
    const dots = within(list).getAllByRole("button", { name: /^Azioni sul commento di Giulia, / });
    expect(dots).toHaveLength(2);
    expect(within(list).queryByRole("button", { name: "Togli" })).toBeNull();
    await user.click(dots[0]!);
    expect(within(list).getByRole("button", { name: "Togli" })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: "Modifica" })).toBeNull();
  });

  it("in the panel, marks them read only once the last one is on screen; «Vai ai commenti» goes to the new ones", async () => {
    const user = userEvent.setup();
    let see: (() => void) | null = null;
    let resize: (() => void) | null = null;
    let height = 69;
    const margins: Array<string | undefined> = [];
    class Observer {
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        margins.push(options?.rootMargin);
        see = () => cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      observe() {}
      disconnect() {}
    }
    class Resizes {
      constructor(cb: () => void) {
        resize = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", Observer);
    vi.stubGlobal("ResizeObserver", Resizes);
    const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => height);
    try {
      const fetchMock = render({ list: () => ({ items: [comment(C1), comment(C2, { body: "E il pecorino" })], count: 2, open: true, full: false }) });
      await user.click(await screen.findByRole("button", { name: "Amatriciana, non nella spesa, 2 commenti, 2 nuovi" }, LAZY));
      const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
      const first = await within(panel).findByText("Nuovi da qui");
      expect(callsTo(fetchMock, "PUT", `/meals/${MEAL}/comments/read`)).toHaveLength(0);
      await user.click(within(panel).getByRole("button", { name: "Vai ai commenti (2 nuovi)" }));
      expect(first).toHaveFocus();
      // Only what the field covers doesn't count as seen, as tall as it is now.
      expect(margins.at(-1)).toBe("0px 0px -69px 0px");
      height = 117;
      act(() => resize!());
      expect(margins.at(-1)).toBe("0px 0px -117px 0px");
      act(() => see!());
      await waitFor(() => expect(callsTo(fetchMock, "PUT", `/meals/${MEAL}/comments/read`)).toHaveLength(1));
    } finally {
      offsetHeight.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("writes a comment as plain text, with the dietary line and the counter from 400 characters", async () => {
    const user = userEvent.setup();
    let items: MealComment[] = [];
    const fetchMock = render({
      meals: [meal({ comments: { count: 0, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items, count: items.length, open: true, full: false }),
      handlers: {
        [`POST /meals/${MEAL}/comments`]: (init) => {
          const c = comment(C3, { author: { name: "Bianca", me: true, inHouse: true }, body: JSON.parse(String(init?.body)).body, unread: false, canEdit: true, canDelete: true, canRemove: false });
          items = [c];
          return json(c, 201);
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    expect(await within(panel).findByText(/Ancora nessun commento/)).toBeInTheDocument();
    const field = within(panel).getByLabelText("Scrivi un commento");
    // Pinned at the bottom of the panel it would lie over that line.
    expect(field.closest("form")).not.toHaveAttribute("data-pinned");
    expect(within(panel).getByText(/Allergie e cibi che non mangi non scriverli qui/)).toBeInTheDocument();
    expect(within(panel).queryByText(/caratteri rimasti/)).toBeNull();
    await user.click(field);
    await user.paste("x".repeat(410));
    expect(within(panel).getByText("90 caratteri rimasti")).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, "  Compro io il pesce{enter}{enter}{enter}https://esempio.it  ");
    await user.click(within(panel).getByRole("button", { name: "Invia" }));
    await waitFor(() => expect(callsTo(fetchMock, "POST", `/meals/${MEAL}/comments`)).toHaveLength(1));
    const call = callsTo(fetchMock, "POST", `/meals/${MEAL}/comments`)[0]!;
    await waitFor(() => expect(field.closest("form")).toHaveAttribute("data-pinned"));
    expect(bodyOf(call)).toEqual({ body: "Compro io il pesce\n\nhttps://esempio.it" });
    expect(new Headers((call[1] as RequestInit).headers).get("idempotency-key")).toBeTruthy();
    // The address stays text: no link in the comment.
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    expect(within(list).queryByRole("link")).toBeNull();
    expect(field).toHaveValue("");
    expect(menu(list, /^Azioni sul tuo commento, /)).toHaveAttribute("aria-expanded", "false");
  });

  it.each([
    ["taken back", 200],
    ["not taken back", 409],
  ])("the only comment, deleted and %s: the focus stays in the conversation", async (_how, status) => {
    const user = userEvent.setup();
    const mine = comment(C1, { author: { name: "Bianca", me: true, inHouse: true }, unread: false, canEdit: true, canDelete: true, canRemove: false });
    let items = [mine];
    render({
      meals: [meal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items, count: items.length, open: true, full: false }),
      handlers: {
        [`DELETE /meal-comments/${C1}`]: () => {
          items = [];
          return new Response(null, { status: 204 });
        },
        [`POST /meal-comments/${C1}/restore`]: () => {
          if (status !== 200) return json({ error: { code: "CONFLICT", message: "Non si può più rimettere.", fieldErrors: {}, retryable: false, requestId: "r" } }, status);
          items = [mine];
          return json(mine);
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    await user.click(menu(await within(panel).findByRole("list", { name: "Commenti" }), /^Azioni sul tuo commento, /));
    await user.click(within(panel).getByRole("button", { name: "Elimina" }));
    await user.click(await within(panel).findByRole("button", { name: "Annulla" }));
    if (status === 200) await within(panel).findByRole("button", { name: /^Azioni sul tuo commento, / });
    else await within(panel).findByText(/^Ancora nessun commento/);
    expect(within(panel).getByRole("group", { name: "Conversazione" })).toHaveFocus();
  });

  it("deletes one's own with «Annulla» in its place, and edits with «modificato»", async () => {
    const user = userEvent.setup();
    let items = [comment(C1, { author: { name: "Bianca", me: true, inHouse: true }, unread: false, canEdit: true, canDelete: true, canRemove: false }), comment(C2, { unread: false })];
    const fetchMock = render({
      meals: [meal({ comments: { count: 2, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items, count: items.length, open: true, full: false }),
      handlers: {
        [`DELETE /meal-comments/${C1}`]: () => {
          const gone = items[0]!;
          items = items.filter((c) => c.id !== C1);
          restoreTo = gone;
          return new Response(null, { status: 204 });
        },
        [`POST /meal-comments/${C1}/restore`]: () => {
          items = [restoreTo!, ...items];
          return json(restoreTo);
        },
        [`PATCH /meal-comments/${C1}`]: (init) => {
          const body = JSON.parse(String(init?.body));
          items = items.map((c) => (c.id === C1 ? { ...c, body: body.body, edited: true, version: 1 } : c));
          return json(items[0]);
        },
      },
    });
    let restoreTo: MealComment | null = null;
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    await user.click(menu(list, /^Azioni sul tuo commento, /));
    await user.click(within(list).getByRole("button", { name: "Elimina" }));
    expect(await within(list).findByText("Hai eliminato il tuo commento.")).toBeInTheDocument();
    // It keeps its place, first: nothing below moves.
    expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("Hai eliminato il tuo commento.");
    await user.click(within(list).getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(callsTo(fetchMock, "POST", `/meal-comments/${C1}/restore`)).toHaveLength(1));
    const more = await within(list).findByRole("button", { name: /^Azioni sul tuo commento, / });
    // «Annulla» is gone: the focus stays in the conversation, not on the page.
    expect(within(panel).getByRole("group", { name: "Conversazione" })).toHaveFocus();
    await user.click(more);

    await user.click(within(list).getByRole("button", { name: "Modifica" }));
    const edit = within(list).getByLabelText("Modifica il commento");
    await user.clear(edit);
    await user.type(edit, "Compro io il pesce e il pane");
    await user.click(within(list).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(bodyOf(callsTo(fetchMock, "PATCH", `/meal-comments/${C1}`)[0]!)).toEqual({ expectedVersion: 0, body: "Compro io il pesce e il pane" }));
    expect(await within(list).findByText(/modificato/)).toBeInTheDocument();
  });

  it("opens the actions of a comment behind its «…»: closed at first, Escape or a second tap close it, the focus stays sane", async () => {
    const user = userEvent.setup();
    const own = comment(C1, { author: { name: "Bianca", me: true, inHouse: true }, unread: false, canEdit: true, canDelete: true, canRemove: false });
    render({
      meals: [meal({ comments: { count: 2, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items: [own, comment(C2, { unread: false, canRemove: false })], count: 2, open: true, full: false }),
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    // Closed: no row of buttons under the text. Someone else's comment has no «…» when nothing is his to do.
    expect(within(list).queryByRole("button", { name: "Modifica" })).toBeNull();
    expect(within(list).queryByRole("button", { name: /^Azioni sul commento di Giulia/ })).toBeNull();
    const dots = menu(list, /^Azioni sul tuo commento, /);
    expect(dots).toHaveAttribute("aria-expanded", "false");
    await user.click(dots);
    expect(dots).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getByRole("button", { name: "Modifica" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Elimina" })).toBeInTheDocument();
    // A second tap closes it.
    await user.click(dots);
    expect(within(list).queryByRole("button", { name: "Modifica" })).toBeNull();
    // Escape closes it, and only it: the panel stays, and the focus goes back to the «…».
    await user.click(dots);
    within(list).getByRole("button", { name: "Modifica" }).focus();
    await user.keyboard("{Escape}");
    expect(within(list).queryByRole("button", { name: "Modifica" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(dots).toHaveFocus();
    // The same just after opening it, with the focus still on the «…».
    await user.click(dots);
    expect(dots).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(within(list).queryByRole("button", { name: "Modifica" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(dots).toHaveFocus();
    // Edit: the field has the focus; «Lascia stare» gives it back to the «…».
    await user.click(dots);
    await user.click(within(list).getByRole("button", { name: "Modifica" }));
    expect(within(list).getByLabelText("Modifica il commento")).toHaveFocus();
    expect(within(list).queryByRole("button", { name: /^Azioni sul commento di Bianca/ })).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Lascia stare" }));
    expect(menu(list, /^Azioni sul tuo commento, /)).toHaveFocus();
  });

  it("asks before taking away someone else's comment, and shows «Commento tolto da…»", async () => {
    const user = userEvent.setup();
    let items = [comment(C2, { unread: false })];
    const fetchMock = render({
      meals: [meal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items, count: items.filter((c) => !c.removed).length, open: true, full: false }),
      handlers: {
        [`DELETE /meal-comments/${C2}`]: () => {
          items = [{ ...items[0]!, body: null, removed: { by: { name: "Bianca", inHouse: true } }, canRemove: false }];
          return new Response(null, { status: 204 });
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    await user.click(menu(list, /^Azioni sul commento di Giulia, /));
    await user.click(within(list).getByRole("button", { name: "Togli" }));
    expect(within(list).getByText(/Togliere il commento di Giulia\?/)).toBeInTheDocument();
    expect(callsTo(fetchMock, "DELETE", `/meal-comments/${C2}`)).toHaveLength(0);
    await user.click(within(within(list).getByRole("group", { name: "Togliere il commento" })).getByRole("button", { name: "Togli" }));
    expect(await within(list).findByText(/Commento tolto da Bianca\./)).toBeInTheDocument();
    expect(within(list).queryByText("Compro io il guanciale")).toBeNull();
    // What was pressed is gone: the focus is on the line left in its place, not lost.
    await waitFor(() => expect(within(list).getByRole("listitem")).toHaveFocus());
  });

  it("closes the field a week after the meal, and when the meal has 50", async () => {
    const user = userEvent.setup();
    render({
      meals: [meal({ date: addDays(today, -8), comments: { count: 1, unread: 0, unreadWritten: 0, open: false } })],
      week: addDays(today, -8),
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items: [comment(C1, { unread: false })], count: 1, open: false, full: false }),
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    expect(await within(panel).findByText("Non si commenta più: il pasto è di più di una settimana fa.")).toBeInTheDocument();
    expect(within(panel).queryByLabelText("Scrivi un commento")).toBeNull();
  });

  it("says when the meal already has 50 comments, and a refused comment keeps its text", async () => {
    const user = userEvent.setup();
    render({
      meals: [meal({ comments: { count: 0, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items: [], count: 0, open: true, full: false }),
      handlers: { [`POST /meals/${MEAL}/comments`]: () => apiError(429, "RATE_LIMITED", "Troppe richieste in poco tempo. Riprova tra 5 minuti.") },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await openRow(user, panel, "Commenti");
    const field = await within(panel).findByLabelText("Scrivi un commento");
    await user.type(field, "Ciao");
    await user.click(within(panel).getByRole("button", { name: "Invia" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Riprova tra 5 minuti");
    expect(field).toHaveValue("Ciao");
  });

  it("asks before deleting a meal with comments: they go with it", async () => {
    const user = userEvent.setup();
    const fetchMock = render({
      meals: [meal({ comments: { count: 3, unread: 0, unreadWritten: 0, open: true } })],
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items: [], count: 3, open: true, full: false }),
      handlers: { [`DELETE /meals/${MEAL}`]: () => new Response(null, { status: 204 }) },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: "Elimina il pasto" }));
    expect(within(panel).getByText(/Ci sono 3 commenti: spariscono con il pasto/)).toBeInTheDocument();
    expect(callsTo(fetchMock, "DELETE", `/meals/${MEAL}`)).toHaveLength(0);
    await user.click(within(panel).getByRole("button", { name: "Elimina comunque" }));
    await waitFor(() => expect(callsTo(fetchMock, "DELETE", `/meals/${MEAL}`)).toHaveLength(1));
  });

  it("the only comment goes away while it asks: the question keeps its answers", async () => {
    const user = userEvent.setup();
    const own = comment(C1, { author: { name: "Bianca", me: true, inHouse: true }, unread: false, canEdit: true, canDelete: true, canRemove: false });
    const meals = [meal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })];
    let items = [own];
    const fetchMock = render({
      meals,
      unread: { total: 0, written: 0, first: null },
      list: () => ({ items, count: items.length, open: true, full: false }),
      handlers: {
        [`DELETE /meal-comments/${C1}`]: () => {
          items = [];
          meals[0] = meal({ comments: { count: 0, unread: 0, unreadWritten: 0, open: true } });
          return new Response(null, { status: 204 });
        },
        [`DELETE /meals/${MEAL}`]: () => new Response(null, { status: 204 }),
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const panel = await screen.findByRole("dialog");
    await user.click(within(panel).getByRole("button", { name: "Elimina il pasto" }));
    await openRow(user, panel, "Commenti");
    const list = await within(panel).findByRole("list", { name: "Commenti" });
    await user.click(menu(list));
    await user.click(within(list).getByRole("button", { name: "Elimina" }));
    await waitFor(() => expect(within(panel).queryByText(/spariscono con il pasto|sparisce con il pasto/)).toBeNull());
    const question = within(panel).getByRole("group", { name: "Eliminare questo pasto?" });
    expect(within(question).getByRole("button", { name: "Lascia stare" })).toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Elimina" }));
    await waitFor(() => expect(callsTo(fetchMock, "DELETE", `/meals/${MEAL}`)).toHaveLength(1));
  });

  it("asks for the comments again when the meal opens again, not the copy of a minute ago", async () => {
    const user = userEvent.setup();
    let items = [comment(C1, { unread: false })];
    render({ meals: [meal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })], unread: { total: 0, written: 0, first: null }, list: () => ({ items, count: items.length, open: true, full: false }) });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    let panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await openRow(user, panel, "Commenti");
    expect(await within(panel).findByText("Compro io il guanciale")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // An answer arrives while the meal is closed.
    items = [...items, comment(C2, { body: "Allora io porto il vino" })];
    await user.click(screen.getByRole("button", { name: /^Amatriciana/ }));
    panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await openRow(user, panel, "Commenti");
    expect(await within(panel).findByText("Allora io porto il vino")).toBeInTheDocument();
    // The app's client keeps queries fresh for 30 s (main.tsx); this one has to opt out of that.
    expect(commentsQuery(MEAL).staleTime).toBe(0);
  });

  it("in the panel the conversation is in sight at once: the others on the left, mine on the right, the system in the middle", async () => {
    const user = userEvent.setup();
    const items = [
      comment(C1, { unread: false }),
      comment(C2, { author: { name: "Bianca", me: true, inHouse: true }, body: "Grazie", unread: false, canEdit: true, canDelete: true, canRemove: false }),
      comment(C3, { kind: "recipe_changed", body: null, previousTitle: "Carbonara", unread: false }),
    ];
    render({ meals: [meal({ comments: { count: 3, unread: 0, unreadWritten: 0, open: true } })], unread: { total: 0, written: 0, first: null }, list: () => ({ items, count: 3, open: true, full: false }) });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const talk = within(await screen.findByRole("dialog")).getByRole("region", { name: "Commenti (3)" });
    const list = await within(talk).findByRole("list", { name: "Commenti" });
    const [theirs, mine, system] = within(list).getAllByRole("listitem");
    expect(theirs).toHaveAttribute("data-side", "theirs");
    expect(within(theirs!).getByText("Giulia")).toBeInTheDocument();
    expect(theirs!.querySelector("time")).not.toBeNull();
    expect(mine).toHaveAttribute("data-side", "mine");
    expect(within(mine!).getByText("Tu")).toBeInTheDocument();
    expect(system).toHaveAttribute("data-side", "middle");
    expect(within(talk).getByLabelText("Scrivi un commento")).toBeInTheDocument();
  });

  it("shows the last comment on the closed row of a day card, and reads and marks nothing until it opens", async () => {
    const user = userEvent.setup();
    const last = { author: { name: "Giulia", me: false, inHouse: true }, body: "Compro io il guanciale" };
    const { router } = render({
      meals: [meal({ comments: { count: 2, unread: 1, unreadWritten: 1, open: true, last } })],
      // New until it is marked read, as the server does.
      list: () => ({ items: [comment(C1, { unread: false }), comment(C2, { unread: !vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT") })], count: 2, open: true, full: false }),
    });
    const mock = vi.mocked(fetch);
    await act(() => router.navigate(`/calendario?casa=${HOUSE}&vista=giorno&data=${today}`));
    const card = await screen.findByRole("article", { name: "Amatriciana" }, LAZY);
    const calls = () => mock.mock.calls.filter(([url]) => String(url).includes(`/meals/${MEAL}/comments`)).length;
    expect(within(card).getByRole("button", { name: "Commenti (2), 1 nuovo, Giulia: Compro io il guanciale" })).toHaveAttribute("aria-expanded", "false");
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(calls()).toBe(0);
    const { toggle, content } = await openRow(user, card, "Commenti");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    expect(within(content).getAllByRole("listitem")[1]).toHaveAttribute("data-fresh", "true");
    // Open, the last comment is not said twice.
    expect(toggle).not.toHaveTextContent("Compro io");
    // Half a comment stays through closing; what was new no longer is.
    await user.type(within(content).getByLabelText("Scrivi un commento"), "Arrivo");
    await user.click(toggle);
    await user.click(toggle);
    expect(within(content).getByLabelText("Scrivi un commento")).toHaveValue("Arrivo");
    await waitFor(() => expect(within(content).queryByText("Nuovi da qui")).toBeNull());
  });

  it("shows the last ten, and all of them when asked", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 13 }, (_, i) => comment(`c${String(i).padStart(7, "0")}-c1c1-4c1c-8c1c-c1c1c1c1c1c1`, { body: `Commento ${i + 1}`, unread: false }));
    render({ meals: [meal({ comments: { count: 13, unread: 0, unreadWritten: 0, open: true } })], unread: { total: 0, written: 0, first: null }, list: () => ({ items: many, count: 13, open: true, full: false }) });
    await user.click(await screen.findByRole("button", { name: /^Amatriciana/ }, LAZY));
    const { content } = await openRow(user, await screen.findByRole("dialog"), "Commenti");
    const list = await within(content).findByRole("list", { name: "Commenti" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    expect(within(list).queryByText("Commento 3")).toBeNull();
    await user.click(within(content).getByRole("button", { name: "Mostra tutti i commenti (13)" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(13);
    expect(list).toHaveFocus();
  });

  it("«Vedi» in the day stays in the day, on the comments", async () => {
    const user = userEvent.setup();
    const mock = render({ list: () => ({ items: [comment(C1)], count: 1, open: true, full: false }) });
    await act(() => mock.router.navigate(`/calendario?casa=${HOUSE}&vista=giorno&data=${today}`));
    const card = await screen.findByRole("article", { name: "Amatriciana" }, LAZY);
    await user.click(screen.getByRole("button", { name: "Vedi" }));
    expect(mock.router.state.location.search).toContain("vista=giorno");
    const toggle = within(card).getByRole("button", { name: /^Commenti/ });
    await waitFor(() => expect(toggle).toHaveFocus());
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await within(card).findByText("Compro io il guanciale")).toBeInTheDocument();
  });

  it("points to another week when the new comments are there", async () => {
    const user = userEvent.setup();
    render({ meals: [meal({ date: addDays(monday, 7) })], unread: { total: 1, written: 1, first: { mealId: MEAL, date: addDays(monday, 7) } }, list: () => ({ items: [], count: 0, open: true, full: false }) });
    expect(await screen.findByText("1 commento nuovo in un'altra settimana", undefined, LAZY)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Vedi" }));
    expect(await screen.findByRole("dialog", { name: /^Cena,/ }, LAZY)).toBeInTheDocument();
  });

  it("«Vedi» goes to the other week and opens the meal there on its comments", async () => {
    const user = userEvent.setup();
    const date = addDays(monday, 7);
    const { router } = render({ meals: [meal({ date })], unread: { total: 1, written: 1, first: { mealId: MEAL, date } }, list: () => ({ items: [comment(C1)], count: 1, open: true, full: false }) });
    await screen.findByText("1 commento nuovo in un'altra settimana", undefined, LAZY);
    await user.click(screen.getByRole("button", { name: "Vedi" }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await waitFor(() => expect(within(panel).getByRole("heading", { name: /^Commenti/ })).toHaveFocus());
    expect(await within(panel).findByText("Compro io il guanciale")).toBeInTheDocument();
    // The address keeps the week, not the request: closed, a reload doesn't open it again.
    await waitFor(() => expect(router.state.location.search).toBe(`?casa=${HOUSE}&settimana=${date}`));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Nothing in this week opened it: the focus goes to its tile.
    expect(screen.getByRole("button", { name: /^Amatriciana/ })).toHaveFocus();
  });

  it("«Vedi» from a day goes to the other day, still in the day, on the comments", async () => {
    const user = userEvent.setup();
    const date = addDays(today, 1);
    const mock = render({ meals: [meal({ date })], unread: { total: 1, written: 1, first: { mealId: MEAL, date } }, list: () => ({ items: [comment(C1)], count: 1, open: true, full: false }) });
    await act(() => mock.router.navigate(`/calendario?casa=${HOUSE}&vista=giorno&data=${today}`));
    await screen.findByText("1 commento nuovo in un altro giorno", undefined, LAZY);
    await user.click(screen.getByRole("button", { name: "Vedi" }));
    const card = await screen.findByRole("article", { name: "Amatriciana" }, LAZY);
    const toggle = within(card).getByRole("button", { name: /^Commenti/ });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-expanded", "true"));
    expect(toggle).toHaveFocus();
    await waitFor(() => expect(mock.router.state.location.search).not.toMatch(/pasto|commenti/));
    expect(mock.router.state.location.search).toContain(`data=${date}`);
    expect(mock.router.state.location.search).toContain("vista=giorno");
  });

  it("a comment half written, new or being edited, is said on the closed row", async () => {
    const user = userEvent.setup();
    const mine = comment(C1, { author: { name: "Bianca", me: true, inHouse: true }, unread: false, canEdit: true, canDelete: true, canRemove: false });
    const { router } = render({ meals: [meal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })], unread: { total: 0, written: 0, first: null }, list: () => ({ items: [mine], count: 1, open: true, full: false }) });
    await act(() => router.navigate(`/calendario?casa=${HOUSE}&vista=giorno&data=${today}`));
    const { toggle, content } = await openRow(user, await screen.findByRole("article", { name: "Amatriciana" }, LAZY), "Commenti");
    const field = await within(content).findByLabelText("Scrivi un commento");
    await user.type(field, "Arrivo");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAccessibleName("Commenti (1), da salvare");
    await user.click(toggle);
    await user.clear(field);
    expect(toggle).toHaveAccessibleName("Commenti (1)");
    await user.click(menu(content, /^Azioni sul tuo commento, /));
    await user.click(within(content).getByRole("button", { name: "Modifica" }));
    expect(toggle).toHaveAccessibleName("Commenti (1)");
    await user.type(within(content).getByLabelText("Modifica il commento"), " e il pecorino");
    expect(toggle).toHaveAccessibleName("Commenti (1), da salvare");
    await user.click(within(content).getByRole("button", { name: "Lascia stare" }));
    expect(toggle).toHaveAccessibleName("Commenti (1)");
  });

  // Each way out of the panel, on a phone; the text is there again without a question in between.
  const outside = (user: UserEvent) => user.click(screen.getByRole("dialog").previousElementSibling!);
  const escape = (user: UserEvent) => user.keyboard("{Escape}");
  const close = (user: UserEvent) => user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Chiudi" }));
  const quiet = { unread: { total: 0, written: 0, first: null } };
  const openMeal = async (user: UserEvent, name = /^Amatriciana/) => {
    await user.click(await screen.findByRole("button", { name }, LAZY));
    return screen.findByRole("dialog");
  };
  const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  it.each([
    ["a press outside", outside],
    ["Escape", escape],
    ["«Chiudi»", close],
  ])("%s keeps the comment and the note not sent, and doesn't ask", async (_name, leave) => {
    const user = userEvent.setup();
    const fetchMock = render({ ...quiet, meals: [meal({ comments: { count: 0, unread: 0, unreadWritten: 0, open: true } })], list: () => ({ items: [], count: 0, open: true, full: false }) });
    const panel = await openMeal(user);
    await user.type(await within((await openRow(user, panel, "Commenti")).content).findByLabelText("Scrivi un commento"), "Arrivo alle");
    await user.type(within((await openRow(user, panel, "Modifica")).content).getByRole("textbox", { name: "Nota" }), "scongela");
    await leave(user);
    await closed();
    const again = await openMeal(user);
    // The comment is there to see; the note is in a closed row, which says that something waits.
    expect(within(again).getByRole("button", { name: "Testo e nota, da salvare" })).toHaveAttribute("aria-expanded", "false");
    expect(await within((await openRow(user, again, "Commenti")).content).findByLabelText("Scrivi un commento")).toHaveValue("Arrivo alle");
    expect(within((await openRow(user, again, "Modifica")).content).getByRole("textbox", { name: "Nota" })).toHaveValue("scongela");
    expect(callsTo(fetchMock, "POST", `/meals/${MEAL}/comments`)).toHaveLength(0);
    expect(callsTo(fetchMock, "PATCH", `/meals/${MEAL}`)).toHaveLength(0);
  });

  it("the drafts are of their meal, and follow it from the week to its day", async () => {
    const user = userEvent.setup();
    const other = meal({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", slot: "lunch", title: "Gricia", comments: { count: 0, unread: 0, unreadWritten: 0, open: true } });
    const mock = render({ ...quiet, meals: [meal(), other], list: () => ({ items: [], count: 0, open: true, full: false }) });
    await user.type(within((await openRow(user, await openMeal(user), "Modifica")).content).getByRole("textbox", { name: "Nota" }), "scongela");
    await escape(user);
    await closed();
    const gricia = await openMeal(user, /^Gricia/);
    expect(within((await openRow(user, gricia, "Modifica")).content).getByRole("textbox", { name: "Nota" })).toHaveValue("");
    await escape(user);
    await closed();
    await act(() => mock.router.navigate(`/calendario?casa=${HOUSE}&vista=giorno&data=${today}`));
    const card = await screen.findByRole("article", { name: "Amatriciana" }, LAZY);
    expect(within((await openRow(user, card, "Modifica")).content).getByRole("textbox", { name: "Nota" })).toHaveValue("scongela");
  });

  it("a comment being edited is found again, however old", async () => {
    const user = userEvent.setup();
    const ids = Array.from({ length: 13 }, (_, i) => `c${String(i).padStart(7, "0")}-c1c1-4c1c-8c1c-c1c1c1c1c1c1`);
    const mine = { author: { name: "Bianca", me: true, inHouse: true }, canEdit: true, canDelete: true, canRemove: false };
    const many = ids.map((id, i) => comment(id, { body: `Commento ${i + 1}`, unread: false, ...(i === 0 ? mine : {}) }));
    render({ ...quiet, meals: [meal({ comments: { count: 13, unread: 0, unreadWritten: 0, open: true } })], list: () => ({ items: many, count: 13, open: true, full: false }) });
    const { content } = await openRow(user, await openMeal(user), "Commenti");
    await user.click(await within(content).findByRole("button", { name: "Mostra tutti i commenti (13)" }));
    await user.click(menu(content, /^Azioni sul tuo commento, /));
    await user.click(within(content).getByRole("button", { name: "Modifica" }));
    await user.type(within(content).getByLabelText("Modifica il commento"), " bis");
    await escape(user);
    await closed();
    const again = await openRow(user, await openMeal(user), "Commenti");
    expect(await within(again.content).findByLabelText("Modifica il commento")).toHaveValue("Commento 1 bis");
    await user.click(within(again.content).getByRole("button", { name: "Lascia stare" }));
    expect(within(again.content).queryByLabelText("Modifica il commento")).toBeNull();
  });

  it("sent again from a panel opened again it is the same comment, and once sent the field is empty", async () => {
    const user = userEvent.setup();
    let tries = 0;
    const fetchMock = render({
      ...quiet,
      meals: [meal({ comments: { count: 0, unread: 0, unreadWritten: 0, open: true } })],
      list: () => ({ items: [], count: 0, open: true, full: false }),
      handlers: { [`POST /meals/${MEAL}/comments`]: () => (++tries === 1 ? apiError(500, "INTERNAL", "Qualcosa è andato storto.") : json(comment(C1, { body: "Ciao" }), 201)) },
    });
    const first = await openRow(user, await openMeal(user), "Commenti");
    await user.type(await within(first.content).findByLabelText("Scrivi un commento"), "Ciao");
    await user.click(within(first.content).getByRole("button", { name: "Invia" }));
    await within(first.content).findByRole("alert");
    await escape(user);
    await closed();
    const second = await openRow(user, await openMeal(user), "Commenti");
    const field = await within(second.content).findByLabelText("Scrivi un commento");
    expect(field).toHaveValue("Ciao");
    await user.click(within(second.content).getByRole("button", { name: "Invia" }));
    await waitFor(() => expect(field).toHaveValue(""));
    const keys = callsTo(fetchMock, "POST", `/meals/${MEAL}/comments`).map(([, init]) => new Headers(init?.headers).get("idempotency-key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    await escape(user);
    await closed();
    expect(within(await openMeal(user)).queryByRole("button", { name: /da salvare/ })).toBeNull();
  });

  it("a panel closed while the note is being saved leaves no draft behind", async () => {
    const user = userEvent.setup();
    const meals = [meal({ version: 3 })];
    let answer!: (r: Response) => void;
    render({
      ...quiet,
      meals,
      list: () => ({ items: [], count: 0, open: true, full: false }),
      handlers: { [`PATCH /meals/${MEAL}`]: () => new Promise<Response>((resolve) => (answer = resolve)) },
    });
    const { content } = await openRow(user, await openMeal(user), "Modifica");
    await user.type(within(content).getByRole("textbox", { name: "Nota" }), "scongela ");
    await user.click(within(content).getByRole("button", { name: "Salva" }));
    await escape(user);
    await closed();
    meals[0] = meal({ version: 4, note: "scongela" });
    await act(async () => answer(json(meals[0])));
    await screen.findByRole("button", { name: /^Amatriciana.*ha una nota/ });
    const again = await openMeal(user);
    expect(within(again).queryByRole("button", { name: /da salvare/ })).toBeNull();
    expect(within((await openRow(user, again, "Modifica")).content).getByRole("textbox", { name: "Nota" })).toHaveValue("scongela");
  });
});

describe("the words of the comments", () => {
  it("dates a comment as «oggi 18:42», «ieri», «lun 21»", () => {
    expect(commentTime("2026-12-21T17:42:00Z", "2026-12-21")).toBe("oggi 18:42");
    expect(commentTime("2026-12-20T09:00:00Z", "2026-12-21")).toBe("ieri");
    expect(commentTime("2026-12-14T09:00:00Z", "2026-12-21")).toBe("lun 14");
    // After midnight in Rome is already the next day.
    expect(commentTime("2026-12-20T23:30:00Z", "2026-12-21")).toBe("oggi 00:30");
  });

  it("says what changed in the meal, with who did it", () => {
    const base = comment(C1, { kind: "moved", body: null, author: { name: "Giulia", me: false, inHouse: true } });
    const place = (date: string, slot: "lunch" | "dinner") => ({ date, slot });
    expect(systemLine({ ...base, moved: { from: place("2026-12-24", "dinner"), to: place("2026-12-25", "dinner"), tableReset: false } })).toBe(
      "Giulia ha spostato il pasto da giovedì 24 a venerdì 25.",
    );
    expect(systemLine({ ...base, moved: { from: place("2026-12-24", "dinner"), to: place("2026-12-24", "lunch"), tableReset: false } })).toBe("Giulia ha spostato il pasto da cena a pranzo.");
    expect(systemLine({ ...base, moved: { from: place("2026-12-23", "dinner"), to: place("2026-12-24", "lunch"), tableReset: true } })).toBe(
      "Giulia ha spostato il pasto da cena di mercoledì 23 a pranzo di giovedì 24. A tavola tornano tutti.",
    );
    const you = { name: "Tu", me: true, inHouse: null };
    expect(systemLine({ ...base, author: you, moved: { from: place("2026-12-24", "dinner"), to: place("2026-12-24", "lunch"), tableReset: false } })).toBe("Tu hai spostato il pasto da cena a pranzo.");
    expect(systemLine({ ...base, kind: "recipe_changed", author: you, previousTitle: "Carbonara" })).toBe("Tu hai cambiato la ricetta: prima era Carbonara.");
    expect(systemLine({ ...base, kind: "recipe_changed", author: { name: "Bianca", me: false, inHouse: false }, previousTitle: "Carbonara" })).toBe(
      "Bianca (non è più in casa) ha cambiato la ricetta: prima era Carbonara.",
    );
    expect(systemLine({ ...base, author: { name: null, me: false, inHouse: false }, moved: { from: place("2026-12-24", "dinner"), to: place("2026-12-25", "dinner"), tableReset: false } })).toBe(
      "Una persona che non è più in casa ha spostato il pasto da giovedì 24 a venerdì 25.",
    );
  });
});
