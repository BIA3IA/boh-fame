import type { CalendarDays, Meal } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";

const CAL = "11111111-1111-4111-8111-111111111111";
const RECIPE = "22222222-2222-4222-8222-222222222222";
const HOUSE = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const LAZY = { timeout: 8000 };

const today = zonedDate(new Date());
// Next week: none of its days is gone by, whatever day the test runs on.
const monday = addDays(mondayOf(today), 7);
const tuesday = addDays(monday, 1);

const meal = (id: string, title: string, over: Partial<Meal> = {}): Meal => ({
  id,
  calendarId: CAL,
  date: monday,
  slot: "lunch",
  position: 0,
  kind: "recipe",
  title,
  recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: "https://example.org/foto.jpg", imageAlt: null, categories: [] },
  servings: 2,
  followTable: false,
  note: null,
  createdBy: null,
  comments: null,
  table: null,
  warning: null,
  vote: null,
  decided: null,
  discardedCount: 0,
  readOnly: false,
  houseId: null,
  houseName: null,
  version: 4,
  createdAt: "2026-12-19T10:00:00.000Z",
  updatedAt: "2026-12-19T10:00:00.000Z",
  ...over,
});

type Handler = Parameters<typeof stubApi>[0][string];

/** The week with these meals, and a server that keeps them: a PATCH moves them for real. */
function renderWeek(meals: Meal[], handlers: Record<string, Handler> = {}, path = `/calendario?settimana=${monday}`) {
  let current = meals;
  const patch = (id: string): Handler => (init) => {
    const { expectedVersion, date, slot, position } = JSON.parse(String(init?.body)) as { expectedVersion: number } & Partial<Meal>;
    const before = current.find((m) => m.id === id)!;
    if (before.version !== expectedVersion) return apiError(409, "VERSION_CONFLICT", "Il pasto è cambiato.");
    const next = { ...before, date: date ?? before.date, slot: slot ?? before.slot, version: before.version + 1 };
    const there = current.filter((m) => m.id !== id && m.date === next.date && m.slot === next.slot);
    there.splice(position ?? there.length, 0, next);
    const placed = there.map((m, i) => ({ ...m, position: i }));
    current = [...current.filter((m) => m.id !== id && !there.some((t) => t.id === m.id)), ...placed];
    return json(placed.find((m) => m.id === id));
  };
  const fetchMock = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () =>
      json({
        principalId: "99999999-9999-4999-8999-999999999999",
        kind: "account",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        account: { provider: "pocketid", email: null },
        preferences: { locale: "it-IT", theme: "system", version: 0 },
      }),
    "GET /calendars": () => json({ items: [{ id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      const [from, to] = [q.get("from")!, q.get("to")!];
      const days: CalendarDays = {
        calendar: { id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
        from,
        to,
        today,
        writableFrom: addDays(today, -14),
        writableTo: addDays(today, 180),
        days: daysFrom(from, to).map((date) => ({ date, meals: current.filter((m) => m.date === date), tableSize: null })),
        unreadComments: null,
        leftUndecided: [],
      };
      return json(days);
    },
    ...Object.fromEntries(meals.map((m) => [`PATCH /meals/${m.id}`, patch(m.id)])),
    ...handlers,
  });
  renderRoutes(routes, path);
  return { fetchMock };
}

const bodies = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url) === `/api/v1${path}`).map(([, init]) => JSON.parse(String(init?.body ?? "null")) as unknown);

const tile = (name: RegExp) => screen.findByRole("button", { name }, LAZY);
/** The row of a day of the week, Monday being 0. */
const row = (day: number) => within(screen.getByRole("group", { name: "Pasti della settimana" })).getAllByRole("region")[day]!;
/** A place of a day: with its meals, or the one that is there only while a meal is dragged. */
const cell = (slot: "Pranzo" | "Cena", day: number) => within(row(day)).queryByRole("group", { name: slot }) ?? row(day).querySelector<HTMLElement>(`[data-zone="${slot === "Pranzo" ? "lunch" : "dinner"}"]`);
const titles = (el: HTMLElement | null) => (el ? within(el).queryAllByRole("button", { name: /porzioni|spesa/ }).map((b) => b.getAttribute("aria-label")!.split(",")[0]) : []);

