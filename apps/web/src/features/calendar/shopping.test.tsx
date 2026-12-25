import type { CalendarDays, CalendarShoppingPreview, Meal, Recalculation, ShoppingCalendarChange, ShoppingList } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { dayInSentence } from "./data.ts";
import { changeLines, defaultDays, freeEntryText, holdingLists, holdingText, mealWhen, needsNumbers, shoppingLead, shoppingSummary } from "./shopping.ts";

/** «Crea la lista della spesa» and «Il calendario è cambiato» (docs/algoritmi/calendario.md §8, §13.5). */

const CAL = "11111111-1111-4111-8111-111111111111";
const LIST = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const M1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VERSION = "55555555-5555-4555-8555-555555555555";
const RECIPE = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-20T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
const sunday = addDays(mondayOf(today), 6);

const summary: CalendarShoppingPreview = { mealCount: 2, freeEntries: [], alreadyListed: [], inThisList: 0, lists: [] };

describe("the words of the shopping", () => {
  it("starts from today to Sunday, or from the whole week on screen when it is ahead", () => {
    expect(defaultDays("2026-12-21", "2026-12-24")).toEqual({ from: "2026-12-24", to: "2026-12-27" });
    expect(defaultDays("2026-12-28", "2026-12-24")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(defaultDays("2026-12-07", "2026-12-24")).toEqual({ from: "2026-12-24", to: "2026-12-27" });
  });

  it("says at once which days and which list", () => {
    const days = { from: "2026-12-21", to: "2026-12-27" };
    expect(shoppingLead({ ...days, list: null })).toBe("Gli ingredienti dei pasti da lunedì 21 a domenica 27 vanno in una nuova lista.");
    expect(shoppingLead({ from: "2026-12-24", to: "2026-12-24", list: "Spesa di lunedì" })).toBe("Gli ingredienti dei pasti di giovedì 24 vanno nella lista «Spesa di lunedì».");
    expect(shoppingLead({ from: "", to: "", list: null })).toBe("Gli ingredienti dei pasti dei giorni scelti vanno in una nuova lista.");
  });

  it("sums up what goes in and which list has the rest, once", () => {
    const meal = (i: number) => ({ id: `m${i}`, date: "2026-12-24", slot: "dinner" as const, title: "Carbonara" });
    const A = { id: LIST, name: "Spesa di giovedì" };
    const B = { id: OTHER, name: "Spesa di lunedì" };
    const listed = (n: number, lists = [A], unsure = false) => Array.from({ length: n }, (_, i) => ({ meal: meal(i), lists, ...(unsure ? { unsure } : {}) }));
    const say = (mealCount: number, out: ReturnType<typeof listed>, over: { count?: number; target?: string; inThisList?: number } = {}) =>
      shoppingSummary({ ...summary, mealCount, alreadyListed: out, inThisList: over.inThisList ?? 0 }, { count: over.count ?? mealCount, out, target: over.target ?? null });
    expect(say(0, [])).toBe("Nessun pasto in questi giorni.");
    expect(shoppingSummary({ ...summary, mealCount: 0, freeEntries: [{ ...meal(1), reason: "free" }] }, { count: 0, out: [], target: null })).toBe("Nessuna ricetta da comprare in questi giorni.");
    expect(say(4, [])).toBe("Aggiungo 4 pasti.");
    expect(say(4, listed(11))).toBe("Aggiungo 4 pasti. Altri 11 sono già in «Spesa di giovedì».");
    expect(say(1, listed(1))).toBe("Aggiungo 1 pasto. Un altro è già in «Spesa di giovedì».");
    expect(say(0, listed(15))).toBe("I 15 pasti di questi giorni sono già in «Spesa di giovedì».");
    expect(say(0, listed(1))).toBe("Il pasto di questi giorni è già in «Spesa di giovedì».");
    expect(say(0, [...listed(3), ...listed(2, [B])])).toBe("I 5 pasti di questi giorni sono già in altre liste.");
    expect(say(4, listed(2), { count: 0 })).toBe("Nessun pasto scelto. 2 sono già in «Spesa di giovedì».");
    expect(say(1, [], { target: "Spesa di giovedì", inThisList: 2 })).toBe("Aggiungo 1 pasto. Altri 2 sono già in «Spesa di giovedì».");
    expect(say(0, [...listed(3), ...listed(1, [B], true)])).toBe("3 pasti di questi giorni sono già in «Spesa di giovedì». Un altro forse è già in «Spesa di lunedì», che non sa più per quali pasti sono le sue ricette.");
  });

  it("lists once each list that has them, whatever the meals", () => {
    const x = (id: string, lists: string[]) => ({ meal: { id, date: `2026-12-2${Number(id) + 3}`, slot: "dinner" as const, title: "Carbonara" }, lists: lists.map((l) => ({ id: l, name: l })) });
    expect(holdingLists([x("1", ["A"]), x("2", ["A", "B"]), x("3", ["A"])], null)).toEqual([
      { id: "A", name: "A", count: 3, maybe: 0, from: "2026-12-24", to: "2026-12-26" },
      { id: "B", name: "B", count: 1, maybe: 0, from: "2026-12-25", to: "2026-12-25" },
    ]);
    expect(holdingText({ id: "A", name: "A", count: 3, maybe: 0, from: "2026-12-24", to: "2026-12-26" })).toBe("3 pasti · tra giovedì 24 e sabato 26");
    expect(holdingText({ id: "B", name: "B", count: 1, maybe: 1, from: "2026-12-25", to: "2026-12-25" })).toBe("Forse 1 pasto · venerdì 25");
    expect(holdingText({ id: "C", name: "C", count: 5, maybe: 2 })).toBe("3 pasti, forse altri 2");
  });

  it("names days, with the number only when two share the name", () => {
    expect(mealWhen({ date: "2026-12-24", slot: "dinner" })).toBe("giovedì cena");
    expect(mealWhen({ date: "2026-12-24", slot: "dinner" }, true)).toBe("giovedì 24 cena");
    expect(needsNumbers(daysFrom("2026-12-21", "2026-12-27"))).toBe(false);
    expect(needsNumbers(daysFrom("2026-12-21", "2026-12-28"))).toBe(true);
    expect(freeEntryText({ id: M1, date: "2026-12-26", slot: "dinner", title: "pizza fuori", reason: "free" })).toBe("sabato, pizza fuori");
    expect(freeEntryText({ id: M1, date: "2026-12-26", slot: "dinner", title: "Ragù", reason: "not_shared" })).toBe("sabato, Ragù (ricetta non più condivisa)");
  });

  it("tells every change of the calendar", () => {
    const at = (title: string, date: string) => ({ id: M1, date, slot: "dinner" as const, title });
    const changes: ShoppingCalendarChange[] = [
      { kind: "added", meal: at("Carbonara", "2026-12-24") },
      { kind: "removed", meal: { id: null, date: null, slot: null, title: "Frittata" } },
      { kind: "servings", meal: at("Amatriciana", "2026-12-23"), before: 4, after: 3 },
      { kind: "recipe", meal: at("Gricia", "2026-12-23"), before: "Amatriciana" },
    ];
    expect(changeLines(changes).map((l) => l.text)).toEqual(["1 pasto nuovo (giovedì cena)", "1 pasto tolto (Frittata)", "Mercoledì cena, Amatriciana: da 4 a 3 persone", "Mercoledì cena: Amatriciana diventa Gricia"]);
  });
});

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const dinner: Meal = {
  id: M1,
  calendarId: CAL,
  date: sunday,
  slot: "dinner",
  position: 0,
  kind: "recipe",
  title: "Carbonara",
  recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] },
  servings: 2,
  followTable: false,
  note: null,
  createdBy: null,
  comments: null,
  table: null,
  warning: null,
  readOnly: false,
  houseId: null,
  houseName: null,
  inLists: [{ id: OTHER, name: "Spesa di lunedì" }],
  version: 0,
  vote: null,
  decided: null,
  discardedCount: 0,
  createdAt: NOW,
  updatedAt: NOW,
};

