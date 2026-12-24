import type { CalendarDays, Meal } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, weekdayIndex, zonedDate } from "@boh/domain";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { addTo, openRow, regionOf } from "./test-rows.ts";

const CAL = "11111111-1111-4111-8111-111111111111";
const RECIPE = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-19T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = (kind: "account" | "guest" = "account") => ({
  principalId: "99999999-9999-4999-8999-999999999999",
  kind,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: kind === "account" ? { provider: "pocketid", email: null } : null,
  preferences: { locale: "it-IT", theme: "system", version: 0 },
});

const today = zonedDate(new Date());
const monday = mondayOf(today);

const meal = (id: string, over: Partial<Meal> = {}): Meal => ({
  id,
  calendarId: CAL,
  date: monday,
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
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function daysFor(url: string, meals: Meal[]): CalendarDays {
  const q = new URL(url, "http://x").searchParams;
  const from = q.get("from")!;
  const to = q.get("to")!;
  return {
    calendar: { id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
    from,
    to,
    today,
    writableFrom: addDays(today, -14),
    writableTo: addDays(today, 180),
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date), tableSize: null })),
    unreadComments: null,
    leftUndecided: [],
  };
}

function renderCalendar(meals: Meal[] = [], handlers: Record<string, Parameters<typeof stubApi>[0][string]> = {}, kind: "account" | "guest" = "account", path = "/calendario") {
  let current = meals;
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me(kind)),
    "GET /calendars": () => json({ items: [{ id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => json(daysFor(url, current)),
    "GET /recipes": () => json({ items: [{ id: RECIPE, slug: "carbonara", title: "Carbonara", isOwn: false }], nextCursor: null }),
    ...handlers,
  });
  const utils = renderRoutes(routes, path);
  return { ...utils, fetchMock, setMeals: (m: Meal[]) => (current = m) };
}

const callsTo = (fetchMock: ReturnType<typeof stubApi>, method: string, path: string) =>
  fetchMock.mock.calls.filter(([url, init]) => (init?.method ?? "GET") === method && String(url).replace(/\?.*$/, "") === `/api/v1${path}`);

/** Phone (the default here) or desktop: jsdom answers media queries for a 1024 px window. */
function screenWidth(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: wide && query.includes("min-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  screenWidth(false);
});
afterEach(() => vi.unstubAllGlobals());

describe("«Boh, calendario»", { timeout: 20_000 }, () => {
  it("asks a guest to sign in instead of reading a calendar", async () => {
    const { fetchMock } = renderCalendar([], {}, "guest");
    expect(await screen.findByText("Il calendario è per chi ha un account", undefined, LAZY)).toBeInTheDocument();
    expect(callsTo(fetchMock, "GET", "/calendars")).toHaveLength(0);
  });

  it("shows this week day by day, with one «Aggiungi» each, and the meals with their people", async () => {
    renderCalendar([meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { note: "con l'insalata" }), meal("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { date: addDays(monday, 2), slot: "dessert", kind: "free", title: "panettone", recipe: null, servings: null })]);
    expect(await screen.findByRole("heading", { level: 1, name: "Boh, calendario" }, LAZY)).toBeInTheDocument();
    const days = await screen.findAllByRole("region");
    expect(days).toHaveLength(7);
    const first = days[0]!;
    expect(within(first).getByText("Cena")).toBeInTheDocument();
    expect(within(first).getByRole("button", { name: "Carbonara, 2 porzioni, ha una nota" })).toHaveTextContent("2 porzioni");
    // Only the places with a meal have their name, and a day has one «Aggiungi» for all of them.
    expect(within(first).queryByText("Pranzo")).toBeNull();
    expect(within(days[6]!).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([`Aggiungi a domenica ${Number(addDays(monday, 6).slice(8))}`]);
    expect(screen.queryByRole("button", { name: /^Mostra / })).toBeNull();
    expect(within(days[2]!).getByRole("button", { name: "panettone, non nella spesa" })).toHaveTextContent("Non nella spesa");
    // No Unicode arrows on the week buttons.
    for (const name of ["Settimana prima", "Settimana dopo"]) expect(screen.getByRole("button", { name }).textContent).not.toMatch(/[←→]/);
  });

  it("adds a free meal with a key, and closes the panel", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    const keys: Array<string | null> = [];
    const { setMeals } = renderCalendar([], {
      [`POST /calendars/${CAL}/meals`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { date: string; slot: "lunch"; text: string };
        bodies.push(body);
        keys.push(new Headers(init?.headers).get("idempotency-key"));
        const created = meal("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { date: body.date, slot: body.slot, kind: "free", title: body.text, recipe: null, servings: null });
        setMeals([created]);
        return json(created, 201);
      },
    });
    const first = await regionOf(today);
    const addButton = within(first).getByRole("button", { name: /^Aggiungi a / });
    await user.click(addButton);
    const panel = await screen.findByRole("dialog", { name: /^Aggiungi a / });
    // All the places, on the first empty one of those a week shows; what is written stays when it changes.
    const places = within(panel).getByRole("radiogroup", { name: "Pasto" });
    expect(within(places).getAllByRole("radio").map((r) => (r as HTMLInputElement).labels![0]!.textContent)).toEqual(["Colazione", "Pranzo", "Merenda", "Cena", "Dolce"]);
    expect(within(places).getByRole("radio", { name: "Pranzo" })).toBeChecked();
    await user.type(within(panel).getByLabelText("Cosa mangiate"), "pizza fuori");
    await user.click(within(places).getByRole("radio", { name: "Dolce" }));
    await user.click(within(places).getByRole("radio", { name: "Pranzo" }));
    await user.click(within(panel).getByRole("button", { name: "Aggiungi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bodies).toEqual([{ date: today, slot: "lunch", kind: "free", text: "pizza fuori" }]);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    await within(first).findByRole("button", { name: /pizza fuori/ });
    expect(addButton).toHaveFocus();
    // Lunch is taken: the next one goes to dinner, unless one says otherwise.
    await user.click(addButton);
    expect(within(await screen.findByRole("dialog")).getByRole("radio", { name: "Cena" })).toBeChecked();
  });

  it("puts a recipe with the people of the search context", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("bohfame.context", JSON.stringify({ people: 4 }));
    const bodies: unknown[] = [];
    renderCalendar([], {
      [`POST /calendars/${CAL}/meals`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return json(meal("dddddddd-dddd-4ddd-8ddd-dddddddddddd", { servings: 4 }), 201);
      },
    });
    const first = await regionOf(today);
    const panel = await addTo(user, first, "Cena");
    await user.click(await within(panel).findByRole("button", { name: "Carbonara" }));
    expect(within(panel).getByLabelText("Persone")).toHaveValue("4");
    await user.click(within(panel).getByRole("button", { name: "Metti in calendario" }));
    await waitFor(() => expect(bodies).toEqual([{ date: today, slot: "dinner", kind: "recipe", recipeId: RECIPE, servings: 4 }]));
  });

  it("saves people and note with the meal's version, and says so when someone changed it first", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    const id = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const { setMeals } = renderCalendar([meal(id, { version: 3 })], {
      [`PATCH /meals/${id}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        const saved = meal(id, { version: 4, note: "doppia dose" });
        if (bodies.length === 1) setMeals([saved]);
        return bodies.length === 1 ? json(saved) : apiError(409, "VERSION_CONFLICT", "Questo pasto è appena cambiato.");
      },
    });
    await user.click(await screen.findByRole("button", { name: /Carbonara/ }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    // The title is the way to the recipe.
    expect(within(panel).getByRole("link", { name: "Carbonara" })).toHaveAttribute("href", `/ricette/${RECIPE}/carbonara`);
    const edit = await openRow(user, panel, "Modifica");
    // «Salva» is there only when there is something to save.
    expect(within(panel).queryByRole("button", { name: "Salva" })).toBeNull();
    await user.type(within(edit.content).getByLabelText("Nota"), "doppia dose");
    await user.click(within(edit.content).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(bodies[0]).toEqual({ expectedVersion: 3, note: "doppia dose" }));
    expect(await within(panel).findByRole("status")).toHaveTextContent("Salvato.");
    // Gone with nothing left to save: the focus is on its row, not on the page.
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Salva" })).toBeNull());
    expect(edit.toggle).toHaveFocus();

    // A personal meal has nobody at the table: its row is about the portions.
    const portions = await openRow(user, panel, "Porzioni");
    await user.click(within(portions.content).getByRole("button", { name: "Porzioni: più" }));
    await user.click(within(portions.content).getByRole("button", { name: "Salva" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("appena cambiato");
  });

  it("deletes with «Annulla», which brings the meal back", async () => {
    const user = userEvent.setup();
    const id = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const carbonara = meal(id, { version: 1 });
    const { fetchMock, setMeals } = renderCalendar([carbonara], {
      [`DELETE /meals/${id}`]: () => {
        setMeals([]);
        return new Response(null, { status: 204 });
      },
      [`POST /meals/${id}/restore`]: () => {
        setMeals([{ ...carbonara, version: 3 }]);
        return json({ ...carbonara, version: 3 });
      },
    });
    await user.click(await screen.findByRole("button", { name: /Carbonara/ }, LAZY));
    // At the bottom of the panel, without opening «Modifica».
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Elimina il pasto" }));
    expect(String(callsTo(fetchMock, "DELETE", `/meals/${id}`)[0]![0])).toContain("expectedVersion=1");
    expect(await screen.findByText("Hai eliminato «Carbonara».")).toBeInTheDocument();
    // The button that had focus is gone: focus goes to «Annulla», which lasts 10 seconds.
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla" })).toHaveFocus());
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Carbonara/ })).toBeNull());
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    expect(await screen.findByRole("button", { name: /^Carbonara/ })).toBeInTheDocument();
    expect(callsTo(fetchMock, "POST", `/meals/${id}/restore`)).toHaveLength(1);
  });

  it("reorders a place with «Prima», keeping a note that is being typed", async () => {
    const user = userEvent.setup();
    const first = meal("cccccccc-0000-4000-8000-000000000001", { title: "Gricia", version: 1 });
    const second = meal("cccccccc-0000-4000-8000-000000000002", { position: 1, version: 4 });
    const bodies: unknown[] = [];
    const { setMeals } = renderCalendar([first, second], {
      [`PATCH /meals/${second.id}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        setMeals([{ ...first, position: 1 }, { ...second, position: 0, version: 5 }]);
        return json({ ...second, position: 0, version: 5 });
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Carbonara/ }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await openRow(user, panel, "Modifica");
    expect(within(panel).getByRole("button", { name: "Dopo" })).toHaveAttribute("aria-disabled", "true");
    await user.type(within(panel).getByLabelText("Nota"), "scongela");
    await user.click(within(panel).getByRole("button", { name: "Prima" }));
    await waitFor(() => expect(bodies).toEqual([{ expectedVersion: 4, position: 0 }]));
    expect(await within(panel).findByRole("status")).toHaveTextContent("Spostato prima.");
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Prima" })).toHaveAttribute("aria-disabled", "true"));
    expect(within(panel).getByRole("button", { name: "Prima" })).toHaveFocus();
    expect(within(panel).getByLabelText("Nota")).toHaveValue("scongela");
  });

  it("closes the panel when its meal leaves the week, and says so on the page", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const id = "dddddddd-0000-4000-8000-000000000001";
    const { setMeals } = renderCalendar([meal(id)], {
      [`PATCH /meals/${id}`]: () => {
        // Moved to another week meanwhile (another tab): the week on screen no longer has it.
        setMeals([]);
        return json(meal(id, { version: 1, servings: 3 }));
      },
    });
    await user.click(await screen.findByRole("button", { name: /^Carbonara/ }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await openRow(user, panel, "Porzioni");
    await user.click(within(panel).getByRole("button", { name: "Porzioni: più" }));
    await user.click(within(panel).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status")).toHaveTextContent("Salvato.");
    expect(screen.getByRole("heading", { level: 2, name: /–/ })).toHaveFocus();
  });

  it("swaps two meals: «Scambia con un altro pasto», then the other one", async () => {
    const user = userEvent.setup();
    const a = meal("aaaaaaaa-0000-4000-8000-000000000001", { version: 2 });
    const b = meal("aaaaaaaa-0000-4000-8000-000000000002", { date: addDays(monday, 1), slot: "lunch", title: "Gricia", version: 5 });
    const bodies: unknown[] = [];
    renderCalendar([a, b], {
      "POST /meals/swap": (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return json({ first: a, second: b });
      },
    });
    await user.click(await screen.findByRole("button", { name: /Carbonara/ }, LAZY));
    await user.click(within((await openRow(user, await screen.findByRole("dialog"), "Modifica")).content).getByRole("button", { name: "Scambia con un altro pasto" }));
    expect(screen.getByText("Scegli il pasto da scambiare con «Carbonara».")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Gricia/ }));
    await waitFor(() => expect(bodies).toEqual([{ first: { id: a.id, expectedVersion: 2 }, second: { id: b.id, expectedVersion: 5 } }]));
    expect(await screen.findByText(/si sono scambiati di posto/)).toBeInTheDocument();
  });

  it("shows a grid on desktop, with the meal in a drawer over it", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const next = addDays(monday, 7);
    renderCalendar([meal("abababab-abab-4bab-8bab-abababababab", { date: next })], {}, "account", `/calendario?settimana=${next}`);
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    expect(within(grid).getAllByRole("columnheader")).toHaveLength(8);
    // Every place has its row; those that were hidden are closed (owner's choice, 24/12/2026).
    expect(within(grid).getAllByRole("rowheader").map((h) => h.textContent)).toEqual(["Colazione", "Pranzo", "Merenda", "Cena", "Dolce"]);
    expect(within(grid).getAllByRole("button", { expanded: true }).map((b) => b.textContent)).toEqual(["Pranzo", "Cena"]);
    await user.click(within(grid).getByRole("button", { name: /Carbonara/ }));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveFocus();
    // The same meal as in the day, without the photo.
    expect(within(panel).getByRole("button", { name: /^Modifica, / })).toHaveAttribute("aria-expanded", "false");
    expect(within(panel).queryByRole("button", { name: "Sposta" })).toBeNull();
    expect(within(panel).queryByRole("img")).toBeNull();
    // Tab stays in it, both ways; the last thing in it is «Elimina il pasto», after «Aggiungi un altro pasto».
    await user.tab({ shift: true });
    expect(within(panel).getByRole("button", { name: "Elimina il pasto" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(within(panel).getByRole("button", { name: /^Aggiungi un altro pasto/ })).toHaveFocus();
    await user.tab();
    await user.tab();
    expect(within(panel).getByRole("button", { name: "Chiudi" })).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(grid).getByRole("button", { name: /Carbonara/ })).toHaveFocus();
  });

  it("a press outside the drawer closes it, and the focus goes back to the tile", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    renderCalendar([meal("abababab-abab-4bab-8bab-abababababab")]);
    const tile = await screen.findByRole("button", { name: /^Carbonara/ }, LAZY);
    await user.click(tile);
    const drawer = await screen.findByRole("dialog", { name: /^Cena,/ });
    expect(drawer).toHaveAttribute("aria-modal", "true");
    await user.click(drawer.previousElementSibling!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tile).toHaveFocus();
  });

  it("adds a second meal from the panel of the first, or from the «+» under it", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const next = addDays(monday, 7);
    const title = "Pasta al forno con le melanzane fritte, il pomodoro fresco e la ricotta salata";
    const bodies: unknown[] = [];
    const first = meal("aaaaaaaa-0000-4000-8000-000000000001", { date: next, title });
    const { setMeals } = renderCalendar(
      [first],
      {
        [`POST /calendars/${CAL}/meals`]: (init) => {
          bodies.push(JSON.parse(String(init?.body)));
          const second = meal("aaaaaaaa-0000-4000-8000-000000000002", { date: next, kind: "free", title: "insalata", recipe: null, servings: null, position: 1 });
          setMeals([first, second, meal("aaaaaaaa-0000-4000-8000-000000000003", { date: next, title: "Gricia", position: 2 })]);
          return json(second, 201);
        },
      },
      "account",
      `/calendario?settimana=${next}`,
    );
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    // However long, and cut on screen, the title is whole in the name.
    const tile = within(grid).getByRole("button", { name: `${title}, 2 porzioni` });
    const cell = tile.closest<HTMLElement>("[role=cell]")!;
    expect(within(cell).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([tile.getAttribute("aria-label"), `Aggiungi cena, lunedì ${Number(next.slice(8))}`]);
    await user.click(tile);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Aggiungi un altro pasto a cena" }));
    const form = await screen.findByRole("dialog", { name: /^Aggiungi a cena, lunedì/ });
    // The place was chosen already.
    expect(within(form).queryByRole("radiogroup")).toBeNull();
    await user.type(within(form).getByLabelText("Cosa mangiate"), "insalata");
    await user.click(within(form).getByRole("button", { name: "Aggiungi" }));
    await waitFor(() => expect(bodies).toEqual([{ date: next, slot: "dinner", kind: "free", text: "insalata" }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(tile).toHaveFocus();
    // Three there now: no room for another, nor its «+».
    await waitFor(() => expect(within(cell).queryByRole("button", { name: /^Aggiungi / })).toBeNull());
    await user.click(await within(grid).findByRole("button", { name: /^insalata/ }));
    expect(within(await screen.findByRole("dialog")).queryByRole("button", { name: /^Aggiungi un altro/ })).toBeNull();
  });

  it("says the note, the comments and the list of a tile in its name, as icons on it", async () => {
    renderCalendar([meal("abababab-abab-4bab-8bab-abababababab", { note: "con l'insalata", comments: { count: 2, unread: 0, unreadWritten: 0, open: true, last: null } })]);
    const tile = await screen.findByRole("button", { name: "Carbonara, 2 porzioni, ha una nota, 2 commenti" }, LAZY);
    expect(within(tile).getByTitle("Ha una nota")).toBeInTheDocument();
    expect(within(tile).getByTitle("2 commenti")).toHaveTextContent(/^2$/);
    expect(within(tile).queryByText("nota")).toBeNull();
  });

  it("shows the photo a recipe has, a still drawing where there is none, and no word on the places with room", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const next = addDays(monday, 7);
    const recipe = { ...meal("x").recipe!, imageUrl: "https://example.test/recipe.jpg", imageAlt: "Pasta" };
    renderCalendar(
      [
        meal("a", { date: next, recipe }),
        meal("b", { date: next, position: 1, title: "Non condivisa", recipe: { ...recipe, available: false, unavailable: "not_shared" } }),
        meal("c", { date: next, slot: "lunch", kind: "free", title: "pizza fuori", recipe: null, servings: null }),
      ],
      {},
      "account",
      `/calendario?settimana=${next}`,
    );
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    const tile = (name: RegExp) => within(grid).getByRole("button", { name });
    const photo = tile(/^Carbonara/).querySelector("img")!;
    // The title is next to it: the photo adds nothing to its name.
    for (const [name, value] of Object.entries({ src: recipe.imageUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })) expect(photo).toHaveAttribute(name, value);
    // Every dish has a picture (owner's choice, 24/12/2026): the drawing of its category, still, where there is no photo.
    for (const name of [/^Non condivisa/, /^pizza fuori/]) {
      expect(tile(name).querySelector("img")).toBeNull();
      expect(tile(name).querySelector("[data-still] svg")).not.toBeNull();
    }
    // A photo that does not load leaves its place to the drawing.
    fireEvent.error(photo);
    await waitFor(() => expect(tile(/^Carbonara/).querySelector("img")).toBeNull());
    expect(tile(/^Carbonara/).querySelector("[data-still] svg")).not.toBeNull();
    // Fourteen open places, all with room: a «+» in each, under the meals if any, named in full and never written.
    const plus = within(grid).getAllByRole("button", { name: /^Aggiungi / });
    expect(plus).toHaveLength(14);
    expect(plus.map((b) => b.textContent).join("")).toBe("");
    expect(plus[0]).toHaveAccessibleName(`Aggiungi pranzo, lunedì ${Number(next.slice(8))}`);
    // A closed place opens by its name, and the device remembers it.
    await user.click(within(grid).getByRole("button", { name: "Colazione" }));
    expect(within(grid).getByRole("button", { name: "Colazione" })).toHaveAttribute("aria-expanded", "true");
    expect(within(grid).getAllByRole("button", { name: /^Aggiungi / })).toHaveLength(21);
    expect(JSON.parse(window.localStorage.getItem("boh:settimana-pasti")!)).toEqual({ breakfast: true });
  });

  it("closes a place: a small picture for each dish, which opens its meal", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const next = addDays(monday, 7);
    renderCalendar(
      [meal("a", { date: next }), meal("b", { date: next, position: 1, title: "Gricia" })],
      {},
      "account",
      `/calendario?settimana=${next}`,
    );
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    await user.click(within(grid).getByRole("button", { name: "Cena" }));
    expect(within(grid).getByRole("button", { name: "Cena" })).toHaveAttribute("aria-expanded", "false");
    const row = within(grid).getAllByRole("row").find((r) => within(r).queryByRole("rowheader", { name: "Cena" }))!;
    // No «+» in a closed place; each dish is still there by its whole name.
    expect(within(row).queryByRole("button", { name: /^Aggiungi / })).toBeNull();
    expect(within(row).getAllByRole("listitem")).toHaveLength(2);
    // Each small picture has its drawing when the recipe has no photo, never an empty box.
    expect(row.querySelectorAll("button [data-still] svg")).toHaveLength(2);
    await user.click(within(row).getByRole("button", { name: /^Gricia, 2 porzioni/ }));
    expect(await screen.findByRole("dialog", { name: /^Cena,/ })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("boh:settimana-pasti")!)).toEqual({ dinner: false });
  });

  it("has no «+» on the days gone by, and says where to add to them", async () => {
    screenWidth(true);
    renderCalendar([], {}, "account", `/calendario?settimana=${addDays(monday, -7)}`);
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    expect(within(grid).queryByRole("button", { name: /^Aggiungi / })).toBeNull();
    expect(within(grid).getAllByRole("link")).toHaveLength(7);
    expect(screen.getByText(/È una settimana passata/)).toBeInTheDocument();
  });

  it("says where to add to the days gone by, also when only some of the week are", async () => {
    screenWidth(true);
    const sunday = addDays(monday, 6);
    renderCalendar([], { [`GET /calendars/${CAL}/days`]: (_init, url) => json({ ...daysFor(url, []), today: sunday }) });
    expect(await screen.findByText("Per aggiungere un pasto a un giorno passato, apri quel giorno.", undefined, LAZY)).toBeInTheDocument();
  });

  it("says nothing about days gone by in a week to come", async () => {
    renderCalendar([], {}, "account", `/calendario?settimana=${addDays(monday, 7)}`);
    await screen.findByText("Nessun pasto in questa settimana", undefined, LAZY);
    expect(screen.queryByText(/giorno passato/)).toBeNull();
    expect(screen.getByText("I tuoi pasti: li vedi solo tu.")).toBeInTheDocument();
  });

  it("marks today in the headers, which are links as a whole", async () => {
    screenWidth(true);
    renderCalendar();
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    const current = within(grid).getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "date");
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(String(Number(today.slice(8))));
  });

  it("moves to the next week through the address", async () => {
    const user = userEvent.setup();
    const { router, fetchMock } = renderCalendar();
    await user.click(await screen.findByRole("button", { name: "Settimana dopo" }, LAZY));
    await waitFor(() => expect(router.state.location.search).toBe(`?settimana=${addDays(monday, 7)}`));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes(`from=${addDays(monday, 7)}`))).toBe(true));
    await user.click(screen.getByRole("button", { name: "Oggi" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    // It is only there from elsewhere; the date it brought has the focus.
    expect(screen.queryByRole("button", { name: "Oggi" })).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
  });
});

describe("vista Giorno", { timeout: 20_000 }, () => {
  it("opens from a weekday link, asks only that date and preserves browser history", async () => {
    const user = userEvent.setup();
    const { router, fetchMock } = renderCalendar([meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")]);
    const strip = await screen.findByRole("navigation", { name: "Giorni della settimana" }, LAZY);
    await user.click(within(strip).getAllByRole("link")[0]!);
    expect(await screen.findByRole("article", { name: "Carbonara" })).toBeInTheDocument();
    expect(router.state.location.search).toContain(`data=${monday}`);
    expect(router.state.location.search).toContain("vista=giorno");
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(`from=${monday}&to=${monday}`))).toBe(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Closed at the start, and nobody's table in one's own calendar.
    expect(within(screen.getByRole("article")).getAllByRole("button", { expanded: false }).map((b) => b.getAttribute("aria-label"))).toEqual(["Porzioni, 2 porzioni", "Modifica, nota, piatto, giorno"]);
    expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Giorno dopo" }));
    await waitFor(() => expect(router.state.location.search).toContain(`data=${addDays(monday, 1)}`));
    await router.navigate(-1);
    await waitFor(() => expect(router.state.location.search).toContain(`data=${monday}`));
    const views = within(screen.getByRole("group", { name: "Vista del calendario" }));
    expect(views.getByRole("button", { name: "Giorno" })).toHaveAttribute("aria-pressed", "true");
    // The one already chosen adds nothing to the history.
    const here = router.state.location.key;
    await user.click(views.getByRole("button", { name: "Giorno" }));
    expect(router.state.location.key).toBe(here);
    await user.click(views.getByRole("button", { name: "Settimana" }));
    expect(router.state.location.search).not.toContain("vista");
    expect(router.state.location.search).toContain(`settimana=${monday}`);
  });

  it("comes back to a day with its rows closed: the note is read once, in the head", async () => {
    const user = userEvent.setup();
    const { router } = renderCalendar([meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { note: "prenotare alle 20" })], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    await openRow(user, await screen.findByRole("article", { name: "Carbonara" }, LAZY), "Modifica");
    await user.click(screen.getByRole("button", { name: "Giorno dopo" }));
    await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
    await act(() => router.navigate(-1));
    const card = await screen.findByRole("article", { name: "Carbonara" });
    expect(within(card).getByText("prenotare alle 20", { selector: "p" })).toBeVisible();
    expect(within(card).getByRole("button", { name: /^Modifica/ })).toHaveAttribute("aria-expanded", "false");
    expect(within(card).getByLabelText("Nota")).not.toBeVisible();
  });

  it("goes back to today from another day only", async () => {
    const user = userEvent.setup();
    const { router } = renderCalendar([], {}, "account", `/calendario?vista=giorno&data=${addDays(today, 1)}`);
    await user.click(await screen.findByRole("button", { name: "Oggi" }, LAZY));
    await waitFor(() => expect(router.state.location.search).toContain(`data=${today}`));
    expect(screen.queryByRole("button", { name: "Oggi" })).toBeNull();
  });

  it("on desktop opens from the header of the grid, with no second row of days", async () => {
    screenWidth(true);
    const user = userEvent.setup();
    const { router } = renderCalendar();
    const grid = await screen.findByRole("table", { name: "Pasti della settimana" }, LAZY);
    expect(screen.queryByRole("navigation", { name: "Giorni della settimana" })).toBeNull();
    const days = within(grid).getAllByRole("link", { name: /^Apri / });
    expect(days).toHaveLength(7);
    await user.click(days[1]!);
    await waitFor(() => expect(router.state.location.search).toContain(`data=${addDays(monday, 1)}`));
    expect(router.state.location.search).toContain("vista=giorno");
  });

  it("uses only this day's optional slots and opens the remaining empty slots", async () => {
    const user = userEvent.setup();
    renderCalendar([meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { slot: "dessert" }), meal("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { date: addDays(monday, 1), slot: "breakfast" })], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    await screen.findByRole("article", { name: "Carbonara" }, LAZY);
    expect(screen.getByRole("region", { name: "Dolce" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Colazione" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Aggiungi pranzo" })).toBeInTheDocument();
    // The hidden ones by name; shown, they are in the order of the day, and go away the same way.
    await user.click(screen.getByRole("button", { name: "Mostra colazione e merenda" }));
    expect(screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")).filter(Boolean)).toEqual(["Colazione", "Pranzo", "Merenda", "Cena", "Dolce"]);
    await user.click(screen.getByRole("button", { name: "Nascondi colazione e merenda" }));
    expect(screen.queryByRole("region", { name: "Colazione" })).toBeNull();
  });

  it.each(["2026-02-30", "bad", "0001-01-01", "10000-01-01"])("falls back to the week for invalid date %s", async (date) => {
    const { router } = renderCalendar([], {}, "account", `/calendario?vista=giorno&data=${date}`);
    await screen.findByRole("navigation", { name: "Giorni della settimana" }, LAZY);
    await waitFor(() => expect(router.state.location.search).not.toContain("vista"));
    expect(screen.getByRole("button", { name: "Settimana" })).toHaveAttribute("aria-pressed", "true");
  });

  it("loads a permitted source URL directly, hides unavailable images, and leaves free meals compact", async () => {
    const recipe = { ...meal("x").recipe!, imageUrl: "https://example.test/recipe.jpg", imageAlt: "Pasta", categories: ["primi" as const] };
    renderCalendar([
      meal("a", { recipe }),
      meal("b", { title: "Non condivisa", position: 1, recipe: { ...recipe, available: false, unavailable: "not_shared" } }),
      meal("c", { title: "pizza fuori", kind: "free", recipe: null, servings: null, position: 2 }),
    ], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    const photo = await screen.findByRole("img", { name: "Pasta" }, LAZY);
    expect(photo).toHaveAttribute("src", recipe.imageUrl);
    expect(photo).toHaveAttribute("loading", "lazy");
    expect(photo).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(within(screen.getByRole("article", { name: "Non condivisa" })).queryByRole("img")).not.toBeInTheDocument();
    // Neither a photo nor a drawing in its place.
    for (const name of ["Non condivisa", "pizza fuori"]) expect(screen.getByRole("article", { name }).querySelector("svg:not(.lucide)")).toBeNull();
  });

  it("keeps what one is writing when a row closes and when the meals are read again", async () => {
    const user = userEvent.setup();
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const { setMeals, client } = renderCalendar([meal(id)], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    const card = await screen.findByRole("article", { name: "Carbonara" }, LAZY);
    const edit = await openRow(user, card, "Modifica");
    await user.type(within(edit.content).getByLabelText("Nota"), "scongela");
    await user.click(edit.toggle);
    expect(edit.content).not.toBeVisible();
    // Closed, the row says there is something to save.
    expect(edit.toggle).toHaveAccessibleName("Modifica, da salvare");
    setMeals([meal(id, { version: 7, servings: 5 })]);
    await act(() => client.invalidateQueries());
    expect(await within(card).findByText("5 porzioni", { selector: "p" })).toBeInTheDocument();
    await user.click(edit.toggle);
    expect(within(edit.content).getByLabelText("Nota")).toHaveValue("scongela");
    expect(within(edit.content).getByRole("button", { name: "Salva" })).toBeEnabled();
  });

  it("a day chosen and not moved to yet is said on the closed row", async () => {
    const user = userEvent.setup();
    renderCalendar([meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    const { toggle, content } = await openRow(user, await screen.findByRole("article", { name: "Carbonara" }, LAZY), "Modifica");
    await user.click(within(content).getByRole("button", { name: "Sposta in un altro giorno" }));
    expect(toggle).toHaveAccessibleName("Modifica, nota, piatto, giorno");
    await user.click(within(content).getAllByRole("spinbutton")[0]!);
    await user.keyboard("{ArrowDown}");
    expect(toggle).toHaveAccessibleName("Modifica, da salvare");
    await user.click(within(content).getByRole("button", { name: "Lascia stare" }));
    expect(toggle).toHaveAccessibleName("Modifica, nota, piatto, giorno");
  });

  it("the third dish takes «Aggiungi» away with it: the focus goes to its card", async () => {
    const user = userEvent.setup();
    const two = [meal("aaaaaaaa-0000-4000-8000-000000000001"), meal("aaaaaaaa-0000-4000-8000-000000000002", { title: "Gricia", position: 1 })];
    const { setMeals } = renderCalendar(two, {
      [`POST /calendars/${CAL}/meals`]: () => {
        const third = meal("aaaaaaaa-0000-4000-8000-000000000003", { kind: "free", title: "pizza fuori", recipe: null, servings: null, position: 2 });
        setMeals([...two, third]);
        return json(third, 201);
      },
    }, "account", `/calendario?vista=giorno&data=${monday}`);
    await user.click(await screen.findByRole("button", { name: "Aggiungi cena" }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Aggiungi a cena/ });
    await user.type(within(panel).getByLabelText("Cosa mangiate"), "pizza fuori");
    await user.click(within(panel).getByRole("button", { name: "Aggiungi" }));
    const card = await screen.findByRole("article", { name: "pizza fuori" });
    await waitFor(() => expect(card).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Aggiungi cena" })).toBeNull();
  });

  it("opens one form at a time in «Modifica», and gives the focus back to its word", async () => {
    const user = userEvent.setup();
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    renderCalendar([meal(id)], {}, "account", `/calendario?vista=giorno&data=${monday}`);
    const card = await screen.findByRole("article", { name: "Carbonara" }, LAZY);
    const { content } = await openRow(user, card, "Modifica");
    await user.click(within(content).getByRole("button", { name: "Copia in un altro giorno" }));
    // The form takes the place of the buttons, under its own title: one at a time.
    expect(within(content).getByRole("button", { name: "Copia qui" })).toBeInTheDocument();
    expect(within(content).getByRole("group", { name: "Copia" })).toBeInTheDocument();
    expect(within(content).queryByRole("button", { name: "Sposta in un altro giorno" })).toBeNull();
    await user.click(within(content).getByRole("button", { name: "Lascia stare" }));
    expect(within(content).queryByRole("button", { name: "Copia qui" })).toBeNull();
    expect(within(content).getByRole("button", { name: "Copia in un altro giorno" })).toHaveFocus();
    await user.click(within(content).getByRole("button", { name: "Sposta in un altro giorno" }));
    expect(within(content).getByRole("button", { name: "Sposta qui" })).toBeDisabled();
    await user.click(within(content).getByRole("button", { name: "Lascia stare" }));
    expect(within(content).queryByRole("button", { name: "Sposta qui" })).toBeNull();
    expect(within(content).getByRole("button", { name: "Sposta in un altro giorno" })).toHaveFocus();
  });
});

describe("the panel over the week", { timeout: 20_000 }, () => {
  const A = "aaaaaaaa-0000-4000-8000-000000000001";
  const B = "aaaaaaaa-0000-4000-8000-000000000002";
  const user = () => userEvent.setup();
  const free = (id: string, title: string, over: Partial<Meal> = {}) => meal(id, { date: today, kind: "free", title, recipe: null, servings: null, ...over });
  const openTile = async (u: ReturnType<typeof user>, name: RegExp) => {
    await u.click(await screen.findByRole("button", { name }, LAZY));
    return screen.findByRole("dialog");
  };
  const escape = async (u: ReturnType<typeof user>) => {
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  };
  const noteOf = async (u: ReturnType<typeof user>, panel: HTMLElement) => within((await openRow(u, panel, "Modifica")).content).getByLabelText("Nota");

  it("keeps Tab inside also when the place is full: «Elimina il pasto» comes right after the closed rows", async () => {
    const u = user();
    // A full place: no «Aggiungi un altro pasto» after the rows.
    renderCalendar([free(A, "Gricia"), free(B, "insalata", { position: 1 }), free("aaaaaaaa-0000-4000-8000-000000000003", "torta", { position: 2 })]);
    const panel = await openTile(u, /^Gricia/);
    const last = within(panel).getByRole("button", { name: "Elimina il pasto" });
    expect(within(panel).getByRole("heading", { level: 2 })).toHaveFocus();
    await u.tab({ shift: true });
    expect(last).toHaveFocus();
    await u.tab();
    expect(within(panel).getByRole("button", { name: "Chiudi" })).toHaveFocus();
  });

  it("keeps Tab inside also when the last button is off and a hidden list comes after what can be reached", async () => {
    const u = user();
    const deleting = deferred<Response>();
    renderCalendar([free(A, "Gricia"), free(B, "insalata", { position: 1 }), free("aaaaaaaa-0000-4000-8000-000000000003", "torta", { position: 2 })], {
      [`DELETE /meals/${A}`]: () => deleting.promise,
    });
    const panel = await openTile(u, /^Gricia/);
    const { content } = await openRow(u, panel, "Modifica");
    await u.click(within(content).getByRole("button", { name: "Sposta in un altro giorno" }));
    // «Elimina il pasto», the last of all, is off while its request is on its way.
    await u.click(within(panel).getByRole("button", { name: "Elimina il pasto" }));
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Elimina il pasto" })).toBeDisabled());
    // Nothing chosen yet: «Sposta qui» is off, so «Lascia stare» is the last that can be reached, and after it
    // there is only the hidden <select> of React Aria.
    expect(within(content).getByRole("button", { name: "Sposta qui" })).toBeDisabled();
    const last = within(content).getByRole("button", { name: "Lascia stare" });
    act(() => last.focus());
    await u.tab();
    const first = within(panel).getByRole("button", { name: "Chiudi" });
    expect(first).toHaveFocus();
    await u.tab({ shift: true });
    expect(last).toHaveFocus();
  });

  it("a note written and deleted is no draft: saving the free text leaves someone else's note alone", async () => {
    const u = user();
    const bodies: unknown[] = [];
    const { setMeals, client } = renderCalendar([free(A, "pizza")], {
      [`PATCH /meals/${A}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return json(free(A, "pizza fuori", { version: 2, note: "senza glutine" }));
      },
    });
    const panel = await openTile(u, /^pizza/);
    const note = await noteOf(u, panel);
    await u.type(note, "x");
    await u.clear(note);
    setMeals([free(A, "pizza", { version: 1, note: "senza glutine" })]);
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(note).toHaveValue("senza glutine"));
    await u.type(within(panel).getByLabelText("Voce libera"), " fuori");
    await u.click(within(panel).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(bodies).toEqual([{ expectedVersion: 1, text: "pizza fuori" }]));
  });

  it("says next to the field that the note, or the free text, changed under what one is writing", async () => {
    const u = user();
    const bodies: unknown[] = [];
    const { setMeals, client } = renderCalendar([free(A, "pizza", { note: "alle otto" })], {
      [`PATCH /meals/${A}`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        const saved = free(A, "sushi", { version: 3, note: "alle otto e mezza" });
        setMeals([saved]);
        return json(saved);
      },
    });
    const panel = await openTile(u, /^pizza/);
    const note = await noteOf(u, panel);
    await u.type(note, " e mezza");
    expect(note).not.toHaveAccessibleDescription();
    setMeals([free(A, "sushi", { version: 1, note: "alle nove" })]);
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(note).toHaveAccessibleDescription("Intanto la nota è cambiata: ora dice «alle nove». Se salvi, la tua la sostituisce."));
    expect(note).toHaveValue("alle otto e mezza");
    // The other field had no words half written: it follows, and says nothing.
    const text = within(panel).getByLabelText("Voce libera");
    expect(text).toHaveValue("sushi");
    expect(text).not.toHaveAccessibleDescription();
    await u.type(text, " bar");
    setMeals([free(A, "ramen", { version: 2 })]);
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(text).toHaveAccessibleDescription("Intanto la voce è cambiata: ora dice «ramen». Se salvi, la tua la sostituisce."));
    expect(note).toHaveAccessibleDescription("Intanto la nota è stata tolta. Se salvi, resta la tua.");
    // Back to the words it started from, it is what the meal says by now.
    await u.clear(text);
    await u.type(text, "sushi");
    expect(text).toHaveValue("ramen");
    await u.click(within(panel).getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(bodies).toEqual([{ expectedVersion: 2, note: "alle otto e mezza" }]));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Salva" })).toBeNull());
    expect(note).not.toHaveAccessibleDescription();
  });

  it("«Aggiungi» refused after its form closed is said on the page", async () => {
    const u = user();
    const answer = deferred<Response>();
    renderCalendar([], { [`POST /calendars/${CAL}/meals`]: () => answer.promise });
    const form = await addTo(u, await regionOf(today), "Cena");
    await u.type(within(form).getByLabelText("Cosa mangiate"), "pizza fuori");
    await u.click(within(form).getByRole("button", { name: "Aggiungi" }));
    await escape(u);
    await act(async () => answer.resolve(apiError(500, "INTERNAL", "Qualcosa non va.")));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Cena, .+: Qualcosa non va\.$/);
  });

  it("and names the place it was sent for, not one picked while waiting", async () => {
    const u = user();
    const answer = deferred<Response>();
    renderCalendar([], { [`POST /calendars/${CAL}/meals`]: () => answer.promise });
    const form = await addTo(u, await regionOf(today), "Cena");
    await u.type(within(form).getByLabelText("Cosa mangiate"), "pizza fuori");
    await u.click(within(form).getByRole("button", { name: "Aggiungi" }));
    await u.click(within(form).getByRole("radio", { name: "Pranzo" }));
    await escape(u);
    await act(async () => answer.resolve(apiError(500, "INTERNAL", "Qualcosa non va.")));
    expect(await screen.findByRole("alert")).toHaveTextContent(/^Cena, /);
  });

  it("an answer that comes late leaves open the panel of another meal: added, deleted", async () => {
    const u = user();
    const [adding, deleting] = [deferred<Response>(), deferred<Response>()];
    const gricia = free(B, "Gricia", { slot: "lunch" });
    const { setMeals } = renderCalendar([free(A, "pizza"), gricia], {
      [`POST /calendars/${CAL}/meals`]: () => adding.promise,
      [`DELETE /meals/${A}`]: () => deleting.promise,
    });
    const form = await addTo(u, await regionOf(today), "Dolce");
    await u.type(within(form).getByLabelText("Cosa mangiate"), "torta");
    await u.click(within(form).getByRole("button", { name: "Aggiungi" }));
    await escape(u);
    await u.click(within(await openTile(u, /^pizza/)).getByRole("button", { name: "Elimina il pasto" }));
    await escape(u);
    const panel = await openTile(u, /^Gricia/);

    const cake = free("aaaaaaaa-0000-4000-8000-000000000003", "torta", { slot: "dessert" });
    setMeals([free(A, "pizza"), gricia, cake]);
    await act(async () => adding.resolve(json(cake, 201)));
    await screen.findByRole("button", { name: /^torta/ });
    expect(screen.getByRole("dialog")).toBe(panel);
    setMeals([gricia, cake]);
    await act(async () => deleting.resolve(new Response(null, { status: 204 })));
    expect(await screen.findByText("Hai eliminato «pizza».")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: /^pizza/ })).toBeNull());
    expect(screen.getByRole("dialog")).toBe(panel);
    expect(panel).toContainElement(document.activeElement as HTMLElement);
  });

  it("what happened to a meal isn't said in the panel of another one, but on the page once that closes", async () => {
    const u = user();
    const answer = deferred<Response>();
    renderCalendar([free(A, "pizza"), free(B, "Gricia", { slot: "lunch" })], { [`PATCH /meals/${A}`]: () => answer.promise });
    const first = await openTile(u, /^pizza/);
    await u.type(await noteOf(u, first), "alle otto");
    await u.click(within(first).getByRole("button", { name: "Salva" }));
    await escape(u);
    const panel = await openTile(u, /^Gricia/);
    await act(async () => answer.resolve(apiError(500, "INTERNAL", "Qualcosa non va.")));
    expect(within(panel).queryByRole("alert")).toBeNull();
    await escape(u);
    expect(await screen.findByRole("alert")).toHaveTextContent("Qualcosa non va.");
  });

  it("Escape in a menu inside closes the menu, not the panel", async () => {
    const u = user();
    renderCalendar([free(A, "pizza")]);
    const panel = await openTile(u, /^pizza/);
    const { content } = await openRow(u, panel, "Modifica");
    await u.click(within(content).getByRole("button", { name: "Sposta in un altro giorno" }));
    await u.click(within(content).getByRole("button", { name: /Pasto/ }));
    await screen.findByRole("listbox");
    await u.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(panel).toBeInTheDocument();
    await escape(u);
  });

  it("the browser's «back» closes «Aggiungi», which was about the week before", async () => {
    const u = user();
    const { router } = renderCalendar([free(A, "pizza")]);
    await u.click(await screen.findByRole("button", { name: "Settimana dopo" }, LAZY));
    await waitFor(() => expect(router.state.location.search).toContain(addDays(monday, 7)));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^pizza/ })).toBeNull());
    await addTo(u, (await screen.findAllByRole("region"))[0]!, "Cena");
    await act(() => router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /–|\d/ })).toHaveFocus());
  });

  it("holds the page still while it is open, and always lets it go", async () => {
    const u = user();
    const { router, unmount } = renderCalendar([free(A, "pizza")]);
    const locked = () => document.documentElement.hasAttribute("data-scroll-lock");
    await openTile(u, /^pizza/);
    expect(locked()).toBe(true);
    await escape(u);
    expect(locked()).toBe(false);
    await openTile(u, /^pizza/);
    await act(() => router.navigate("/impostazioni"));
    await waitFor(() => expect(locked()).toBe(false));
    await act(() => router.navigate("/calendario"));
    await openTile(u, /^pizza/);
    expect(locked()).toBe(true);
    unmount();
    expect(locked()).toBe(false);
  });
});
