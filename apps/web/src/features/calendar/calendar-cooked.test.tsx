import type { CalendarDays, CalendarSummary, CookingRecordResult, Meal, RecipeDetail } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { cookedText } from "./CookSection.tsx";
import { openRow } from "./test-rows.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [CAL, HOUSE, RECIPE, VERSION, PANTRY, OTHER, M, INGREDIENT, ME] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id) as [string, string, string, string, string, string, string, string, string];
const NOW = "2026-12-19T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
const monday = mondayOf(today);

const versionRef = { id: VERSION, revision: 1, createdAt: NOW };
const recipe = {
  id: RECIPE,
  slug: "carbonara",
  title: "Carbonara",
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  currentVersion: versionRef,
  shownVersion: versionRef,
  versions: [versionRef],
  ingredients: [],
  steps: [],
  capabilities: { canEdit: false, canScale: true, canShowInstructions: true, canShowImage: false },
} as unknown as RecipeDetail;

const pantry = { id: PANTRY, name: "Cucina", houseId: HOUSE, houseName: "Casa Milano", chosen: false };
const homeCalendar: CalendarSummary = { id: CAL, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 5, pantry, pantryNotice: null };
const myCalendar: CalendarSummary = { ...homeCalendar, owner: { kind: "me" }, pantry: { ...pantry, houseId: null, houseName: null } };

const meal = (over: Partial<Meal> = {}): Meal => ({
  id: M,
  calendarId: CAL,
  date: today,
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
  vote: null,
  decided: null,
  discardedCount: 0,
  readOnly: false,
  houseId: null,
  houseName: null,
  version: 3,
  createdAt: NOW,
  updatedAt: NOW,
  cooked: null,
  skipped: false,
  ...over,
});

const result = (over: Partial<CookingRecordResult> = {}, adjustments = 1): CookingRecordResult => ({
  record: {
    id: id(90), recipeId: RECIPE, recipeVersionId: VERSION, title: "Carbonara", recipe: null, servings: 2, cookedAt: NOW, feedback: null, note: null, version: 0,
    consumption: adjustments ? { pantryId: PANTRY, pantryName: "Cucina", adjustments: [{ ingredientId: INGREDIENT, name: "spaghetti", quantity: { value: "200", unit: "g" } }], notSubtracted: [] } : null,
  } as CookingRecordResult["record"],
  replayed: false,
  pantry: null,
  alreadyCooked: null,
  ...over,
});

type Handler = Parameters<typeof stubApi>[0][string];

/** `days` may change between two answers. */
function show({ calendar = myCalendar, meals = [meal()], toConfirm = [] as NonNullable<CalendarDays["toConfirm"]>, own = [{ id: PANTRY, name: "Cucina" }], ofHouse = [{ id: PANTRY, name: "Cucina" }], houses = false, path = "/calendario", handlers = {} as Record<string, Handler> } = {}) {
  const state = { calendar, meals, toConfirm };
  const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 };
  const fetchMock = stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "POST /sessions/guest": () => json({}),
    "GET /me": () => json({ principalId: ME, kind: "account", expiresAt: new Date(Date.now() + 86_400_000).toISOString(), account: { provider: "pocketid", email: null }, preferences: { locale: "it-IT", theme: "system", version: 0 } }),
    "GET /houses": () => json({ items: houses ? [house] : [], maxHouses: 3 }),
    [`GET /houses/${HOUSE}/pantries`]: () => json({ items: ofHouse }),
    "GET /pantries": () => json({ items: own }),
    "GET /calendars": () => json({ items: [state.calendar] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      const [from, to] = [q.get("from")!, q.get("to")!];
      return json({
        calendar: state.calendar, from, to, today, writableFrom: addDays(today, -14), writableTo: addDays(today, 180),
        days: daysFrom(from, to).map((date) => ({ date, meals: state.meals.filter((m) => m.date === date), tableSize: null })),
        unreadComments: null, leftUndecided: [], toConfirm: state.toConfirm,
      } satisfies CalendarDays);
    },
    [`GET /recipes/${RECIPE}`]: () => json(recipe),
    "POST /cooking-records/preview": (init) => {
      const { pantryId } = JSON.parse(String(init?.body)) as { pantryId: string };
      return json({ pantryId, pantryName: "Cucina", pantryVersion: 1, items: [{ ingredientId: INGREDIENT, name: "spaghetti", required: { value: "200", unit: "g" }, fromPantry: { value: "200", unit: "g" }, presenceUnknown: false }] });
    },
    ...handlers,
  });
  return { fetchMock, state, ...renderRoutes(routes, path) };
}

