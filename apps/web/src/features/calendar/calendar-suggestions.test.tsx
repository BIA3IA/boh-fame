import type { CalendarDays, CalendarSuggestionsResponse, Meal, RecipeDetail, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";

const CAL_ME = "11111111-1111-4111-8111-111111111111";
const CAL_HOUSE = "22222222-2222-4222-8222-222222222222";
const HOUSE = "33333333-3333-4333-8333-333333333333";
const RECIPE_A = "44444444-4444-4444-8444-444444444444";
const RECIPE_B = "55555555-5555-4555-8555-555555555555";
const RECIPE_C = "66666666-6666-4666-8666-666666666666";
const RECIPE_D = "77777777-7777-4777-8777-777777777777";
const VERSION = "88888888-8888-4888-8888-888888888888";
const NOW = "2026-12-21T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const today = zonedDate(new Date());
const monday = mondayOf(today);

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "2", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account" as const,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system" as const, version: 0 },
};

const summary = (id: string, title: string, minutes: number | null = 25): RecipeSummary => ({
  id,
  slug: title.toLowerCase().replace(/\s+/g, "-"),
  title,
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "boh-fame", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["primi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: minutes, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  ingredientCount: 4,
  dietary: null,
});

const detail = (id: string, title: string, over: Partial<RecipeDetail> = {}): RecipeDetail => ({
  ...summary(id, title),
  version: 0,
  currentVersion: { id: VERSION, revision: 1, createdAt: NOW },
  shownVersion: { id: VERSION, revision: 1, createdAt: NOW },
  versions: [{ id: VERSION, revision: 1, createdAt: NOW }],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: [],
  capabilities: { canEdit: Boolean(over.isOwn), canScale: true, canShowInstructions: true, canShowImage: false, canEstimateCost: false },
  ...over,
});

const meal = (id: string, over: Partial<Meal> = {}): Meal => ({
  id,
  calendarId: CAL_ME,
  date: monday,
  slot: "dinner",
  position: 0,
  kind: "recipe",
  title: "Carbonara",
  recipe: { id: RECIPE_A, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] },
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
  vote: null,
  decided: null,
  discardedCount: 0,
  version: 2,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function daysFor(url: string, meals: Meal[]): CalendarDays {
  const q = new URL(url, "http://x").searchParams;
  const from = q.get("from")!;
  const to = q.get("to")!;
  return {
    calendar: { id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
    from,
    to,
    today,
    writableFrom: addDays(today, -14),
    writableTo: addDays(today, 180),
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date), tableSize: null })),
    unreadComments: null,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", () => ({ matches: false, media: "", addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

describe("«Metti in calendario» sulla pagina della ricetta", { timeout: 20_000 }, () => {
  it("mette una ricetta pubblica nel calendario personale e mostra il link al calendario", async () => {
    const user = userEvent.setup();
    const created: unknown[] = [];
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [] }),
      "GET /shopping-lists": () => json([]),
      "GET /pantries": () => json([]),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /recipes/${RECIPE_A}`]: () => json(detail(RECIPE_A, "Spaghetti alla carbonara")),
      "GET /calendars": () => json({ items: [{ id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
      [`POST /calendars/${CAL_ME}/meals`]: (init) => {
        const body = JSON.parse(String(init?.body));
        created.push(body);
        return json(meal("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { date: body.date, slot: body.slot, servings: body.servings }), 201);
      },
    });

    renderRoutes(routes, `/ricette/${RECIPE_A}/spaghetti-alla-carbonara`);
    const trigger = await screen.findByRole("button", { name: "In calendario" }, LAZY);
    await user.click(trigger);

    const panel = await screen.findByRole("region", { name: "Metti in calendario" });
    await user.click(within(panel).getByRole("button", { name: "Persone: più" }));
    await user.click(within(panel).getByRole("button", { name: "Metti in calendario" }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toMatchObject({ kind: "recipe", recipeId: RECIPE_A, date: today, servings: 3 });
    expect(await screen.findByRole("link", { name: "Apri il calendario" })).toHaveAttribute("href", expect.stringContaining("/calendario?"));
    // The panel is gone with its button: the focus is back on what opened it.
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("per una ricetta privata in un calendario di casa offre «Condividi con Casa Milano e metti in calendario»", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [{ id: HOUSE, name: "Casa Milano", role: "admin", memberCount: 3 }] }),
      "GET /shopping-lists": () => json([]),
      "GET /pantries": () => json([]),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /recipes/${RECIPE_A}`]: () =>
        json(detail(RECIPE_A, "Panettone di famiglia", { isOwn: true, visibility: "private", categories: ["dolci"] })),
      "GET /calendars": () =>
        json({
          items: [
            { id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
            { id: CAL_HOUSE, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
          ],
        }),
      [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
      [`PUT /houses/${HOUSE}/recipe-shares/${RECIPE_A}`]: () => {
        calls.push("share");
        return json({ recipeId: RECIPE_A });
      },
      [`POST /calendars/${CAL_HOUSE}/meals`]: (init) => {
        const body = JSON.parse(String(init?.body));
        calls.push(`meal:${body.slot}:${String(body.servings)}`);
        return json(meal("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", { calendarId: CAL_HOUSE, slot: body.slot, servings: 3, followTable: true }), 201);
      },
    });

    renderRoutes(routes, `/ricette/${RECIPE_A}/panettone-di-famiglia`);
    await user.click(await screen.findByRole("button", { name: "In calendario" }, LAZY));
    const panel = await screen.findByRole("region", { name: "Metti in calendario" });

    // Select Casa Milano from the React Aria Select.
    await user.click(within(panel).getByRole("button", { name: /Calendario/ }));
    await user.click(await screen.findByRole("option", { name: "Casa Milano" }));

    const submit = await within(panel).findByRole("button", { name: "Condividi con Casa Milano e metti in calendario" });
    await user.click(submit);

    await waitFor(() => expect(calls).toEqual(["share", "meal:dessert:null"]));
    expect(await screen.findByRole("link", { name: "Apri il calendario" })).toHaveAttribute("href", expect.stringContaining(`casa=${HOUSE}`));
  });

  it("spiega la finestra consentita e disabilita il pulsante quando la data è fuori intervallo", async () => {
    const user = userEvent.setup();
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [] }),
      "GET /shopping-lists": () => json([]),
      "GET /pantries": () => json([]),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /recipes/${RECIPE_A}`]: () => json(detail(RECIPE_A, "Spaghetti alla carbonara")),
      "GET /calendars": () => json({ items: [{ id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
    });

    renderRoutes(routes, `/ricette/${RECIPE_A}/spaghetti-alla-carbonara`);
    await user.click(await screen.findByRole("button", { name: "In calendario" }, LAZY));
    const panel = await screen.findByRole("region", { name: "Metti in calendario" });

    // Type a year far in the future (2030) in the React Aria DateField year spinbutton.
    const yearSegment = within(panel).getByRole("spinbutton", { name: /anno/i });
    await user.click(yearSegment);
    await user.keyboard("2030");

    expect(await within(panel).findByText(/Scegli un giorno tra .*14 giorni fa.*180 giorni avanti/i)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Metti in calendario" })).toBeDisabled();
  });
});

describe("«Proposte per questo posto» nel calendario", { timeout: 20_000 }, () => {
  it("mostra tre proposte con motivo, cambia con «Altre tre» e aggiunge il pasto scelto", async () => {
    const user = userEvent.setup();
    const draws: number[] = [];
    const created: unknown[] = [];
    let currentMeals: Meal[] = [];

    const page0: CalendarSuggestionsResponse = {
      date: monday,
      slot: "dinner",
      draw: 0,
      hasMore: true,
      poolSize: 6,
      items: [
        { recipe: summary(RECIPE_A, "Pasta al pesto", 20), reason: { kind: "season", text: "Di stagione" } },
        { recipe: summary(RECIPE_B, "Risotto alla zucca", 35), reason: { kind: "taste", text: "Ti era piaciuta" } },
        { recipe: summary(RECIPE_C, "Frittata di cipolle", 15), reason: null },
      ],
    };
    const page1: CalendarSuggestionsResponse = {
      date: monday,
      slot: "dinner",
      draw: 1,
      hasMore: true,
      poolSize: 6,
      items: [
        { recipe: summary(RECIPE_D, "Gnocchi al pomodoro", 25), reason: { kind: "occasion", text: "Per Natale" } },
      ],
    };

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [] }),
      "GET /calendars": () => json({ items: [{ id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
      [`GET /calendars/${CAL_ME}/days`]: (_init, url) => json(daysFor(url, currentMeals)),
      "GET /recipes": () => json({ items: [], nextCursor: null }),
      [`POST /calendars/${CAL_ME}/suggestions`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { draw: number };
        draws.push(body.draw);
        return json(body.draw === 0 ? page0 : page1);
      },
      [`POST /calendars/${CAL_ME}/meals`]: (init) => {
        const body = JSON.parse(String(init?.body));
        created.push(body);
        currentMeals = [meal("cccccccc-cccc-4ccc-8ccc-cccccccccccc", { recipe: { id: body.recipeId, available: true, unavailable: null, slug: "gnocchi", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] }, title: "Gnocchi al pomodoro" })];
        return json(currentMeals[0], 201);
      },
    });

    renderRoutes(routes, "/calendario");
    const first = (await screen.findAllByRole("region", undefined, LAZY))[0]!;
    await user.click(within(first).getByRole("button", { name: /^Aggiungi cena/ }));
    const panel = await screen.findByRole("dialog", { name: /^Aggiungi a cena/ });

    // Label never uses «Non lo so,» (calendario.md §4.1).
    const btn = within(panel).getByRole("button", { name: "Proposte per questo posto" });
    expect(btn.textContent).not.toMatch(/non lo so/i);
    await user.click(btn);

    expect(await within(panel).findByText("Pasta al pesto")).toBeInTheDocument();
    expect(within(panel).getByText("Di stagione")).toBeInTheDocument();
    expect(within(panel).getByText("Risotto alla zucca")).toBeInTheDocument();
    expect(within(panel).getByText("Ti era piaciuta")).toBeInTheDocument();
    expect(within(panel).getByText("Frittata di cipolle")).toBeInTheDocument();

    // «Altre tre» asks for draw=1.
    await user.click(within(panel).getByRole("button", { name: "Altre tre" }));
    expect(await within(panel).findByText("Gnocchi al pomodoro")).toBeInTheDocument();
    expect(within(panel).getByText("Per Natale")).toBeInTheDocument();
    expect(draws).toEqual([0, 1]);

    // Pick it: creates the meal and closes the panel.
    await user.click(within(panel).getByRole("button", { name: "Scegli Gnocchi al pomodoro" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(created).toEqual([{ date: monday, slot: "dinner", kind: "recipe", recipeId: RECIPE_D, servings: 2 }]);
  });

  it("con «Cambia» su un pasto passa mealId e aggiorna la ricetta del pasto", async () => {
    const user = userEvent.setup();
    const mealId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const suggestBodies: unknown[] = [];
    const patchBodies: unknown[] = [];
    let current = [meal(mealId, { version: 4 })];

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [] }),
      "GET /calendars": () => json({ items: [{ id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
      [`GET /calendars/${CAL_ME}/days`]: (_init, url) => json(daysFor(url, current)),
      [`POST /calendars/${CAL_ME}/suggestions`]: (init) => {
        suggestBodies.push(JSON.parse(String(init?.body)));
        return json({
          date: monday,
          slot: "dinner",
          draw: 0,
          hasMore: false,
          poolSize: 1,
          items: [{ recipe: summary(RECIPE_B, "Amatriciana", 30), reason: { kind: "taste", text: "Tra i tuoi preferiti" } }],
        });
      },
      [`PATCH /meals/${mealId}`]: (init) => {
        const body = JSON.parse(String(init?.body));
        patchBodies.push(body);
        current = [meal(mealId, { version: 5, title: "Amatriciana", recipe: { id: RECIPE_B, available: true, unavailable: null, slug: "amatriciana", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] } })];
        return json(current[0]);
      },
    });

    renderRoutes(routes, "/calendario");
    await user.click(await screen.findByRole("button", { name: /Carbonara/ }, LAZY));
    const panel = await screen.findByRole("dialog", { name: /^Cena,/ });
    await user.click(within(panel).getByRole("button", { name: "Cambia" }));

    expect(await within(panel).findByText("Amatriciana")).toBeInTheDocument();
    expect(within(panel).getByText("Tra i tuoi preferiti")).toBeInTheDocument();
    expect(suggestBodies).toEqual([{ date: monday, slot: "dinner", draw: 0, mealId }]);

    await user.click(within(panel).getByRole("button", { name: "Scegli Amatriciana" }));
    await waitFor(() => expect(patchBodies).toEqual([{ expectedVersion: 4, recipeId: RECIPE_B }]));
    expect(await within(panel).findByRole("status")).toHaveTextContent("Ricetta cambiata.");
  });

  it("azzera draw a 0 quando si cambia pasto/giorno su cui chiedere proposte", async () => {
    const user = userEvent.setup();
    const calls: Array<{ date: string; slot: string; draw: number }> = [];

    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [] }),
      "GET /calendars": () => json({ items: [{ id: CAL_ME, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 }] }),
      [`GET /calendars/${CAL_ME}/days`]: (_init, url) => json(daysFor(url, [])),
      "GET /recipes": () => json({ items: [], nextCursor: null }),
      [`POST /calendars/${CAL_ME}/suggestions`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { date: string; slot: string; draw: number };
        calls.push(body);
        return json({
          date: body.date,
          slot: body.slot,
          draw: body.draw,
          hasMore: true,
          poolSize: 6,
          items: [{ recipe: summary(body.draw === 0 ? RECIPE_A : RECIPE_B, body.draw === 0 ? "Pasta al pesto" : "Risotto alla zucca", 20), reason: null }],
        });
      },
    });

    renderRoutes(routes, "/calendario");
    const first = (await screen.findAllByRole("region", undefined, LAZY))[0]!;
    await user.click(within(first).getByRole("button", { name: /^Aggiungi cena/ }));
    let panel = await screen.findByRole("dialog", { name: /^Aggiungi a cena/ });
    await user.click(within(panel).getByRole("button", { name: "Proposte per questo posto" }));
    expect(await within(panel).findByText("Pasta al pesto")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Altre tre" }));
    expect(await within(panel).findByText("Risotto alla zucca")).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Chiudi" }));

    // Open lunch on the same day: draw starts back at 0.
    await user.click(within(first).getByRole("button", { name: /^Aggiungi pranzo/ }));
    panel = await screen.findByRole("dialog", { name: /^Aggiungi a pranzo/ });
    await user.click(within(panel).getByRole("button", { name: "Proposte per questo posto" }));
    expect(await within(panel).findByText("Pasta al pesto")).toBeInTheDocument();
    expect(calls).toEqual([
      { date: monday, slot: "dinner", draw: 0 },
      { date: monday, slot: "dinner", draw: 1 },
      { date: monday, slot: "lunch", draw: 0 },
    ]);
  });
});
