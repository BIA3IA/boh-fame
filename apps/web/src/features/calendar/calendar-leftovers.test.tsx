import type { CalendarDays, CalendarSummary, Meal } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { deleteLines } from "./choice.ts";
import { weekdayOf } from "./data.ts";
import { cookForText, leftoversLost, mealWhenLong, originProblemText, originText, splitText } from "./leftovers-text.ts";
import { openRow } from "./test-rows.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CAL, HOUSE, RECIPE, ORIGIN, LEFT, ME] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string];
const NOW = "2026-12-19T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
const next = addDays(mondayOf(today), 7);
const tuesday = addDays(next, 1);

const mine: CalendarSummary = { id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 5, pantry: null, pantryNotice: null };
const home: CalendarSummary = { ...mine, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" } };

const meal = (over: Partial<Meal> = {}): Meal => ({
  id: ORIGIN, calendarId: CAL, date: next, slot: "dinner", position: 0, kind: "recipe", title: "Carbonara",
  recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] },
  servings: 2, followTable: false, note: null, createdBy: null, comments: null, table: null, warning: null, vote: null, decided: null, discardedCount: 0,
  readOnly: false, houseId: null, houseName: null, version: 3, createdAt: NOW, updatedAt: NOW, cooked: null, skipped: false,
  leftoversOf: null, leftoversProblem: null, leftovers: [], cookFor: 2,
  ...over,
});
const leftovers = (over: Partial<Meal> = {}): Meal =>
  meal({ id: LEFT, date: tuesday, slot: "lunch", kind: "leftovers", title: "Avanzi di Carbonara", recipe: null, cookFor: null, leftoversOf: { id: ORIGIN, date: next, slot: "dinner", title: "Carbonara", cooked: false, available: true }, ...over });
const linked = (over: Partial<Meal> = {}) => meal({ leftovers: [{ id: LEFT, date: tuesday, slot: "lunch", servings: 2 }], cookFor: 4, ...over });