const bodies = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${path}`).map(([, init]) => (init?.body ? JSON.parse(String(init.body)) : null));

const openMeal = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: /^Carbonara/ }, LAZY));
  return screen.findByRole("dialog", { name: /^Cena,/ });
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("«Ho cucinato» su un pasto", { timeout: 20_000 }, () => {
  it("takes from the calendar's pantry, says what left it, and the meal is cooked", async () => {
    const user = userEvent.setup();
    const view = show({
      handlers: {
        "POST /cooking-records": () => {
          view.state.meals = [meal({ version: 4, cooked: { at: NOW, by: null, inMyHistory: true } })];
          return json(result(), 201);
        },
      },
    });
    const panel = await openMeal(user);
    // Nothing is read until the row opens.
    expect(bodies(view.fetchMock, "POST", "/cooking-records/preview")).toHaveLength(0);
    const { toggle, content } = await openRow(user, panel, "Ho cucinato");
    expect(await within(content).findByRole("checkbox", { name: /Spaghetti/ })).toBeChecked();
    expect(bodies(view.fetchMock, "POST", "/cooking-records/preview")[0]).toMatchObject({ pantryId: PANTRY, mealId: M });
    await user.click(within(content).getByRole("button", { name: "Segna come cucinato" }));
    expect(await within(panel).findByRole("status")).toHaveTextContent("Cucinato. Dalla dispensa «Cucina» abbiamo tolto 1 ingrediente.");
    expect(within(panel).getByRole("button", { name: "Vedi la dispensa" })).toBeInTheDocument();
    expect(bodies(view.fetchMock, "POST", "/cooking-records")).toEqual([
      { operationId: expect.any(String), recipeVersionId: VERSION, servings: 2, feedback: null, note: null, mealId: M, consumption: { pantryId: PANTRY, adjustments: [{ ingredientId: INGREDIENT, quantity: { value: "200", unit: "g" } }] } },
    ]);
    // The row closes and keeps the focus; what was cooked no longer changes.
    await waitFor(() => expect(toggle).toHaveAttribute("aria-expanded", "false"));
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAccessibleName(/^Cucinato/);
    expect(within(panel).queryByRole("button", { name: /^Porzioni/ })).toBeNull();
    const edit = await openRow(user, panel, "Modifica");
    expect(within(edit.content).queryByRole("button", { name: "Sposta in un altro giorno" })).toBeNull();
    expect(within(edit.content).getByRole("textbox", { name: "Nota" })).toBeInTheDocument();
  });

  it("taken back and cooked again: another operation, on what the pantry has now", async () => {
    const user = userEvent.setup();
    let left = "200";
    const sent: { operationId: string; consumption: unknown }[] = [];
    const view = show({
      handlers: {
        "POST /cooking-records/preview": () => json({ pantryId: PANTRY, pantryName: "Cucina", pantryVersion: 1, items: [{ ingredientId: INGREDIENT, name: "spaghetti", required: { value: "200", unit: "g" }, fromPantry: { value: left, unit: "g" }, presenceUnknown: false }] }),
        // The first one is written, but its answer never comes.
        "POST /cooking-records": (init) => {
          sent.push(JSON.parse(String(init?.body)));
          view.state.meals = [meal({ version: 4, cooked: { at: NOW, by: null, inMyHistory: true } })];
          left = "100";
          if (sent.length === 1) throw new TypeError("Failed to fetch");
          return json(result(), 201);
        },
        [`DELETE /meals/${M}/cooked`]: () => {
          view.state.meals = [meal({ version: 5 })];
          return json(view.state.meals[0]);
        },
      },
    });
    const panel = await openMeal(user);
    const first = await openRow(user, panel, "Ho cucinato");
    await within(first.content).findByRole("checkbox", { name: /Spaghetti/ });
    await user.click(within(first.content).getByRole("button", { name: "Segna come cucinato" }));
    expect(await within(first.content).findByRole("alert")).toHaveTextContent("non lo registriamo due volte");
    await view.client.invalidateQueries();
    await user.click(await within(panel).findByRole("button", { name: "Segna come non cucinato" }));
    await waitFor(() => expect(first.toggle).toHaveAttribute("aria-expanded", "false"));
    const again = await openRow(user, panel, "Ho cucinato");
    expect(await within(again.content).findByRole("textbox", { name: /Quanto togli di spaghetti/ })).toHaveValue("100");
    await user.click(within(again.content).getByRole("button", { name: "Segna come cucinato" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]!.operationId).not.toBe(sent[0]!.operationId);
    expect(sent[1]!.consumption).toEqual({ pantryId: PANTRY, adjustments: [{ ingredientId: INGREDIENT, quantity: { value: "100", unit: "g" } }] });
  });

  it("opened again after putting the pantry right by hand, it proposes what is there now", async () => {
    const user = userEvent.setup();
    let left = "100";
    const { router } = show({
      handlers: {
        "POST /cooking-records/preview": () => json({ pantryId: PANTRY, pantryName: "Cucina", pantryVersion: 1, items: [{ ingredientId: INGREDIENT, name: "spaghetti", required: { value: "200", unit: "g" }, fromPantry: { value: left, unit: "g" }, presenceUnknown: false }] }),
      },
    });
    const amount = async () => {
      const { content } = await openRow(user, await openMeal(user), "Ho cucinato");
      return within(content).findByRole("textbox", { name: /Quanto togli di spaghetti/ });
    };
    expect(await amount()).toHaveValue("100");
    await act(() => router.navigate("/privacy"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    left = "200";
    await act(() => router.navigate("/calendario"));
    expect(await amount()).toHaveValue("200");
  });

  it("a confirmation refused because the meal was taken back goes with a new id the next time", async () => {
    const user = userEvent.setup();
    const { fetchMock } = show({ handlers: { "POST /cooking-records": () => json({ error: { code: "IDEMPOTENCY_CONFLICT", message: "Riprova." } }, 409) } });
    const panel = await openMeal(user);
    const { content } = await openRow(user, panel, "Ho cucinato");
    await within(content).findByRole("checkbox", { name: /Spaghetti/ });
    const save = within(content).getByRole("button", { name: "Segna come cucinato" });
    await user.click(save);
    await within(content).findByRole("alert");
    await user.click(save);
    await waitFor(() => expect(bodies(fetchMock, "POST", "/cooking-records")).toHaveLength(2));
    const [a, b] = bodies(fetchMock, "POST", "/cooking-records");
    expect(a.operationId).not.toBe(b.operationId);
  });

  it("does not save while the pantry cannot be read: one tries again, or chooses to take nothing", async () => {
    const user = userEvent.setup();
    let broken = true;
    const { fetchMock } = show({
      handlers: {
        "POST /cooking-records/preview": () =>
          broken
            ? json({ error: { code: "VALIDATION_FAILED", message: "Non riusciamo a leggere la dispensa." } }, 422)
            : json({ pantryId: PANTRY, pantryName: "Cucina", pantryVersion: 1, items: [{ ingredientId: INGREDIENT, name: "spaghetti", required: { value: "200", unit: "g" }, fromPantry: { value: "200", unit: "g" }, presenceUnknown: false }] }),
      },
    });
    const panel = await openMeal(user);
    const { toggle, content } = await openRow(user, panel, "Ho cucinato");
    const save = await within(content).findByRole("button", { name: "Segna come cucinato" });
    expect(await within(content).findByRole("alert", {}, LAZY)).toHaveTextContent("Non riusciamo a leggere la dispensa.");
    expect(save).toBeDisabled();
    broken = false;
    await user.click(within(content).getByRole("button", { name: "Ricontrolla la dispensa" }));
    expect(await within(content).findByRole("checkbox", { name: /Spaghetti/ })).toBeChecked();
    expect(save).toBeEnabled();
    expect(bodies(fetchMock, "POST", "/cooking-records")).toHaveLength(0);
    // What is written and not saved is said on the closed row too.
    await user.type(within(content).getByLabelText(/Nota privata/), "meno sale");
    await user.click(toggle);
    expect(within(panel).getByText("«Ho cucinato» è da salvare.")).toBeInTheDocument();
  });

  it("«Non scalare niente» saves the history alone", async () => {
    const user = userEvent.setup();
    const { fetchMock } = show({ handlers: { "POST /cooking-records": () => json(result({}, 0), 201) } });
    const panel = await openMeal(user);
    const { content } = await openRow(user, panel, "Ho cucinato");
    await user.click(await within(content).findByRole("button", { name: /Dispensa/ }));
    await user.click(await screen.findByRole("option", { name: "Non scalare niente" }));
    expect(within(content).queryByRole("checkbox", { name: /Spaghetti/ })).toBeNull();
    await user.click(within(content).getByRole("button", { name: "Segna come cucinato" }));
    expect(await within(panel).findByRole("status")).toHaveTextContent("la dispensa non è cambiata");
    expect(bodies(fetchMock, "POST", "/cooking-records")[0]).toMatchObject({ consumption: null, mealId: M });
  });

  it("cooked by someone else: one's own history without the pantry, and it can be taken back", async () => {
    const user = userEvent.setup();
    const cooked = { at: NOW, by: { name: "Giulia", inHouse: true }, inMyHistory: false };
    const { fetchMock } = show({
      calendar: homeCalendar,
      houses: true,
      path: `/calendario?casa=${HOUSE}`,
      meals: [meal({ houseId: HOUSE, houseName: "Casa Milano", cooked })],
      handlers: {
        "POST /cooking-records": () => json(result({ alreadyCooked: { byMe: false, name: "Giulia" } }, 0), 201),
        [`DELETE /meals/${M}/cooked`]: () => json(meal({ version: 4 })),
      },
    });
    const panel = await openMeal(user);
    expect(panel).toHaveTextContent(/Cucinato da Giulia/);
    const { content } = await openRow(user, panel, "Cucinato");
    expect(within(content).queryByText(/Dispensa di/)).toBeNull();
    await user.click(await within(content).findByRole("button", { name: "Aggiungi al tuo storico" }));
    expect(await within(panel).findByRole("status")).toHaveTextContent("Giulia l'ha già segnato");
    expect(bodies(fetchMock, "POST", "/cooking-records")[0]).toMatchObject({ consumption: null, mealId: M });

    const again = await openRow(user, panel, "Cucinato");
    await user.click(within(again.content).getByRole("button", { name: "Segna come non cucinato" }));
    await waitFor(() => expect(within(panel).getByRole("status")).toHaveTextContent("Se la dispensa non torna, sistemala a mano."));
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE")!;
    expect(String(call[0])).toBe(`/api/v1/meals/${M}/cooked?expectedVersion=3`);
  });

  it("is not there for a meal far from today, a free one, a house's one in «Il mio», or an API of before", async () => {
    const user = userEvent.setup();
    const cases: Partial<Meal>[] = [{ kind: "free", recipe: null }, { readOnly: true, houseId: HOUSE, houseName: "Casa Milano" }, { cooked: undefined, skipped: undefined }, { recipe: { ...meal().recipe!, available: false, unavailable: "gone" } }];
    for (const over of cases) {
      const view = show({ meals: [meal(over)] });
      const panel = await openMeal(user);
      expect(within(panel).queryByRole("button", { name: /^Ho cucinato/ })).toBeNull();
      view.unmount();
    }
    const far = addDays(monday, 14);
    show({ meals: [meal({ date: far })], path: `/calendario?settimana=${far}` });
    expect(within(await openMeal(user)).queryByRole("button", { name: /^Ho cucinato/ })).toBeNull();
  });

  it("a skipped meal says so and can be cooked after all", async () => {
    const user = userEvent.setup();
    const view = show({
      meals: [meal({ skipped: true })],
      handlers: {
        [`DELETE /meals/${M}/skip`]: () => {
          view.state.meals = [meal()];
          return json(meal());
        },
      },
    });
    const tile = await screen.findByRole("button", { name: /^Carbonara.*saltato/ }, LAZY);
    await user.click(tile);
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    const { content } = await openRow(user, panel, "Ho cucinato");
    await user.click(within(content).getByRole("button", { name: "Non era saltato" }));
    await waitFor(() => expect(within(panel).getByRole("status")).toHaveTextContent("di nuovo da cucinare"));
    expect(within(content).queryByText("L'hai segnato come saltato.")).toBeNull();
  });
});

describe("«L'hai cucinato?»", { timeout: 20_000 }, () => {
  const yesterday = addDays(today, -1);
  const toConfirm = [{ mealId: M, date: yesterday, slot: "dinner" as const, title: "Carbonara" }];

  it("«Sì» opens «Ho cucinato» of the meal, also when it is in another week", async () => {
    const user = userEvent.setup();
    const date = addDays(today, -7);
    const { router } = show({ meals: [meal({ date })], toConfirm: [{ ...toConfirm[0]!, date }] });
    const ask = await screen.findByRole("group", { name: "L'hai cucinato?" }, LAZY);
    await user.click(within(ask).getByRole("button", { name: "Sì, ho cucinato Carbonara" }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    const toggle = within(panel).getByRole("button", { name: /^Ho cucinato/ });
    await waitFor(() => expect(toggle).toHaveAttribute("aria-expanded", "true"));
    expect(router.state.location.search).not.toMatch(/pasto|cucinato/);
  });

  it("«No» marks it as skipped and the question goes", async () => {
    const user = userEvent.setup();
    const view = show({
      meals: [],
      toConfirm,
      handlers: {
        [`POST /meals/${M}/skip`]: () => {
          view.state.toConfirm = [];
          return json(meal({ date: yesterday, skipped: true }));
        },
      },
    });
    await user.click(await screen.findByRole("button", { name: "No, Carbonara: saltato" }, LAZY));
    await waitFor(() => expect(screen.queryByRole("group", { name: "L'hai cucinato?" })).toBeNull());
    expect(bodies(view.fetchMock, "POST", `/meals/${M}/skip`)).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 2, name: /–|\d/ })).toHaveFocus();
  });
});

describe("la dispensa del calendario", { timeout: 20_000 }, () => {
  it("is in the settings, only with more than one to choose from", async () => {
    const user = userEvent.setup();
    const view = show();
    await screen.findByRole("button", { name: /^Carbonara/ }, LAZY);
    await waitFor(() => expect(bodies(view.fetchMock, "GET", "/pantries").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /^Impostazioni del calendario/ })).toBeNull();
    view.unmount();

    const { fetchMock } = show({ own: [{ id: PANTRY, name: "Cucina" }, { id: OTHER, name: "Cantina" }], handlers: { [`PATCH /calendars/${CAL}`]: () => json({ ...myCalendar, version: 6, pantry: { ...pantry, id: OTHER, name: "Cantina", houseId: null, houseName: null, chosen: true } }) } });
    await user.click(await screen.findByRole("button", { name: "Impostazioni del calendario" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Impostazioni del calendario" });
    await user.click(within(dialog).getByRole("button", { name: /Quale usa il calendario/ }));
    await user.click(await screen.findByRole("option", { name: "Cantina" }));
    expect(await within(dialog).findByText("Da ora il calendario usa la dispensa «Cantina».")).toBeInTheDocument();
    expect(bodies(fetchMock, "PATCH", `/calendars/${CAL}`)).toEqual([{ expectedVersion: 5, pantryId: OTHER }]);
  });

  it("while it saves the window stays, and a second choice is not sent", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    const { fetchMock } = show({ own: [{ id: PANTRY, name: "Cucina" }, { id: OTHER, name: "Cantina" }], handlers: { [`PATCH /calendars/${CAL}`]: () => answer.promise } });
    await user.click(await screen.findByRole("button", { name: "Impostazioni del calendario" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Impostazioni del calendario" });
    const choose = async () => {
      await user.click(within(dialog).getByRole("button", { name: /Quale usa il calendario/ }));
      await user.click(await screen.findByRole("option", { name: "Cantina" }));
    };
    await choose();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Chiudi" })).toBeDisabled());
    await choose();
    expect(bodies(fetchMock, "PATCH", `/calendars/${CAL}`)).toHaveLength(1);
    answer.resolve(await json({ ...myCalendar, version: 6 }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Chiudi" })).toBeEnabled());
  });

  it("says that the one it used was of a house one left, and asks for another", async () => {
    const user = userEvent.setup();
    const { fetchMock } = show({ calendar: { ...myCalendar, pantry: null, pantryNotice: "left_house" }, handlers: { [`PATCH /calendars/${CAL}`]: () => apiError(409, "VERSION_CONFLICT", "Il calendario è appena cambiato.") } });
    const notice = await screen.findByRole("group", { name: /una casa in cui non sei più/ }, LAZY);
    await user.click(within(notice).getByRole("button", { name: /Dispensa/ }));
    await user.click(await screen.findByRole("option", { name: "Cucina" }));
    expect(await screen.findByText(/^Il calendario è appena cambiato/)).toBeInTheDocument();
    expect(bodies(fetchMock, "PATCH", `/calendars/${CAL}`)).toEqual([{ expectedVersion: 5, pantryId: PANTRY }]);
  });

  it("stays on screen when the houses cannot be read", async () => {
    const { fetchMock } = show({ handlers: { "GET /houses": () => apiError(500, "INTERNAL", "Errore.") } });
    await screen.findByRole("button", { name: /^Carbonara/ }, LAZY);
    await waitFor(() => expect(bodies(fetchMock, "GET", "/pantries").length).toBeGreaterThan(0));
    const asked = bodies(fetchMock, "GET", "/houses").length;
    await new Promise((r) => setTimeout(r, 300));
    // Read again by each part of the page that needs them, but the page doesn't start over each time.
    expect(bodies(fetchMock, "GET", "/houses").length - asked).toBeLessThanOrEqual(1);
    expect(screen.getByRole("button", { name: /^Carbonara/ })).toBeInTheDocument();
  });
});

it("tells whose confirmation counted and what left the pantry", () => {
  expect(cookedText(result({ alreadyCooked: { byMe: true, name: null } }))).toBe("L'avevi già segnato: la dispensa è già aggiornata.");
  expect(cookedText(result({ alreadyCooked: { byMe: false, name: null } }))).toMatch(/^Qualcun altro l'ha già segnato/);
  expect(cookedText(result({}, 0))).toMatch(/la dispensa non è cambiata/);
});