const list = (over: Partial<ShoppingList> = {}): ShoppingList => ({
  id: LIST,
  name: "Spesa di domenica",
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: ["Carbonara"],
  recipes: [],
  itemCount: 0,
  checkedCount: 0,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [
    {
      recipeId: RECIPE,
      recipeVersionId: VERSION,
      title: "Carbonara",
      input: { recipeVersionId: VERSION, targetYield: null, selectedAlternativeIds: [], selectedOptionalIngredientIds: [], quantityOverrides: [] },
      yieldKind: "servings",
      originalYield: "2",
      meal: { id: M1, date: "2026-12-24", slot: "dinner" },
    },
  ],
  items: [],
  context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: false },
  notice: null,
  coveredByPantry: [],
  totals: { knownCents: null, undeterminedRows: 0, complete: false },
  calendar: { id: CAL, days: ["2026-12-24", "2026-12-25", "2026-12-26"], changes: [] },
  freeEntries: [],
  ...over,
});

function render(path: string, handlers: Record<string, Handler>) {
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [] }),
    "GET /pantries": () => json({ items: [] }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /shopping-lists": () => json({ items: [] }),
    "GET /calendars": () => json({ items: [{ id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      const body: CalendarDays = {
        calendar: { id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
        from: q.get("from")!,
        to: q.get("to")!,
        today,
        writableFrom: addDays(today, -14),
        writableTo: addDays(today, 180),
        days: daysFrom(q.get("from")!, q.get("to")!).map((date) => ({ date, meals: date === dinner.date ? [dinner] : [], tableSize: null })),
        unreadComments: null,
        leftUndecided: [],
      };
      return json(body);
    },
    ...handlers,
  });
  const bodies = (method: string, p: string) => fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${p}`).map(([, init]) => JSON.parse(String(init?.body ?? "null")));
  return { ...renderRoutes(routes, path), fetchMock, bodies };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("«Crea la lista della spesa»", { timeout: 20_000 }, () => {
  const PREVIEW = `GET /calendars/${CAL}/shopping-list/preview`;
  const CREATE = `POST /calendars/${CAL}/shopping-list`;
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    return screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
  };

  it("shows the summary, takes a meal of another list only when asked, and goes to the new list", async () => {
    const user = userEvent.setup();
    const { bodies } = render("/calendario", {
      [PREVIEW]: () =>
        json({
          ...summary,
          freeEntries: [{ id: M2, date: today, slot: "lunch", title: "pizza fuori", reason: "free" }],
          alreadyListed: [{ meal: { id: M1, date: sunday, slot: "dinner", title: "Carbonara" }, lists: [{ id: OTHER, name: "Spesa di lunedì" }] }],
          lists: [{ id: OTHER, name: "Spesa di lunedì", version: 4 }],
        }),
      [CREATE]: () => json(list(), 201),
      [`GET /shopping-lists/${LIST}`]: () => json(list()),
    });
    expect((await screen.findAllByRole("button", { name: /in lista: Spesa di lunedì/ }, LAZY)).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Crea la lista della spesa" }));
    const dialog = await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
    expect(await within(dialog).findByText("Aggiungo 2 pasti. Un altro è già in «Spesa di lunedì».")).toBeInTheDocument();
    expect(within(dialog).getByText(/Non nella spesa: .*, pizza fuori\./)).toBeInTheDocument();
    await user.click(within(dialog).getByText("Scegli i pasti"));
    // The portions come from the calendar.
    await user.click(await within(dialog).findByRole("checkbox", { name: "Carbonara Cena 2 porzioni già in lista" }));
    expect(within(dialog).getByText("Aggiungo 3 pasti.")).toBeInTheDocument();
    expect(within(dialog).getByText(/^Gli ingredienti dei pasti .* vanno in una nuova lista\.$/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Crea lista con 3 pasti" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa di domenica" }, LAZY)).toBeInTheDocument();
    expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([
      { from: today, to: sunday, includeListedMealIds: [M1], excludeMealIds: [], pantryId: null, salesContextId: null, loyaltyEligibility: false, restock: false },
    ]);
  });

  it("counts on the calendar's pantry, and on none while the one it used is of a house one left", async () => {
    const user = userEvent.setup();
    const pantry = { id: OTHER, name: "Cantina", houseId: null, houseName: null, chosen: true };
    for (const own of [{ pantry, pantryNotice: null }, { pantry: null, pantryNotice: "left_house" as const }]) {
      const { bodies, unmount } = render("/calendario", {
        "GET /pantries": () => json({ items: [{ id: M2, name: "Cucina" }, { id: OTHER, name: "Cantina" }] }),
        "GET /calendars": () => json({ items: [{ id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0, ...own }] }),
        [PREVIEW]: () => json(summary),
        [CREATE]: () => json(list(), 201),
        [`GET /shopping-lists/${LIST}`]: () => json(list()),
      });
      await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
      const create = within(await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" })).getByRole("button", { name: /^Crea / });
      await waitFor(() => expect(create).toBeEnabled());
      await user.click(create);
      await waitFor(() => expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toMatchObject([{ pantryId: own.pantry?.id ?? null }]));
      unmount();
    }
  });

  it("adds to an open list with its version, says what went wrong without closing, and looks again before the next try", async () => {
    const user = userEvent.setup();
    let version = 4;
    const { bodies } = render("/calendario", {
      [PREVIEW]: () => json({ ...summary, mealCount: version - 2, lists: [{ id: OTHER, name: "Spesa di lunedì", version }] }),
      [CREATE]: () => apiError(409, "VERSION_CONFLICT", "Il calendario o le liste sono appena cambiati. Riprova."),
    });
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
    await within(dialog).findByText("Aggiungo 2 pasti.");
    await user.click(within(dialog).getByRole("button", { name: /Lista/ }));
    await user.click(await screen.findByRole("option", { name: "Spesa di lunedì" }));
    const add = await within(dialog).findByRole("button", { name: "Aggiungi 2 pasti" });
    await waitFor(() => expect(add).toBeEnabled());
    version = 5;
    await user.click(add);
    expect(await within(dialog).findByText("Il calendario o le liste sono appena cambiati. Riprova.")).toBeInTheDocument();
    const sent = { from: today, to: sunday, includeListedMealIds: [], excludeMealIds: [], listId: OTHER, expectedVersion: 4 };
    expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([sent]);
    // The summary is asked again by itself, and the next try says the version it brought.
    expect(await within(dialog).findByText("Aggiungo 3 pasti.")).toBeInTheDocument();
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    await waitFor(() => expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([sent, { ...sent, expectedVersion: 5 }]));
  });

  it("a meal that another list may already have says so, once", async () => {
    const user = userEvent.setup();
    render("/calendario", { [PREVIEW]: () => json({ ...summary, mealCount: 0, alreadyListed: [{ meal: { id: M1, date: sunday, slot: "dinner", title: "Carbonara" }, lists: [{ id: OTHER, name: "Spesa di lunedì" }], unsure: true }] }) });
    const dialog = await open(user);
    expect(await within(dialog).findByText("Il pasto di questi giorni forse è già in «Spesa di lunedì», che non sa più per quali pasti sono le sue ricette.")).toBeInTheDocument();
    await user.click(within(dialog).getByText("Scegli i pasti"));
    expect(within(dialog).getByRole("checkbox", { name: /^Carbonara Cena .*forse già in lista$/ })).not.toBeChecked();
  });

  const THURSDAY = { id: OTHER, name: "Spesa di giovedì" };
  const MONDAY = { id: LIST, name: "Spesa di lunedì" };
  const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
  const meal = (n: number) => ({ id: id(n), date: sunday, slot: n % 2 ? ("lunch" as const) : ("dinner" as const), title: `Piatto ${n}` });
  const inList = (from: number, to: number, l = THURSDAY) => Array.from({ length: to - from + 1 }, (_, i) => ({ meal: meal(from + i), lists: [l] }));
  const choices = (dialog: HTMLElement) => within(dialog).queryAllByRole("checkbox", { name: /^Piatto/ });

  it("all in one list: says it once and opens it; another one is made only when asked, with all of them", async () => {
    const user = userEvent.setup();
    const { bodies } = render("/calendario", {
      [PREVIEW]: () => json({ ...summary, mealCount: 0, meals: [], alreadyListed: inList(1, 15), lists: [{ ...THURSDAY, version: 1, auto: { days: daysFrom(today, sunday), mealIds: [] } }] }),
      [CREATE]: () => json(list(), 201),
      [`GET /shopping-lists/${LIST}`]: () => json(list()),
    });
    const dialog = await open(user);
    expect(await within(dialog).findByText("I 15 pasti di questi giorni sono già in «Spesa di giovedì».")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Spesa di giovedì/, { ignore: "option" })).toHaveLength(1);
    expect(within(dialog).getByText("Se aggiungi altri pasti a questi giorni, entrano da soli quando apri la lista.")).toBeInTheDocument();
    expect(within(dialog).getByText("Scegli i pasti").closest("details")).not.toHaveAttribute("open");
    expect(within(dialog).queryByRole("button", { name: /^Crea/ })).toBeNull();
    expect(within(dialog).getByRole("link", { name: "Apri la lista" })).toHaveAttribute("href", `/liste/${OTHER}`);
    const again = within(dialog).getByRole("button", { name: "Fanne un'altra lo stesso" });
    await waitFor(() => expect(again).toBeEnabled());
    await user.click(again);
    await waitFor(() => expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toMatchObject([{ includeListedMealIds: inList(1, 15).map((x) => x.meal.id), excludeMealIds: [] }]));
  });

  it("some in one list: the new ones go in, a dish or a whole day is chosen under its day, and the button counts", async () => {
    const user = userEvent.setup();
    const { bodies } = render("/calendario", {
      [PREVIEW]: () => json({ ...summary, mealCount: 4, meals: [1, 2, 3, 4].map(meal), alreadyListed: inList(5, 15), lists: [{ ...THURSDAY, version: 1, auto: { days: [sunday], mealIds: [1, 2, 3, 4].map(id) } }] }),
      [CREATE]: () => json(list(), 201),
      [`GET /shopping-lists/${LIST}`]: () => json(list()),
    });
    const dialog = await open(user);
    expect(await within(dialog).findByText("Aggiungo 4 pasti. Altri 11 sono già in «Spesa di giovedì».")).toBeInTheDocument();
    expect(within(dialog).getByText("I 4 pasti nuovi entrano da soli in «Spesa di giovedì» quando la apri: un'altra lista non serve.")).toBeInTheDocument();
    expect(within(dialog).getByRole("link", { name: "Apri «Spesa di giovedì»" })).toBeInTheDocument();
    await user.click(within(dialog).getByText("Scegli i pasti"));
    expect(choices(dialog)).toHaveLength(15);
    expect(choices(dialog).filter((c) => (c as HTMLInputElement).checked)).toHaveLength(4);
    const day = within(dialog).getByRole("checkbox", { name: /^Tutti i pasti di domenica/ });
    expect(day).toBePartiallyChecked();
    await user.click(day);
    expect(within(dialog).getByRole("button", { name: "Crea lista con 15 pasti" })).toBeEnabled();
    await user.click(day);
    expect(within(dialog).getByText("Nessun pasto scelto. 11 sono già in «Spesa di giovedì».")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Crea la lista" })).toBeDisabled();
    expect(within(dialog).queryByText(/entrano da soli/)).toBeNull();
    await user.click(within(dialog).getByRole("checkbox", { name: /^Piatto 1 Pranzo$/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /^Piatto 6 Cena già in lista$/ }));
    await user.click(within(dialog).getByRole("button", { name: "Crea lista con 2 pasti" }));
    await waitFor(() => expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toMatchObject([{ includeListedMealIds: [id(6)], excludeMealIds: [2, 3, 4].map(id) }]));
  });

  it("in two lists: one row per list, and each dish says which only among the choices", async () => {
    const user = userEvent.setup();
    render("/calendario", { [PREVIEW]: () => json({ ...summary, mealCount: 0, meals: [], alreadyListed: [...inList(1, 11), ...inList(12, 15, MONDAY)], lists: [THURSDAY, MONDAY].map((l) => ({ ...l, version: 1 })) }) });
    const dialog = await open(user);
    expect(await within(dialog).findByText("I 15 pasti di questi giorni sono già in altre liste.")).toBeInTheDocument();
    const rows = within(within(dialog).getByRole("list", { name: "Liste aperte" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([`Spesa di giovedì11 pasti · ${dayInSentence(sunday)}Apri`, `Spesa di lunedì4 pasti · ${dayInSentence(sunday)}Apri`]);
    expect(within(dialog).queryByRole("link", { name: "Apri la lista" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Fanne un'altra lo stesso" })).toBeInTheDocument();
    await user.click(within(dialog).getByText("Scegli i pasti"));
    expect(within(dialog).getByRole("checkbox", { name: /^Piatto 12 Cena già in «Spesa di lunedì»$/ })).not.toBeChecked();
  });

  it("Escape with the choices open closes them, not the dialog", async () => {
    const user = userEvent.setup();
    render("/calendario", { [PREVIEW]: () => json(summary) });
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
    const choices = within(dialog).getByRole("button", { name: /Lista/ });
    await user.click(choices);
    expect(await screen.findByRole("option", { name: "Nuova lista" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(dialog).toBeInTheDocument();
    // Back on the button first: the next Escape is the dialog's.
    await waitFor(() => expect(choices).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("has nothing to create when no meal goes in", async () => {
    const user = userEvent.setup();
    render("/calendario", { [PREVIEW]: () => json({ ...summary, mealCount: 0 }) });
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
    expect(await within(dialog).findByText("Nessun pasto in questi giorni.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Crea la lista" })).toBeDisabled();
  });
});

describe("the same press twice", { timeout: 20_000 }, () => {
  it("an answer lost on the way: pressing again sends the same request with the same key; another choice has another", async () => {
    const user = userEvent.setup();
    const keys: Array<string | null> = [];
    let previews = 0;
    const { bodies } = render("/calendario", {
      [`GET /calendars/${CAL}/shopping-list/preview`]: () => {
        previews++;
        return json({ ...summary, alreadyListed: [{ meal: { id: M1, date: sunday, slot: "dinner", title: "Carbonara" }, lists: [{ id: OTHER, name: "Spesa di lunedì" }] }] });
      },
      [`POST /calendars/${CAL}/shopping-list`]: (init) => {
        keys.push(new Headers(init?.headers).get("idempotency-key"));
        return keys.length < 3 ? Promise.reject(new TypeError("Failed to fetch")) : apiError(500, "INTERNAL", "Riprova.");
      },
    });
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" });
    await within(dialog).findByText(/^Aggiungo 2 pasti/);
    const asked = previews;
    const press = async (n: number) => {
      await user.click(within(dialog).getByRole("button", { name: /^Crea lista con/ }));
      await waitFor(() => expect(keys).toHaveLength(n));
      await within(dialog).findByRole("alert");
    };
    await press(1);
    await press(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    // The meals on screen are not asked again: they would be «già in un'altra lista», the one just made.
    expect(previews).toBe(asked);
    await user.click(within(dialog).getByText("Scegli i pasti"));
    await user.click(within(dialog).getByRole("checkbox", { name: /^Carbonara Cena/ }));
    await press(3);
    expect(keys[2]).not.toBe(keys[0]);
    const [a, b] = bodies("POST", `/calendars/${CAL}/shopping-list`);
    expect(b).toEqual(a);
  });
});

describe("a list from the calendar", { timeout: 20_000 }, () => {
  const changed = list({
    calendar: { id: CAL, days: ["2026-12-24", "2026-12-25", "2026-12-26"], changes: [{ kind: "added", meal: { id: M2, date: "2026-12-25", slot: "lunch", title: "Gricia" } }] },
    freeEntries: [{ id: M2, date: "2026-12-26", slot: "dinner", title: "pizza fuori", reason: "free" }],
  });
  const preview: Recalculation = {
    recalculationId: "66666666-6666-4666-8666-666666666666",
    listId: LIST,
    baseListVersion: 3,
    expiresAt: NOW,
    quoteId: null,
    changes: [{ kind: "add", itemId: null, name: "guanciale", before: null, after: { value: "150", unit: "g" } }],
    manualKept: 0,
    selections: [],
  };

  it("says what changed, previews and applies only when asked", async () => {
    const user = userEvent.setup();
    const { bodies } = render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(changed),
      [`POST /shopping-lists/${LIST}/recalculate-from-calendar`]: () => json(preview, 201),
      [`POST /shopping-lists/${LIST}/apply-recalculation`]: () => json(list({ version: 4 })),
    });
    expect(await screen.findByRole("heading", { name: "Il calendario è cambiato" }, LAZY)).toBeInTheDocument();
    expect(screen.getByText("1 pasto nuovo (venerdì pranzo)")).toBeInTheDocument();
    expect(screen.getByText(/sabato, pizza fuori/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Aggiorna la lista" }));
    expect(await screen.findByText("Guanciale · 150 g")).toBeInTheDocument();
    expect(bodies("POST", `/shopping-lists/${LIST}/apply-recalculation`)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Aggiorna la lista" }));
    const done = await screen.findByText("Fatto: la lista è aggiornata con il calendario.");
    // The button pressed is gone: who uses a keyboard or a screen reader lands on the outcome.
    await waitFor(() => expect(done).toHaveFocus());
    expect(bodies("POST", `/shopping-lists/${LIST}/apply-recalculation`)).toEqual([{ recalculationId: preview.recalculationId, expectedVersion: 3 }]);
  });

  it("says which meal each recipe is for, and sends it back when the people change", async () => {
    // Before the meal: from the day after, its line says «Già passato» too.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    const user = userEvent.setup();
    const { bodies } = render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(list()),
      [`POST /shopping-lists/${LIST}/recalculate`]: () => json(preview, 201),
    });
    expect(await screen.findByText("Giovedì 24, a cena", undefined, LAZY)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Opzioni" }));
    await user.click(screen.getByRole("button", { name: /^Ricette, negozio e dispensa/ }));
    // The last meal can go too: a calendar list may be left with rows by hand only.
    expect(screen.getByRole("button", { name: /Togli\s*Carbonara/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Togli\s*Carbonara/ }));
    await user.click(screen.getByRole("button", { name: "Lascia com'era" }));
    await user.click(screen.getByRole("button", { name: "Persone per Carbonara, giovedì 24, a cena: più" }));
    await user.click(screen.getByRole("button", { name: "Vedi cosa cambia" }));
    await screen.findByText("Guanciale · 150 g");
    expect(bodies("POST", `/shopping-lists/${LIST}/recalculate`)[0].recipes).toMatchObject([{ recipeVersionId: VERSION, mealId: M1, targetYield: { kind: "servings", value: "3" } }]);
  });

  it("works with a server that does not send the calendar's fields", async () => {
    const { calendar: _c, freeEntries: _f, ...old } = list();
    render(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(old) });
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa di domenica" }, LAZY)).toBeInTheDocument();
    expect(screen.queryByText("Il calendario è cambiato")).not.toBeInTheDocument();
  });

  it("two meals that read alike are two lines, each with its day and place", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const servings = (id: string, date: string, slot: "lunch" | "dinner"): ShoppingCalendarChange => ({ kind: "servings", meal: { id, date, slot, title: "Carbonara" }, before: 2, after: 3 });
    const two = list({ calendar: { id: CAL, days: ["2026-12-24", "2026-12-25"], changes: [servings(M1, "2026-12-24", "dinner"), servings(M2, "2026-12-25", "lunch")] } });
    render(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(two) });
    expect(await screen.findByText("Giovedì cena, Carbonara: da 2 a 3 persone", undefined, LAZY)).toBeInTheDocument();
    expect(screen.getByText("Venerdì pranzo, Carbonara: da 2 a 3 persone")).toBeInTheDocument();
    expect(errors.mock.calls.filter((c) => String(c[0]).includes("same key"))).toEqual([]);
    errors.mockRestore();
  });

  it("asks which meals are already in the list when it can't tell, and sends the answer", async () => {
    const user = userEvent.setup();
    const unclear = (id: string, date: string): ShoppingCalendarChange => ({ kind: "unclear", meal: { id, date, slot: "dinner", title: "Carbonara" } });
    const { bodies } = render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(list({ calendar: { id: CAL, days: ["2026-12-24", "2026-12-25"], changes: [unclear(M1, "2026-12-24"), unclear(M2, "2026-12-25")] } })),
      [`POST /shopping-lists/${LIST}/recalculate-from-calendar`]: () => json(preview, 201),
    });
    const question = await screen.findByRole("group", { name: /Segna i pasti che la lista ha già: quelli non segnati si aggiungono alla spesa/ }, LAZY);
    await user.click(within(question).getByRole("checkbox", { name: "Carbonara di giovedì cena" }));
    expect(within(question).getByRole("checkbox", { name: "Carbonara di venerdì cena" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Aggiorna la lista" }));
    expect(await screen.findByText("Guanciale · 150 g")).toBeInTheDocument();
    expect(bodies("POST", `/shopping-lists/${LIST}/recalculate-from-calendar`)).toEqual([{ listedMealIds: [M1] }]);
  });

  it("an update that leaves something to do puts the focus on its title", async () => {
    const user = userEvent.setup();
    render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(changed),
      [`POST /shopping-lists/${LIST}/recalculate-from-calendar`]: () => json({ ...preview, changes: [{ kind: "top_up_done", itemId: M1, name: "spaghetti", before: { value: "200", unit: "g" }, after: null }] }, 201),
      [`POST /shopping-lists/${LIST}/apply-recalculation`]: () => json({ ...changed, version: 4 }),
    });
    await user.click(await screen.findByRole("button", { name: "Aggiorna la lista" }, LAZY));
    expect(await screen.findByText("Già presi, non c'è più niente da integrare")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Aggiorna la lista" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Il calendario è cambiato" })).toHaveFocus());
  });

  it("says all that is missing of what is already bought, not one more addition", async () => {
    const user = userEvent.setup();
    render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(changed),
      [`POST /shopping-lists/${LIST}/recalculate-from-calendar`]: () => json({ ...preview, changes: [{ kind: "top_up", itemId: M1, name: "spaghetti", before: { value: "500", unit: "g" }, after: { value: "1800", unit: "g" } }] }, 201),
    });
    await user.click(await screen.findByRole("button", { name: "Aggiorna la lista" }, LAZY));
    expect(await screen.findByText("Già presi, da integrare")).toBeInTheDocument();
    expect(screen.getByText("Spaghetti: ne mancano 1,8 kg in tutto")).toBeInTheDocument();
  });

  it("a recipe left without its meal is said, with where to take it out", async () => {
    render(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(list({ calendar: { id: CAL, days: ["2026-12-24"], changes: [{ kind: "alone", meal: { id: null, date: null, slot: null, title: "Carbonara" } }] } })) });
    expect(await screen.findByText("Carbonara resta in lista, ma nessun pasto la usa più: se non serve, toglila da «Ricette, negozio e dispensa»", undefined, LAZY)).toBeInTheDocument();
  });

  it("says that a meal already past no longer counts", async () => {
    const past = list();
    past.selections[0]!.meal = { id: M1, date: addDays(today, -1), slot: "dinner" };
    render(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(past) });
    expect(await screen.findByText(/a cena\. Già passato: non conta più nella spesa$/, undefined, LAZY)).toBeInTheDocument();
  });
});