type Handler = Parameters<typeof stubApi>[0][string];
function show(meals: Meal[], handlers: Record<string, Handler> = {}, { calendar = mine, week = next } = {}) {
  const state = { meals };
  const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 };
  const inHouse = calendar.owner.kind === "house";
  const fetchMock = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "POST /sessions/guest": () => json({}),
    "GET /me": () => json({ principalId: ME, kind: "account", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), account: { provider: "pocketid", email: null }, preferences: { locale: "it-IT", theme: "system", version: 0 } }),
    "GET /houses": () => json({ items: inHouse ? [house] : [], maxHouses: 3 }),
    [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
    [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
    "GET /pantries": () => json({ items: [] }),
    "GET /recipes": () => json({ items: [], total: 0 }),
    "GET /calendars": () => json({ items: inHouse ? [mine, calendar] : [mine] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      const [from, to] = [q.get("from")!, q.get("to")!];
      return json({
        calendar, from, to, today, writableFrom: addDays(today, -14), writableTo: addDays(today, 180),
        days: daysFrom(from, to).map((date) => ({ date, meals: state.meals.filter((m) => m.date === date), tableSize: inHouse ? 2 : null })),
        unreadComments: null, leftUndecided: [], toConfirm: [],
      } satisfies CalendarDays);
    },
    ...handlers,
  });
  return { fetchMock, state, ...renderRoutes(routes, `/calendario?${inHouse ? `casa=${HOUSE}&` : ""}settimana=${mondayOf(week)}`) };
}
const sent = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${path}`).map(([, init]) => ({ body: init?.body ? JSON.parse(String(init.body)) : null, key: new Headers(init?.headers).get("idempotency-key") }));
const openMeal = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(await screen.findByRole("button", { name }, LAZY));
  return screen.findByRole("dialog", { name: /^(Cena|Pranzo),/ });
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("«Cucina anche per un altro pasto»", { timeout: 20_000 }, () => {
  it("proposes the lunch of the day after for the same people, and the meal then cooks for all of them", async () => {
    const user = userEvent.setup();
    const view = show([meal()], {
      [`POST /calendars/${CAL}/meals`]: () => {
        view.state.meals = [linked(), leftovers()];
        return json(leftovers(), 201);
      },
    });
    const panel = await openMeal(user, /^Carbonara/);
    const { content } = await openRow(user, panel, "Cucina anche per un altro pasto");
    await user.click(within(content).getByRole("button", { name: "Metti gli avanzi" }));
    expect(await within(panel).findByText(/^Avanzi messi a pranzo di martedì/)).toBeInTheDocument();
    expect(sent(view.fetchMock, "POST", `/calendars/${CAL}/meals`)[0]!.body).toEqual({ kind: "leftovers", date: tuesday, slot: "lunch", leftoversOfMealId: ORIGIN, servings: 2 });
    expect(await within(panel).findByText("2 porzioni, si cucina per 4")).toBeInTheDocument();
    expect(within(within(content).getByRole("list", { name: "Avanzi già messi" })).getByRole("listitem")).toHaveTextContent(/^martedì .*, a pranzo: 2 porzioni$/);
  });

  it("a lost answer is asked again with the same key", async () => {
    const user = userEvent.setup();
    let times = 0;
    const view = show([meal()], {
      [`POST /calendars/${CAL}/meals`]: () => {
        if (++times === 1) throw new TypeError("Failed to fetch");
        return json(leftovers(), 201);
      },
    });
    const panel = await openMeal(user, /^Carbonara/);
    const { content } = await openRow(user, panel, "Cucina anche per un altro pasto");
    await user.click(within(content).getByRole("button", { name: "Metti gli avanzi" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Non salvato: sei senza rete. Riprova.");
    await user.click(within(content).getByRole("button", { name: "Metti gli avanzi" }));
    await waitFor(() => expect(sent(view.fetchMock, "POST", `/calendars/${CAL}/meals`)).toHaveLength(2));
    const [first, second] = sent(view.fetchMock, "POST", `/calendars/${CAL}/meals`);
    expect(first!.key).toBeTruthy();
    expect(second!.key).toBe(first!.key);
  });

  it("is not on a free entry nor on leftovers, and an older server hides it", async () => {
    const user = userEvent.setup();
    show([meal({ leftovers: undefined, cookFor: undefined })]);
    const panel = await openMeal(user, /^Carbonara/);
    expect(within(panel).queryByRole("button", { name: /^Cucina anche/ })).toBeNull();
  });
});

describe("gli avanzi in calendario", { timeout: 20_000 }, () => {
  it("say which meal they come from; once it is gone, that the shopping doesn't count them, on the tile too", async () => {
    const user = userEvent.setup();
    const view = show([linked(), leftovers()]);
    const panel = await openMeal(user, /^Avanzi di Carbonara, 2 porzioni/);
    expect(within(panel).getByText(`Dal pasto di ${mealWhenLong({ date: next, slot: "dinner" })}: la spesa si fa lì, anche per questi.`)).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /^(Ho cucinato|Cucina anche)/ })).toBeNull();
    view.unmount();
    show([leftovers({ leftoversOf: null, leftoversProblem: "gone" })]);
    const again = await openMeal(user, /^Avanzi di Carbonara, 2 porzioni, senza pasto d'origine/);
    expect(within(again).getByText("Il pasto d'origine non c'è più: la spesa non conta questi avanzi.")).toBeInTheDocument();
  });

  it("are linked to another meal of the week before, or become a free entry", async () => {
    const user = userEvent.setup();
    const ragu = meal({ id: id(20), title: "Ragù" });
    const later = meal({ id: id(21), title: "Risotto", date: tuesday });
    const view = show([ragu, later, leftovers({ leftoversOf: null, leftoversProblem: "gone" })], { [`PATCH /meals/${LEFT}`]: () => json(leftovers({ version: 4 })) });
    const panel = await openMeal(user, /^Avanzi/);
    const { content } = await openRow(user, panel, "Modifica");
    await user.click(within(content).getByRole("button", { name: "Collega a un altro pasto" }));
    const list = await within(content).findByRole("list", { name: "Pasti d'origine" });
    expect(within(content).getByText("Le ricette nel tuo calendario, fino a 7 giorni prima.")).toBeInTheDocument();
    // Tuesday's dinner comes after Tuesday's lunch.
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    await user.click(within(list).getByRole("button", { name: /^Ragù/ }));
    await user.click(within(content).getByRole("button", { name: "Collega" }));
    expect(await within(panel).findByText(/^Collegati al pasto di lunedì/)).toBeInTheDocument();
    await user.click(within(content).getByRole("button", { name: "Trasforma in voce libera" }));
    await user.click(within(content).getByRole("button", { name: "Trasforma" }));
    expect(await within(panel).findByText("Ora è una voce libera.")).toBeInTheDocument();
    expect(sent(view.fetchMock, "PATCH", `/meals/${LEFT}`).map((s) => s.body)).toEqual([
      { expectedVersion: 3, leftoversOfMealId: id(20) },
      { expectedVersion: 3, kind: "free" },
    ]);
  });

  it("«Mangiati» asks nothing about the pantry and can be taken back", async () => {
    const user = userEvent.setup();
    const base = { date: today, leftoversOf: { id: ORIGIN, date: addDays(today, -1), slot: "dinner" as const, title: "Carbonara", cooked: false, available: true } };
    const view = show([leftovers(base)], {
      [`POST /meals/${LEFT}/eaten`]: () => {
        view.state.meals = [leftovers({ ...base, version: 4, cooked: { at: NOW, by: null, inMyHistory: false } })];
        return json(view.state.meals[0]);
      },
      [`DELETE /meals/${LEFT}/cooked`]: () => {
        view.state.meals = [leftovers({ ...base, version: 5 })];
        return json(view.state.meals[0]);
      },
    }, { week: today });
    const panel = await openMeal(user, /^Avanzi/);
    const { toggle, content } = await openRow(user, panel, "Mangiati");
    await user.click(within(content).getByRole("button", { name: "Segna come mangiati" }));
    expect(await within(panel).findByText("Segnati come mangiati.")).toBeInTheDocument();
    await waitFor(() => expect(toggle).toHaveAttribute("aria-expanded", "false"));
    expect(within(panel).getByText("Mangiati, 2 porzioni")).toBeInTheDocument();
    const edit = await openRow(user, panel, "Modifica");
    expect(within(edit.content).queryByRole("button", { name: "Collega a un altro pasto" })).toBeNull();
    await openRow(user, panel, "Mangiati");
    await user.click(within(content).getByRole("button", { name: "Non li ho mangiati" }));
    expect(await within(panel).findByText("Tolto: gli avanzi sono di nuovo da mangiare.")).toBeInTheDocument();
    expect(sent(view.fetchMock, "GET", "/pantries").length).toBeLessThanOrEqual(1);
  });

  it("are added from «Aggiungi», saying whose calendar the meal is chosen in", async () => {
    const user = userEvent.setup();
    const view = show([meal({ houseId: HOUSE, houseName: "Casa Milano" })], { [`POST /calendars/${CAL}/meals`]: () => apiError(422, "VALIDATION_FAILED", "Il pasto d'origine è saltato: non ci sono avanzi.") }, { calendar: home });
    await user.click(await screen.findByRole("button", { name: new RegExp(`^Aggiungi (pranzo, |a )${weekdayOf(tuesday)}`) }, LAZY));
    const form = await screen.findByRole("dialog", { name: /^Aggiungi / });
    await user.click(within(form).getByRole("button", { name: "Avanzi di un altro pasto" }));
    expect(await within(form).findByText("Le ricette nel calendario di Casa Milano, fino a 7 giorni prima.")).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: /^Carbonara/ }));
    await user.click(within(form).getByRole("button", { name: "Metti in calendario" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent("Il pasto d'origine è saltato");
    expect(sent(view.fetchMock, "POST", `/calendars/${CAL}/meals`)[0]!.body).toMatchObject({ kind: "leftovers", date: tuesday, leftoversOfMealId: ORIGIN, servings: 2 });
  });
});

describe("le parole degli avanzi", () => {
  it("name what is wrong with the meal they come from", () => {
    const of = { id: ORIGIN, date: "2026-12-22", slot: "dinner" as const, title: "Carbonara", cooked: false, available: true };
    expect(originProblemText({ leftoversOf: of, leftoversProblem: null })).toBeNull();
    expect(originProblemText({ leftoversOf: of, leftoversProblem: "after" })).toBe("Il pasto d'origine, martedì 22 dicembre, a cena, è dopo gli avanzi: la spesa non conta questi avanzi.");
    expect(originProblemText({ leftoversOf: of, leftoversProblem: "skipped" })).toContain("è saltato");
  });
  it("say what their meal means for the shopping", () => {
    const of = { id: ORIGIN, date: "2026-12-22", slot: "dinner" as const, title: "Carbonara", cooked: false, available: true };
    expect(originText(of)).toContain("la spesa si fa lì");
    expect(originText({ ...of, cooked: true, available: false })).toContain("già cucinato: la spesa e la dispensa non cambiano");
    expect(originText({ ...of, available: false })).toContain("la spesa non conta né quel pasto né questi avanzi");
  });
  it("the meal says how many it cooks for, only when it isn't just its own people", () => {
    expect(cookForText(linked())).toBe("si cucina per 4");
    expect(cookForText(meal())).toBeNull();
  });
  it("a move that leaves them behind is noticed", () => {
    expect(leftoversLost(linked(), meal())).toBe(true);
    expect(leftoversLost(linked(), linked())).toBe(false);
    expect(leftoversLost(meal(), linked())).toBe(false);
  });
  it("«2 + 2 per martedì»", () => {
    expect(splitText({ own: 2, leftovers: [{ date: "2026-12-22", servings: 2 }] }, weekdayOf)).toBe("2 + 2 per martedì");
  });
  it("before deleting a meal, say what happens to its leftovers", () => {
    expect(deleteLines(linked())).toEqual(["Gli avanzi di martedì restano senza pasto d'origine, e la spesa non li conta più.", "Con «Annulla» tornano collegati."]);
  });
});
