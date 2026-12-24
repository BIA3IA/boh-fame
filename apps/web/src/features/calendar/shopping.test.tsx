import type { CalendarDays, CalendarShoppingPreview, Meal, Recalculation, ShoppingCalendarChange, ShoppingList } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { changeLines, defaultDays, freeEntryText, mealWhen, needsNumbers, shoppingLead, shoppingSummary } from "./shopping.ts";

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

  it("says at once which days, how many meals and which list", () => {
    const days = { from: "2026-12-21", to: "2026-12-27" };
    expect(shoppingLead({ ...days, count: 8, list: null })).toBe("Gli ingredienti di 8 pasti, da lunedì 21 a domenica 27, vanno in una nuova lista.");
    expect(shoppingLead({ from: "2026-12-24", to: "2026-12-24", count: 1, list: "Spesa di sabato" })).toBe("Gli ingredienti di 1 pasto, di giovedì 24, vanno nella lista «Spesa di sabato».");
    // While counting, or with nothing to put in, no number: the summary below says it.
    expect(shoppingLead({ ...days, count: null, list: null })).toBe("Gli ingredienti dei pasti da lunedì 21 a domenica 27 vanno in una nuova lista.");
    expect(shoppingLead({ ...days, count: 0, list: null })).toBe("Gli ingredienti dei pasti da lunedì 21 a domenica 27 vanno in una nuova lista.");
    expect(shoppingLead({ from: "", to: "", count: null, list: null })).toBe("Gli ingredienti dei pasti dei giorni scelti vanno in una nuova lista.");
  });

  it("sums up what goes in", () => {
    const meal = { id: M1, date: "2026-12-24", slot: "dinner" as const, title: "Carbonara" };
    const p: CalendarShoppingPreview = { ...summary, mealCount: 8, freeEntries: [{ ...meal, reason: "free" }, { ...meal, reason: "gone" }], alreadyListed: [{ meal, lists: [{ id: LIST, name: "Spesa di lunedì" }] }] };
    expect(shoppingSummary(p, 0)).toBe("8 pasti, 2 voci non nella spesa, 1 pasto già in un'altra lista");
    expect(shoppingSummary(p, 1)).toBe("9 pasti, 2 voci non nella spesa");
    expect(shoppingSummary({ ...summary, mealCount: 1, inThisList: 2 }, 0)).toBe("1 pasto, 2 pasti già in questa lista");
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
afterEach(() => vi.unstubAllGlobals());

describe("«Crea la lista della spesa»", { timeout: 20_000 }, () => {
  const PREVIEW = `GET /calendars/${CAL}/shopping-list/preview`;
  const CREATE = `POST /calendars/${CAL}/shopping-list`;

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
    expect(await within(dialog).findByText("2 pasti, 1 voce non nella spesa, 1 pasto già in un'altra lista")).toBeInTheDocument();
    expect(within(dialog).getByText(/Non nella spesa: .*, pizza fuori\./)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: /Domenica cena è già in «Spesa di lunedì»/ }));
    expect(within(dialog).getByText("3 pasti, 1 voce non nella spesa")).toBeInTheDocument();
    expect(within(dialog).getByText(/^Gli ingredienti di 3 pasti, .*, vanno in una nuova lista\.$/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Crea la lista" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa di domenica" }, LAZY)).toBeInTheDocument();
    expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([
      { from: today, to: sunday, includeListedMealIds: [M1], pantryId: null, salesContextId: null, loyaltyEligibility: false, restock: false },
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
      const create = within(await screen.findByRole("dialog", { name: "Lista della spesa dai pasti" })).getByRole("button", { name: "Crea la lista" });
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
    await within(dialog).findByText("2 pasti");
    await user.click(within(dialog).getByRole("button", { name: /Lista/ }));
    await user.click(await screen.findByRole("option", { name: "Spesa di lunedì" }));
    const add = await within(dialog).findByRole("button", { name: "Aggiungi alla lista" });
    await waitFor(() => expect(add).toBeEnabled());
    version = 5;
    await user.click(add);
    expect(await within(dialog).findByText("Il calendario o le liste sono appena cambiati. Riprova.")).toBeInTheDocument();
    const sent = { from: today, to: sunday, includeListedMealIds: [], listId: OTHER, expectedVersion: 4 };
    expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([sent]);
    // The summary is asked again by itself, and the next try says the version it brought.
    expect(await within(dialog).findByText("3 pasti")).toBeInTheDocument();
    await waitFor(() => expect(add).toBeEnabled());
    await user.click(add);
    await waitFor(() => expect(bodies("POST", `/calendars/${CAL}/shopping-list`)).toEqual([sent, { ...sent, expectedVersion: 5 }]));
  });

  it("a meal that another list may already have says so", async () => {
    const user = userEvent.setup();
    render("/calendario", { [PREVIEW]: () => json({ ...summary, mealCount: 0, alreadyListed: [{ meal: { id: M1, date: sunday, slot: "dinner", title: "Carbonara" }, lists: [{ id: OTHER, name: "Spesa di lunedì" }], unsure: true }] }) });
    await user.click(await screen.findByRole("button", { name: "Crea la lista della spesa" }, LAZY));
    expect(await screen.findByRole("checkbox", { name: /Domenica cena forse è già in «Spesa di lunedì», che non sa più per quali pasti/ })).not.toBeChecked();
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
    await within(dialog).findByText(/^2 pasti/);
    const asked = previews;
    const press = async (n: number) => {
      await user.click(within(dialog).getByRole("button", { name: "Crea la lista" }));
      await waitFor(() => expect(keys).toHaveLength(n));
      await within(dialog).findByRole("alert");
    };
    await press(1);
    await press(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    // The meals on screen are not asked again: they would be «già in un'altra lista», the one just made.
    expect(previews).toBe(asked);
    await user.click(within(dialog).getByRole("checkbox", { name: /Domenica cena è già in/ }));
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
    const user = userEvent.setup();
    const { bodies } = render(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(list()),
      [`POST /shopping-lists/${LIST}/recalculate`]: () => json(preview, 201),
    });
    expect(await screen.findByText("Giovedì 24, a cena", undefined, LAZY)).toBeInTheDocument();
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