/** jsdom has no DataTransfer: what react-aria reads of it. */
function transfer() {
  const kept = new Map<string, string>();
  return {
    effectAllowed: "all",
    dropEffect: "none",
    files: [],
    get types() {
      return [...kept.keys()];
    },
    get items() {
      return Object.assign([...kept.keys()].map((type) => ({ kind: "string", type })), { add: (value: string, type: string) => void kept.set(type, value) });
    },
    setData: (type: string, value: string) => void kept.set(type, value),
    getData: (type: string) => kept.get(type) ?? "",
    clearData: () => kept.clear(),
    setDragImage: () => {},
  };
}

function drag(type: string, el: HTMLElement, dataTransfer: ReturnType<typeof transfer>, x = 0) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 5 });
  Object.defineProperty(e, "dataTransfer", { value: dataTransfer });
  fireEvent(el, e);
}

const frame = () => act(() => new Promise<void>((done) => setTimeout(done, 40)));

/** `to` is looked for once the drag has started: the empty places are not there before. */
async function dragOver(from: HTMLElement, place: () => HTMLElement | null, x = 0) {
  const data = transfer();
  drag("dragstart", from, data);
  await frame();
  const to = place()!;
  drag("dragenter", to, data, x);
  drag("dragover", to, data, x);
  return {
    drop: async () => {
      drag("drop", to, data, x);
      drag("dragend", from, data, x);
      await frame();
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  // Each card 100 px wide, one after the other from the left of its place.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const left = this.dataset.meal ? [...this.parentElement!.children].indexOf(this) * 100 : 0;
    return new DOMRect(left, 0, 100, 100);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("trascinare un pasto nella settimana", { timeout: 20_000 }, () => {
  it("lo porta a un altro giorno e a un altro pasto, subito, e lo dice", async () => {
    const answer = deferred<Response>();
    const { fetchMock } = renderWeek([meal(A, "Carbonara")], { [`PATCH /meals/${A}`]: () => answer.promise });
    const { drop } = await dragOver(await tile(/^Carbonara/), () => cell("Cena", 1));
    expect(cell("Cena", 1)).toHaveAttribute("data-drop");
    expect(cell("Cena", 2)).not.toHaveAttribute("data-drop");
    await drop();
    // The server hasn't answered yet.
    expect(titles(cell("Cena", 1))).toEqual(["Carbonara"]);
    expect(titles(cell("Pranzo", 0))).toEqual([]);
    expect(cell("Cena", 1)).not.toHaveAttribute("data-drop");
    // The empty places are gone with the drag.
    expect(document.querySelector("[data-zone]")).toBeNull();
    expect(await tile(/^Carbonara/)).toHaveAttribute("draggable", "false");
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([{ expectedVersion: 4, date: tuesday, slot: "dinner", position: 0 }]);
    await act(async () => answer.resolve(json(meal(A, "Carbonara", { date: tuesday, slot: "dinner", version: 5 }))));
    expect(await screen.findByText(/^Spostato a cena di martedì/)).toBeInTheDocument();
  });

  it("su un posto pieno si aggiunge, nel punto indicato, e non sostituisce niente", async () => {
    const { fetchMock } = renderWeek([meal(A, "Carbonara"), meal(B, "Risotto", { date: tuesday }), meal(C, "Insalata", { date: tuesday, position: 1 })]);
    // Over the left half of the second.
    const { drop } = await dragOver(await tile(/^Carbonara/), () => cell("Pranzo", 1), 120);
    expect(cell("Pranzo", 1)!.querySelector(`[data-meal="${C}"]`)).toHaveAttribute("data-line", "before");
    await drop();
    await screen.findByText(/^Spostato a pranzo di martedì/);
    expect(titles(cell("Pranzo", 1))).toEqual(["Risotto", "Carbonara", "Insalata"]);
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([{ expectedVersion: 4, date: tuesday, slot: "lunch", position: 1 }]);
  });

  it("nello stesso posto cambia l'ordine; lasciato dov'era non chiede niente", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderWeek([meal(A, "Carbonara"), meal(B, "Risotto", { position: 1 })]);
    await (await dragOver(await tile(/^Carbonara/), () => cell("Pranzo", 0), 20)).drop();
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([]);
    await (await dragOver(await tile(/^Carbonara/), () => cell("Pranzo", 0), 190)).drop();
    await screen.findByText("Spostato dopo.");
    expect(titles(cell("Pranzo", 0))).toEqual(["Risotto", "Carbonara"]);
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([{ expectedVersion: 4, position: 1 }]);
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    await screen.findByText("Annullato: l'ordine è quello di prima.");
    expect(titles(cell("Pranzo", 0))).toEqual(["Carbonara", "Risotto"]);
  });

  it("torna dov'era se il server rifiuta, e dice perché", async () => {
    const answer = deferred<Response>();
    renderWeek([meal(A, "Carbonara")], { [`PATCH /meals/${A}`]: () => answer.promise });
    await (await dragOver(await tile(/^Carbonara/), () => cell("Cena", 1))).drop();
    expect(titles(cell("Cena", 1))).toEqual(["Carbonara"]);
    await act(async () => answer.resolve(apiError(409, "SLOT_FULL", "Qui ci sono già tre pasti.")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Qui ci sono già tre pasti.");
    expect(titles(cell("Cena", 1))).toEqual([]);
    expect(titles(cell("Pranzo", 0))).toEqual(["Carbonara"]);
    expect(screen.queryByRole("button", { name: "Annulla" })).toBeNull();
    expect(await tile(/^Carbonara/)).toHaveAttribute("draggable", "true");
  });

  it("«Annulla» rimette posto, ordine e chi non c'era", async () => {
    const user = userEvent.setup();
    const absent = "44444444-4444-4444-8444-444444444444";
    const table = { size: 1, present: [], absent: [{ memberId: absent, name: "Marco", isMe: false }], guests: [] } as unknown as NonNullable<Meal["table"]>;
    const put = vi.fn();
    const { fetchMock } = renderWeek([meal(A, "Carbonara", { table }), meal(B, "Risotto", { position: 1 })], {
      [`PUT /meals/${A}/table/${absent}`]: (init) => {
        put(JSON.parse(String(init?.body)));
        return json(meal(A, "Carbonara", { table, version: 7 }));
      },
    });
    await (await dragOver(await tile(/^Carbonara/), () => cell("Cena", 1))).drop();
    await screen.findByText(/a tavola tornano tutti/);
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(await screen.findByText(/^Annullato: il pasto è di nuovo a pranzo di lunedì/)).toBeInTheDocument();
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)[1]).toEqual({ expectedVersion: 5, date: monday, slot: "lunch", position: 0 });
    expect(put).toHaveBeenCalledExactlyOnceWith({ present: false });
    expect(titles(cell("Pranzo", 0))).toEqual(["Carbonara", "Risotto"]);
    expect(screen.queryByRole("button", { name: "Annulla" })).toBeNull();
    expect(await tile(/^Carbonara/)).toHaveFocus();
  });

  it("«Annulla» dopo che un altro l'ha cambiato: resta dov'è, e lo dice", async () => {
    const user = userEvent.setup();
    let asked = 0;
    renderWeek([meal(A, "Carbonara")], {
      [`PATCH /meals/${A}`]: () => ((asked += 1) === 1 ? json(meal(A, "Carbonara", { date: tuesday, slot: "dinner", version: 5 })) : apiError(409, "VERSION_CONFLICT", "Il pasto è cambiato.")),
    });
    await (await dragOver(await tile(/^Carbonara/), () => cell("Cena", 1))).drop();
    await user.click(await screen.findByRole("button", { name: "Annulla" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(asked).toBe(2);
  });

  it("cucinato, della casa: non si trascinano; un posto con tre pasti non ne prende un altro", async () => {
    const full = [B, C, D].map((id, position) => meal(id, `Piatto ${position}`, { date: tuesday, position }));
    const { fetchMock } = renderWeek([
      meal(A, "Carbonara"),
      ...full,
      meal("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "Zuppa", { slot: "dinner", cooked: { at: "2026-12-19T10:00:00.000Z" } as unknown as Meal["cooked"] }),
      meal("ffffffff-ffff-4fff-8fff-ffffffffffff", "Lasagne", { slot: "dinner", date: tuesday, readOnly: true, houseId: HOUSE, houseName: "Casa" }),
    ]);
    expect(await tile(/^Zuppa/)).toHaveAttribute("draggable", "false");
    expect(await tile(/^Lasagne/)).toHaveAttribute("draggable", "false");
    await (await dragOver(await tile(/^Carbonara/), () => cell("Pranzo", 1))).drop();
    expect(cell("Pranzo", 1)).not.toHaveAttribute("data-drop");
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([]);
    expect(titles(cell("Pranzo", 0))).toEqual(["Carbonara"]);
  });

  it("sulla riga di un giorno, fuori dai suoi posti, va allo stesso pasto di quel giorno, dopo gli altri", async () => {
    const { fetchMock } = renderWeek([meal(A, "Carbonara"), meal(B, "Risotto", { date: tuesday })]);
    const { drop } = await dragOver(await tile(/^Carbonara/), () => row(1));
    expect(cell("Pranzo", 1)).toHaveAttribute("data-drop");
    // Only the places the week uses; the others are in «Sposta».
    expect([...row(1).querySelectorAll("[data-zone]")].map((z) => z.textContent)).toEqual(["Cena"]);
    await drop();
    await screen.findByText(/^Spostato a pranzo di martedì/);
    expect(titles(cell("Pranzo", 1))).toEqual(["Risotto", "Carbonara"]);
    expect(bodies(fetchMock, "PATCH", `/meals/${A}`)).toEqual([{ expectedVersion: 4, date: tuesday, slot: "lunch", position: 1 }]);
  });

  it("i giorni di più di due settimane fa non si toccano", async () => {
    const old = addDays(mondayOf(today), -21);
    renderWeek([meal(A, "Carbonara", { date: old })], {}, `/calendario?settimana=${old}`);
    expect(await tile(/^Carbonara/)).toHaveAttribute("draggable", "false");
  });

  it("un clic e Invio aprono il pasto, come prima", async () => {
    const user = userEvent.setup();
    renderWeek([meal(A, "Carbonara")]);
    await user.click(await tile(/^Carbonara/));
    expect(await screen.findByRole("dialog", { name: /^Pranzo, lunedì/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    (await tile(/^Carbonara/)).focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: /^Pranzo, lunedì/ })).toBeInTheDocument();
  });

  it("anche «Sposta» ha il suo «Annulla»", async () => {
    const user = userEvent.setup();
    renderWeek([meal(A, "Carbonara")]);
    await user.click(await tile(/^Carbonara/));
    let panel = await screen.findByRole("dialog", { name: /^Pranzo, lunedì/ });
    await user.click(within(panel).getByRole("button", { name: "Sposta in un altro giorno" }));
    await user.click(within(panel).getByRole("button", { name: /Pasto/ }));
    await user.click(await screen.findByRole("option", { name: "Cena" }));
    await user.click(within(panel).getByRole("button", { name: "Sposta qui" }));
    panel = await screen.findByRole("dialog", { name: /^Cena, lunedì/ });
    await user.click(within(panel).getByRole("button", { name: "Annulla" }));
    expect(await screen.findByText(/^Annullato: il pasto è di nuovo a pranzo di lunedì/)).toBeInTheDocument();
    await waitFor(() => expect(titles(cell("Pranzo", 0))).toEqual(["Carbonara"]));
  });
});
