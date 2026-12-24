import type { CalendarDays, CalendarSuggestionsResponse, CalendarSummary, HistoricalOption, Meal, MealComment, MealOption, OptionHistory, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, zonedDate, zonedHour } from "@boh/domain";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { addTo, openRow, regionOf } from "./test-rows.ts";
import { addingProblem, againstVote, copyNeedsChoice, deadlineChoices, decidedLabel, deleteLines, leftUndecidedLine, optionsPreview, roomForOptions, undecidedNews, voterLabel, withdrawQuestion } from "./choice.ts";
import { systemLine } from "./data.ts";
import own from "./options.module.css";

/** Steps 4a and 4b (docs/algoritmi/calendario-proposte.md §12): the meal to be decided on the page, in a house and in «Mie», «Mi va» and the deadline. */

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const MEAL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RECIPE = "22222222-2222-4222-8222-222222222222";
const RISOTTO = "55555555-5555-4555-8555-555555555555";
const O1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const O2 = "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2";
const O3 = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3";
const NOW = "2026-12-21T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 };
const today = zonedDate(new Date());
const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];

const option = (id: string, title: string, over: Partial<MealOption> = {}): MealOption => ({
  id,
  kind: "recipe",
  title,
  recipe: { id: RECIPE, slug: "carbonara", available: true, unavailable: null },
  wasMeal: false,
  proposedBy: { name: "Giulia", inHouse: true },
  mine: false,
  selectable: true,
  votes: null,
  standing: "none",
  warning: null,
  canWithdraw: false,
  canRemove: false,
  ...over,
});
const mineOption = option(O2, "Pizza fuori", { kind: "free", recipe: null, mine: true, canWithdraw: true, proposedBy: { name: "Bianca", inHouse: true } });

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
  discardedCount: 0,
  readOnly: false,
  houseId: HOUSE,
  houseName: "Casa Milano",
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const recipeMeal = (over: Partial<Meal> = {}): Meal =>
  undecided([], { kind: "recipe", title: "Carbonara", recipe: { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: null, imageAlt: null, categories: [] }, vote: null, ...over });
const personal: Partial<Meal> = { calendarId: MINE, houseId: null, houseName: null, createdBy: null, comments: { count: 0, unread: 0, unreadWritten: 0, open: true }, followTable: false };

/** What the engine answers for a place (step 5): the picker shows it on top. */
const suggested = (...items: Array<[id: string, title: string, reason?: string]>): CalendarSuggestionsResponse => ({
  date: today,
  slot: "dinner",
  draw: 0,
  hasMore: false,
  poolSize: items.length,
  items: items.map(([id, title, reason]) => ({
    recipe: { id, title, slug: null, times: { totalMinutes: 25 } } as unknown as RecipeSummary,
    reason: reason ? { kind: "season", text: reason } : null,
  })),
});
const GNOCCHI = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1";
const FARINATA = "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2";
const ZUPPA = "f3f3f3f3-f3f3-4f3f-8f3f-f3f3f3f3f3f3";

const bodyOf = (init: RequestInit | undefined) => JSON.parse(String(init?.body)) as unknown;

type Voter = { name: string; inHouse?: boolean; me?: boolean; counts?: boolean; proposer?: boolean };
/** Votes of these people; «Bianca» is the reader. */
const votes = (...who: Array<string | Voter>): NonNullable<MealOption["votes"]> => {
  const voters = who.map((v) => ({ inHouse: true, counts: true, proposer: false, me: (typeof v === "string" ? v : v.name) === "Bianca", ...(typeof v === "string" ? { name: v } : v) }));
  return { count: voters.filter((v) => v.counts).length, voters, mine: voters.some((v) => v.me) };
};
const inVote = (options: MealOption[], vote: Partial<NonNullable<Meal["vote"]>> = {}, over: Partial<Meal> = {}) => {
  const m = undecided(options, over);
  return { ...m, vote: { ...m.vote!, ...vote } };
};

/** The page on a week whose meals the handlers change through `week.meals`. */
function open(meals: Meal[], handlers: (week: { meals: Meal[] }) => Record<string, Handler> = () => ({}), where: "house" | "mine" = "house", view = "", left: CalendarDays["leftUndecided"] = [], extra: { toDecide?: CalendarDays["toDecide"]; firstToDecide?: { mealId: string; date: string }; path?: string } = {}) {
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
      leftUndecided: left,
      ...(extra.toDecide ? { toDecide: inHouse ? extra.toDecide : null } : {}),
    } satisfies CalendarDays);
  };
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: where === "house" ? [extra.firstToDecide ? { ...house, mealsToDecide: 1, firstToDecide: extra.firstToDecide } : house] : [], maxHouses: 3 }),
    "GET /calendars": () => json({ items: where === "house" ? calendars : calendars.slice(0, 1) }),
    [`GET /calendars/${MINE}/days`]: days,
    [`GET /calendars/${HOME}/days`]: days,
    [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
    [`GET /meals/${MEAL}/comments`]: () => json({ items: [], count: 0, open: true, full: false }),
    "GET /recipes": () => json({ items: [{ id: RISOTTO, title: "Risotto alla zucca", isOwn: true, visibility: "private" }], nextCursor: null }),
    [`POST /calendars/${HOME}/suggestions`]: () => json(suggested()),
    [`POST /calendars/${MINE}/suggestions`]: () => json(suggested()),
    ...handlers(week),
  });
  renderRoutes(routes, extra.path ?? `/calendario?${where === "house" ? `casa=${HOUSE}` : ""}${view}`);
  return { fetchMock, week, user: userEvent.setup() };
}
const press = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(await screen.findByRole("button", { name }, LAZY));
  return screen.findByRole("dialog");
};

// The router loads the page on demand: the first test would pay for it within its own wait.
beforeAll(() => import("./CalendarPage.tsx"), 60_000);
beforeEach(() => {
  localStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

describe("a meal to be decided on the page", () => {
  it("shows its options in the week and who proposed them in the panel, with one button per action", async () => {
    const gone = option(O3, "Lasagne", { recipe: { id: null, slug: null, available: false, unavailable: "gone" }, selectable: false });
    const { user } = open([undecided([option(O1, "Carbonara", { wasMeal: true }), mineOption, gone])]);
    const dialog = await press(user, /Da decidere, 3 opzioni: Carbonara · Pizza fuori · Lasagne/);
    expect(within(dialog).getByRole("heading", { level: 4, name: "Opzioni" })).toBeInTheDocument();
    const list = within(dialog).getByRole("list", { name: "Opzioni (3)" });
    const [first, second, third] = within(list).getAllByRole("listitem");
    expect(first).toHaveTextContent("C'era già");
    expect(first).toHaveTextContent("Proposta da Giulia");
    expect(within(first!).queryByRole("button", { name: /Ritira|Togli/ })).toBeNull();
    expect(second).toHaveTextContent("Proposta da te");
    expect(within(second!).getByRole("button", { name: "Ritira: Pizza fuori" })).toBeVisible();
    expect(third).toHaveTextContent("Ricetta non più disponibile: non si può scegliere.");
    expect(within(third!).queryByRole("button")).toBeNull();
    // Nothing decides for the reader among several options: no orange «Scegli …» (4b, 4c).
    expect(within(dialog).queryByRole("button", { name: /^Scegli (Carbonara|Pizza)/ })).toBeNull();
    await openRow(user, dialog, "Modifica");
    for (const label of ["Sposta in un altro giorno", "Scambia con un altro pasto", "Copia in un altro giorno", "Elimina il pasto"]) expect(within(dialog).getByRole("button", { name: label })).toBeEnabled();
  });

  it("chooses an option, keeps «Annulla» on the decided meal and takes the choice back", async () => {
    const before = undecided([option(O1, "Carbonara"), mineOption]);
    const undone: string[] = [];
    const { user, fetchMock } = open([before], (week) => ({
      [`POST /meals/${MEAL}/decision`]: () => {
        week.meals = [recipeMeal({ version: 1, discardedCount: 1, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Bianca", inHouse: true }, tally: null, undoUntil: NOW, decidedVersion: 1 } })];
        return json(week.meals[0]);
      },
      [`DELETE /meals/${MEAL}/decision`]: (_init, url) => {
        undone.push(url);
        week.meals = [{ ...before, version: 2 }];
        return new Response(null, { status: 204 });
      },
    }));
    const dialog = await press(user, /Da decidere/);
    await user.click(within(dialog).getByRole("button", { name: "Scegli questa: Carbonara" }));
    const annulla = await within(dialog).findByRole("button", { name: "Annulla" });
    expect(annulla).toHaveFocus();
    const sent = fetchMock.mock.calls.find(([url, init]) => url.endsWith("/decision") && init?.method === "POST");
    expect(bodyOf(sent?.[1])).toEqual({ optionId: O1, expectedRound: 1 });
    expect(await within(dialog).findByText("Scelto da Bianca.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Proponi un altro piatto" })).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Annulla" }));
    expect(await within(dialog).findByText("Scelta annullata: si torna a votare.")).toBeVisible();
    expect(undone[0]).toContain("round=1&decidedVersion=1");
    expect(await within(dialog).findByRole("list", { name: "Opzioni (2)" })).toBeVisible();
  });

  it("says who chose first when someone else was faster", async () => {
    const { user } = open([undecided([option(O1, "Carbonara"), mineOption])], () => ({
      [`POST /meals/${MEAL}/decision`]: () => apiError(409, "VOTE_CLOSED", "Giulia ha appena scelto: Carbonara."),
    }));
    const dialog = await press(user, /Da decidere/);
    await user.click(within(dialog).getByRole("button", { name: "Scegli questa: Pizza fuori" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Giulia ha appena scelto: Carbonara.");
  });

  it("adds several options without closing, sharing a private recipe first", async () => {
    const calls: string[] = [];
    const { user } = open([undecided([])], (week) => ({
      [`PUT /houses/${HOUSE}/recipe-shares/${RISOTTO}`]: () => (calls.push("share"), json({})),
      [`POST /meals/${MEAL}/options`]: (init) => {
        const sent = (bodyOf(init) as { option: { kind: string; text?: string } }).option;
        calls.push(sent.kind);
        const added = sent.kind === "free" ? mineOption : option(O3, "Risotto alla zucca", { mine: true, canWithdraw: true, recipe: { id: RISOTTO, slug: null, available: true, unavailable: null } });
        week.meals = [undecided([...week.meals[0]!.vote!.options, added])];
        return json({ optionId: added.id, created: true, meal: week.meals[0] }, 201);
      },
    }));
    // With no options the sheet is already open.
    const dialog = await press(user, /Nessuna opzione: proponi qualcosa/);
    await user.type(within(dialog).getByRole("textbox", { name: "Voce libera" }), "Pizza fuori");
    await user.click(within(dialog).getByRole("button", { name: "Aggiungi come opzione" }));
    expect(await within(dialog).findByText("Aggiunta: Pizza fuori.")).toBeVisible();
    // The button went off with the text: focus goes to the sheet, never on a field.
    await waitFor(() => expect(within(dialog).getByRole("heading", { name: "Aggiungi un'opzione" })).toHaveFocus());
    await user.click(await within(dialog).findByRole("button", { name: "Condividi con Casa Milano e proponi: Risotto alla zucca" }));
    expect(await within(dialog).findByText("Aggiunta")).toBeVisible();
    // The button of that row is gone: focus is where it was, on the same row.
    expect(within(dialog).getByText("Aggiunta")).toHaveFocus();
    await user.type(within(dialog).getByRole("textbox", { name: "Voce libera" }), "Sushi{Enter}");
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "Voce libera" })).toHaveValue(""));
    expect(within(dialog).getByRole("textbox", { name: "Voce libera" })).toHaveFocus();
    expect(calls).toEqual(["free", "share", "recipe", "free"]);
    await user.click(within(dialog).getByRole("button", { name: "Fatto" }));
    expect(within(dialog).getByRole("button", { name: "Aggiungi un'opzione" })).toHaveFocus();
  });

  it("withdraws one's option and brings it back", async () => {
    const both = undecided([option(O1, "Carbonara"), mineOption]);
    const { user } = open([both], (week) => ({
      [`DELETE /meals/${MEAL}/options/${O2}`]: () => ((week.meals = [undecided([option(O1, "Carbonara")])]), new Response(null, { status: 204 })),
      [`POST /meals/${MEAL}/options/${O2}/restore`]: () => ((week.meals = [both]), json({ optionId: O2, created: true, meal: both })),
    }));
    const dialog = await press(user, /Da decidere/);
    await user.click(within(dialog).getByRole("button", { name: "Ritira: Pizza fuori" }));
    expect(await within(dialog).findByText("Hai ritirato: Pizza fuori.")).toBeVisible();
    // One option left: the full button names it.
    expect(await within(dialog).findByRole("button", { name: "Scegli Carbonara" })).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Annulla" }));
    expect(await within(dialog).findByText("Di nuovo tra le opzioni: Pizza fuori.")).toBeVisible();
    expect(await within(dialog).findByRole("list", { name: "Opzioni (2)" })).toBeVisible();
  });

  it("opens the choice again with an alternative on a decided meal", async () => {
    let sent: unknown;
    const { user } = open([recipeMeal({ version: 3 })], (week) => ({
      [`POST /meals/${MEAL}/alternatives`]: (init) => {
        sent = bodyOf(init);
        week.meals = [undecided([option(O1, "Carbonara", { wasMeal: true }), mineOption], { version: 4 })];
        return json(week.meals[0], 201);
      },
    }));
    const dialog = await press(user, /^Carbonara/);
    await user.click(within(dialog).getByRole("button", { name: "Proponi un altro piatto" }));
    expect(within(dialog).getByRole("heading", { name: "Proponi un altro piatto" })).toHaveFocus();
    await user.type(within(dialog).getAllByRole("textbox", { name: "Voce libera" })[0]!, "Pizza fuori");
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    expect(await within(dialog).findByText("Hai proposto Pizza fuori: ora il pasto è da decidere.")).toBeVisible();
    expect(sent).toEqual({ expectedVersion: 3, option: { kind: "free", text: "Pizza fuori" } });
    expect(await within(dialog).findByRole("list", { name: "Opzioni (2)" })).toBeVisible();
    expect(within(dialog).queryByRole("heading", { name: "Proponi un altro piatto" })).toBeNull();
    // The form is gone: the focus is on the title, which now says «Da decidere».
    expect(within(dialog).getByRole("heading", { level: 3, name: "Da decidere" })).toHaveFocus();
  });

  it("reads the discarded options only when opened, and proposes one again", async () => {
    const old = (over: Partial<HistoricalOption>): HistoricalOption => ({
      id: O3,
      kind: "free",
      title: "Sushi",
      recipe: null,
      wasMeal: false,
      proposedBy: { name: "Giulia", inHouse: true },
      mine: false,
      selectable: true,
      status: "discarded",
      closedAt: NOW,
      withdrawnBy: null,
      removed: false,
      voters: null,
      ...over,
    });
    const history: OptionHistory = {
      rounds: [{ round: 1, closedAt: NOW, how: "chosen", decidedBy: { name: "Bianca", inHouse: true }, chosenOptionId: O1, options: [
        old({ id: O1, title: "Carbonara", status: "chosen" }),
        old({}),
        old({ id: OTHER, kind: "recipe", title: "Lasagne", selectable: false, recipe: { id: null, slug: null, available: false, unavailable: "not_shared" } }),
        old({ id: O2, kind: "recipe", title: "Gricia", selectable: false, recipe: { id: null, slug: null, available: false, unavailable: "gone" } }),
      ] }],
      currentWithdrawn: [],
    };
    let sent: unknown;
    const { user, fetchMock } = open([undecided([option(O1, "Carbonara")], { discardedCount: 3 })], () => ({
      [`GET /meals/${MEAL}/options/history`]: () => json(history),
      [`POST /meals/${MEAL}/options`]: (init) => ((sent = bodyOf(init)), json({ optionId: O2, created: true, meal: undecided([]) }, 201)),
    }));
    const dialog = await press(user, /Da decidere/);
    const asked = () => fetchMock.mock.calls.filter(([url]) => url.endsWith("/history")).length;
    expect(asked()).toBe(0);
    await user.click(within(dialog).getByText("Opzioni scartate (3)"));
    expect(await within(dialog).findByText(/Scelto da Bianca, .*\. Scelta: Carbonara/)).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Riproponi: Carbonara" })).toBeNull();
    expect(within(dialog).getByText(/^Lasagne/).closest("li")).toHaveTextContent("Ricetta non più condivisa con la casa");
    expect(within(dialog).getByText(/^Gricia/).closest("li")).toHaveTextContent("Ricetta non più disponibile");
    await user.click(within(dialog).getByRole("button", { name: "Riproponi: Sushi" }));
    expect(await within(dialog).findByText("Aggiunta: Sushi.")).toBeVisible();
    expect(sent).toEqual({ option: { kind: "again", optionId: O3 } });
  });

  it("puts a meal to be decided in one's own calendar and opens it on its options", async () => {
    let sent: unknown;
    const { user } = open(
      [],
      (week) => ({
        [`POST /calendars/${MINE}/meals`]: (init) => {
          sent = bodyOf(init);
          week.meals = [undecided([], personal)];
          return json(week.meals[0], 201);
        },
      }),
      "mine",
    );
    await addTo(user, await regionOf(today), "Cena");
    await user.click(await screen.findByRole("button", { name: "Metti un pasto da decidere" }));
    expect(await screen.findByRole("heading", { name: "Aggiungi un'opzione" }, LAZY)).toBeVisible();
    expect(sent).toMatchObject({ kind: "undecided", date: today, slot: "dinner", servings: expect.any(Number) as number });
  });

  const piatto = (i: number, over: Partial<MealOption> = {}) => option(`d${i}d${i}d${i}d${i}-c1c1-4c1c-8c1c-c1c1c1c1c1c1`, `Piatto ${"ABCDE"[i]}`, over);
  const five = [0, 1, 2, 3, 4].map((i) => piatto(i));

  it("one's own meal to be decided has private notes under its options, without «novità»", async () => {
    const note: MealComment = { id: O3, mealId: MEAL, kind: "text", author: { name: "Tu", me: true, inHouse: null }, body: "Ho voglia di brodo", moved: null, previousTitle: null, vote: null, removed: null, edited: false, createdAt: NOW, unread: false, canEdit: true, canDelete: true, canRemove: false, version: 0 };
    const { user } = open(
      [undecided([mineOption], { ...personal, comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })],
      () => ({
        [`GET /meals/${MEAL}/comments`]: () => json({ items: [note], count: 1, open: true, full: false }),
        [`PUT /meals/${MEAL}/comments/read`]: () => json({ ok: true }),
      }),
      "mine",
    );
    const dialog = await press(user, /^Da decidere, 1 opzione: Pizza fuori, 1 commento$/);
    expect(within(dialog).getByRole("list", { name: "Opzioni (1)" })).toBeVisible();
    await openRow(user, dialog, "Commenti");
    const notes = within(await within(dialog).findByRole("list", { name: "Commenti" }));
    expect(notes.getByText("Ho voglia di brodo")).toBeVisible();
    expect(screen.queryByText(/novità|nuov[oi]/)).toBeNull();
  });

  it("a copy starts with the options that fit, names what stays out, and is never empty", async () => {
    const sent: unknown[] = [];
    const { user } = open([undecided(five)], () => ({ [`POST /meals/${MEAL}/copy`]: (init) => (sent.push(bodyOf(init)), json(undecided([], { id: OTHER }), 201)) }));
    const dialog = await press(user, /Da decidere, 5 opzioni: Piatto A · Piatto B · Piatto C \+2/);
    await openRow(user, dialog, "Modifica");
    await user.click(within(dialog).getByRole("button", { name: "Copia in un altro giorno" }));
    const group = within(dialog).getByRole("group", { name: "Quali opzioni copiare (al massimo 4)" });
    const box = (t: string) => within(group).getByRole("checkbox", { name: `Piatto ${t}` });
    for (const t of ["A", "B", "C", "D"]) expect(box(t)).toBeChecked();
    expect(box("E")).toBeDisabled();
    expect(within(group).getByRole("status")).toHaveTextContent("Resta fuori: Piatto E.");
    // Nothing ticked: it says why and the button is off.
    for (const t of ["A", "B", "C", "D"]) await user.click(box(t));
    expect(within(group).getByRole("status")).toHaveTextContent("Scegli almeno un'opzione da copiare.");
    expect(within(dialog).getByRole("button", { name: "Copia qui" })).toBeDisabled();
    for (const t of ["E", "A"]) await user.click(box(t));
    expect(within(group).getByRole("status")).toHaveTextContent("Restano fuori: Piatto B, Piatto C, Piatto D.");
    await user.click(within(dialog).getByRole("button", { name: "Copia qui" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ optionIds: [five[4]!.id, five[0]!.id] });
    // The form stays for another day; «Lascia stare» brings the buttons back.
    await user.click(within(dialog).getByRole("button", { name: "Lascia stare" }));
    await user.click(within(dialog).getByRole("button", { name: "Elimina il pasto" }));
    expect(within(dialog).getByText("C'è un voto aperto con 5 opzioni: sparisce con il pasto. Con «Annulla» torna tutto.")).toBeVisible();
    // The question takes the place of the button at the bottom, under its own title, with the focus there;
    // «Lascia stare» brings back «Elimina il pasto».
    const question = within(dialog).getByRole("group", { name: "Eliminare questo pasto?" });
    expect(within(question).getByText("Eliminare questo pasto?")).toHaveFocus();
    expect(within(question).getByRole("button", { name: "Elimina comunque" })).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Elimina il pasto" })).toBeNull();
    await user.click(within(question).getByRole("button", { name: "Lascia stare" }));
    expect(within(dialog).queryByRole("group", { name: "Eliminare questo pasto?" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Elimina il pasto" })).toHaveFocus();
  });

  it("an option withdrawn by someone else leaves the ones to copy; the choice made stays", async () => {
    const sent: unknown[] = [];
    const { user, week } = open([undecided(five)], (w) => ({
      [`POST /meals/${MEAL}/copy`]: (init) => {
        sent.push(bodyOf(init));
        if (sent.length > 1) return json(undecided([], { id: OTHER }), 201);
        // Withdrawn between two reads of the week: the server says no, and the page reads again.
        w.meals = [undecided(five.slice(1))];
        return apiError(422, "VALIDATION_FAILED", "Un'opzione scelta non c'è più: ricontrolla quali copiare.");
      },
    }));
    const dialog = await press(user, /Da decidere, 5 opzioni/);
    await openRow(user, dialog, "Modifica");
    await user.click(within(dialog).getByRole("button", { name: "Copia in un altro giorno" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Piatto B" }));
    await user.click(within(dialog).getByRole("button", { name: "Copia qui" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("ricontrolla quali copiare");
    await waitFor(() => expect(within(dialog).queryByRole("checkbox", { name: "Piatto A" })).toBeNull());
    expect(week.meals[0]!.vote!.options).toHaveLength(4);
    // Four would all fit now, but «B» was left out on purpose: it still is.
    expect(within(dialog).getByRole("checkbox", { name: "Piatto B" })).not.toBeChecked();
    expect(within(dialog).getByText("Restano fuori: Piatto B, Piatto E.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Copia qui" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ optionIds: [five[2]!.id, five[3]!.id] });
  });

  it("a meal whose options are all gone can't be copied, and says why", async () => {
    const lost = (i: number, unavailable: "gone" | "not_shared") => piatto(i, { selectable: false, recipe: { id: null, slug: null, available: false, unavailable } });
    const { user } = open([undecided([lost(0, "gone"), lost(1, "not_shared")])]);
    const dialog = await press(user, /Da decidere, 2 opzioni/);
    await openRow(user, dialog, "Modifica");
    await user.click(within(dialog).getByRole("button", { name: "Copia in un altro giorno" }));
    expect(within(dialog).getByRole("checkbox", { name: "Piatto A (ricetta non più disponibile)" })).toBeDisabled();
    expect(within(dialog).getByRole("checkbox", { name: "Piatto B (ricetta non più condivisa con la casa)" })).toBeDisabled();
    expect(within(dialog).getByText("Nessuna di queste opzioni si può copiare.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Copia qui" })).toBeDisabled();
  });

  it("each option says who can't eat it, on its own row, without naming anyone else", async () => {
    const LUCA = "e1e1e1e1-e1e1-4e1e-8e1e-e1e1e1e1e1e1";
    const table = { present: [], absent: [], guests: [{ id: LUCA, name: "Luca", mine: true, needs: null }], size: 3 };
    const { user } = open([
      undecided([option(O1, "Carbonara", { warning: { you: ["uova"], yourGuests: [], someone: false } }), option(O2, "Frittata", { warning: { you: null, yourGuests: [LUCA], someone: true } }), option(O3, "Risotto")], { table }),
    ]);
    const dialog = await press(user, /Da decidere, 3 opzioni/);
    const [first, second, third] = within(within(dialog).getByRole("list", { name: "Opzioni (3)" })).getAllByRole("listitem");
    expect(first).toHaveTextContent("Non puoi mangiarla: contiene uova.");
    expect(second).toHaveTextContent("Luca (ospite) non può mangiarla.");
    expect(second).toHaveTextContent("Qualcuno a tavola non può mangiarla.");
    expect(third).not.toHaveTextContent("mangiarla");
    // A warning doesn't decide for anyone: it can still be chosen.
    expect(within(first!).getByRole("button", { name: "Scegli questa: Carbonara" })).toBeEnabled();
  });

  it("says nothing about choosing on a meal never decided; the alternative closes back to its word", async () => {
    const { user } = open([recipeMeal()]);
    const dialog = await press(user, /^Carbonara/);
    expect(within(dialog).queryByRole("region", { name: "Alternative" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Proponi un altro piatto" }));
    await user.click(within(dialog).getByRole("button", { name: "Lascia stare" }));
    expect(within(dialog).getByRole("button", { name: "Proponi un altro piatto" })).toHaveFocus();
    expect(within(dialog).queryByRole("heading", { name: "Come è stato deciso" })).toBeNull();
  });

  it("is read-only in «Mie» for a house meal", async () => {
    const { user } = open([undecided([option(O1, "Carbonara"), option(O2, "Risotto")], { readOnly: true, discardedCount: 2 })]);
    await screen.findByRole("button", { name: /Da decidere/ }, LAZY);
    const dialog = await press(user, /Da decidere, pasto di Casa Milano/);
    expect(within(dialog).getByRole("list", { name: "Opzioni (2)" })).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /Scegli|Ritira|Aggiungi un'opzione|Elimina/ })).toBeNull();
    expect(within(dialog).queryByText(/Opzioni scartate/)).toBeNull();
    expect(within(dialog).getByRole("link", { name: "Apri in Casa Milano" })).toBeVisible();
  });
});

describe("the engine's recipes in the sheet of the options (§9.1)", () => {
  /** Adding a recipe puts it among the options; the engine then leaves it out, as the server does. */
  const engine = (sent: unknown[], fail?: (n: number) => Response | null) => (week: { meals: Meal[] }): Record<string, Handler> => ({
    [`POST /calendars/${HOME}/suggestions`]: (init) => {
      sent.push(bodyOf(init));
      const there = new Set(week.meals[0]!.vote!.options.map((o) => o.recipe?.id));
      return json({ ...suggested(...([[GNOCCHI, "Gnocchi", "Di stagione"], [FARINATA, "Farinata"], [ZUPPA, "Zuppa"], [RISOTTO, "Risotto"], [RECIPE, "Carbonara"]] as Array<[string, string, string?]>).filter(([id]) => !there.has(id)).slice(0, 3)), hasMore: true });
    },
    [`POST /meals/${MEAL}/options`]: (init) => {
      const { recipeId } = (bodyOf(init) as { option: { recipeId: string } }).option;
      sent.push(recipeId);
      const refused = fail?.(sent.filter((x) => typeof x === "string").length);
      if (refused) return refused;
      const title = { [GNOCCHI]: "Gnocchi", [FARINATA]: "Farinata", [ZUPPA]: "Zuppa" }[recipeId]!;
      const added = option(recipeId.replaceAll("f", "e"), title, { mine: true, canWithdraw: true, recipe: { id: recipeId, slug: null, available: true, unavailable: null } });
      week.meals = [undecided([...week.meals[0]!.vote!.options, added])];
      return json({ optionId: added.id, created: true, meal: week.meals[0] }, 201);
    },
  });
  const sheet = async (dialog: HTMLElement) => within(await within(dialog).findByRole("region", { name: "Aggiungi un'opzione" }));

  it("each has «Aggiungi come opzione»; the three stay still while one adds, and the rest go in together", async () => {
    const sent: unknown[] = [];
    const { user } = open([undecided([])], engine(sent));
    const dialog = await press(user, /Nessuna opzione: proponi qualcosa/);
    const picker = await sheet(dialog);
    const list = within(await picker.findByRole("list", { name: "Proposte per questo posto" }));
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Gnocchi"), expect.stringContaining("Farinata"), expect.stringContaining("Zuppa")]);
    expect(list.getByText("Di stagione")).toBeVisible();
    // The meal's own table counts: its id goes along.
    expect(sent[0]).toEqual({ date: today, slot: "dinner", draw: 0, mealId: MEAL });
    expect(picker.getByRole("button", { name: "Aggiungi tutte e tre" })).toBeEnabled();
    await user.click(list.getByRole("button", { name: "Aggiungi come opzione: Farinata" }));
    expect(await list.findByText("Aggiunta")).toHaveFocus();
    // The server would answer three others by now; what is on screen doesn't move.
    await waitFor(() => expect(sent.filter((x) => typeof x === "object").length).toBeGreaterThan(1));
    expect(list.getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Gnocchi"), expect.stringContaining("Farinata"), expect.stringContaining("Zuppa")]);
    await user.click(picker.getByRole("button", { name: "Aggiungi tutte e due" }));
    expect(await picker.findByText("Aggiunte: Gnocchi, Zuppa.")).toBeVisible();
    expect(sent.filter((x) => typeof x === "string")).toEqual([FARINATA, GNOCCHI, ZUPPA]);
    expect(within(dialog).getByRole("heading", { name: "Aggiungi un'opzione" })).toHaveFocus();
    await waitFor(() => expect(list.getAllByText("Aggiunta")).toHaveLength(3));
    expect(picker.queryByRole("button", { name: /Aggiungi tutte/ })).toBeNull();
  });

  it("«Altre tre» says what was already seen, also what became an option meanwhile", async () => {
    const pages = [[[GNOCCHI, "Gnocchi"], [FARINATA, "Farinata"], [ZUPPA, "Zuppa"]], [[RISOTTO, "Risotto"], [RECIPE, "Carbonara"], [O1, "Pasta al forno"]], [[O2, "Farro"], [O3, "Orzo"], [GNOCCHI, "Gnocchi"]], [[ZUPPA, "Zuppa"]]] as Array<Array<[string, string]>>;
    const asked: Array<{ draw: number; seen?: string[] }> = [];
    const { user } = open([undecided([])], (week) => ({
      ...engine([])(week),
      [`POST /calendars/${HOME}/suggestions`]: (init) => {
        const body = bodyOf(init) as { draw: number; seen?: string[] };
        asked.push(body);
        return json({ ...suggested(...pages[body.draw]!), draw: body.draw, hasMore: true });
      },
    }));
    const picker = await sheet(await press(user, /Nessuna opzione: proponi qualcosa/));
    await user.click(await picker.findByRole("button", { name: "Aggiungi come opzione: Farinata" }));
    await picker.findByText("Aggiunta");
    const more = async (next: string) => {
      await user.click(picker.getByRole("button", { name: "Altre tre" }));
      await picker.findByRole("button", { name: `Aggiungi come opzione: ${next}` });
      return asked.at(-1);
    };
    const first = pages[0]!.map(([id]) => id);
    const second = pages[1]!.map(([id]) => id);
    expect(asked[0]!.seen).toBeUndefined();
    expect(await more("Risotto")).toMatchObject({ draw: 1, seen: first });
    expect(await more("Farro")).toMatchObject({ draw: 2, seen: [...first, ...second] });
    // That page brought Gnocchi back: everything had been seen, and the count starts again from it.
    expect(await more("Zuppa")).toMatchObject({ draw: 3, seen: pages[2]!.map(([id]) => id) });
  });

  it("says what went in when it stops halfway, and doesn't offer more than what fits", async () => {
    const sent: unknown[] = [];
    const { user } = open([undecided([])], engine(sent, (n) => (n === 2 ? apiError(409, "OPTIONS_FULL", "Ci sono già 6 opzioni.") : null)));
    const dialog = await press(user, /Nessuna opzione: proponi qualcosa/);
    const picker = await sheet(dialog);
    await user.click(await picker.findByRole("button", { name: "Aggiungi tutte e tre" }));
    expect(await picker.findByRole("alert")).toHaveTextContent("Aggiunta: Gnocchi. Ci sono già 6 opzioni.");
    expect(sent.filter((x) => typeof x === "string")).toEqual([GNOCCHI, FARINATA]);
    expect(roomForOptions(undecided([option(O1, "A", { mine: true }), option(O2, "B", { mine: true }), option(O3, "C")]))).toBe(2);
    expect(roomForOptions(undecided([option(O1, "A"), option(O2, "B"), option(O3, "C"), option(MEAL, "D"), option(OTHER, "E")]))).toBe(1);
  });

  it("with room for two only, the three have their own button and no «Aggiungi tutte»", async () => {
    const { user } = open([undecided([option(O1, "A", { mine: true }), option(O2, "B", { mine: true, recipe: null, kind: "free" })])], engine([]));
    const dialog = await press(user, /Da decidere, 2 opzioni/);
    await user.click(within(dialog).getByRole("button", { name: "Aggiungi un'opzione" }));
    const picker = await sheet(dialog);
    expect(await picker.findByRole("button", { name: "Aggiungi come opzione: Gnocchi" })).toBeEnabled();
    expect(picker.queryByRole("button", { name: /Aggiungi tutte/ })).toBeNull();
  });
});

describe("the photo in the week's panel", () => {
  const recipe = { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: "https://example.test/carbonara.jpg", imageAlt: "Carbonara nel piatto", categories: ["primi" as const] };

  it("is above the title with a button to the recipe, and leaves no hole when it doesn't load", async () => {
    const { user } = open([recipeMeal({ recipe })]);
    const panel = await press(user, /Carbonara/);
    const photo = within(panel).getByRole("img", { name: "Carbonara nel piatto" });
    expect(photo).toHaveAttribute("src", recipe.imageUrl);
    expect(photo.compareDocumentPosition(within(panel).getByRole("heading", { name: "Carbonara" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Apri la ricetta" })).toHaveAttribute("href", `/ricette/${RECIPE}/carbonara`);
    const frame = photo.parentElement!;
    fireEvent.error(photo);
    expect(photo).not.toBeInTheDocument();
    expect(frame).not.toBeInTheDocument();
  });

  it("a meal still to be decided has neither photo nor button", async () => {
    const { user } = open([undecided([option(O1, "Carbonara"), mineOption])]);
    const panel = await press(user, /Da decidere/);
    expect(within(panel).queryByRole("img")).toBeNull();
    expect(within(panel).queryByRole("link", { name: "Apri la ricetta" })).toBeNull();
  });
});

describe("a meal to be decided in the day view", () => {
  const DAY = `&vista=giorno&data=${today}`;
  it("is a card like the others: its title once, no picture, the options with their buttons", async () => {
    const photo = { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: "https://example.test/carbonara.jpg", imageAlt: "Carbonara", categories: ["primi" as const] };
    const { user, week } = open(
      [undecided([option(O1, "Carbonara"), mineOption], { discardedCount: 1 })],
      (w) => ({
        [`POST /meals/${MEAL}/decision`]: () => ((w.meals = [recipeMeal({ version: 1, recipe: photo, discardedCount: 1, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Bianca", inHouse: true }, tally: null, undoUntil: NOW, decidedVersion: 1 } })]), json(w.meals[0])),
      }),
      "house",
      DAY,
    );
    const card = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    expect(within(card).getByRole("heading", { level: 4, name: "Da decidere" })).toBeVisible();
    // The section keeps its own heading for screen readers only: on screen the title is there once.
    expect(within(card).getByRole("heading", { level: 5, name: "Opzioni" })).toHaveClass("visually-hidden");
    expect(within(card).queryByRole("img")).toBeNull();
    expect(card.querySelector("svg:not(.lucide)")).toBeNull();
    // Where a recipe has its photo, the vote's icon, silent.
    expect(card.querySelector("[aria-hidden=true] > .lucide-vote")).not.toBeNull();
    const options = within(within(card).getByRole("list", { name: "Opzioni (2)" }));
    expect(options.getByRole("link", { name: "Carbonara" })).toHaveAttribute("href", `/ricette/${RECIPE}/carbonara`);
    expect(options.getByRole("button", { name: "Ritira: Pizza fuori" })).toBeEnabled();
    expect(within(card).getByRole("button", { name: "Aggiungi un'opzione" })).toBeEnabled();
    expect(within(card).getByText("Opzioni scartate (1)")).toBeVisible();
    // Chosen here, the same card becomes the recipe, with its photo and «Annulla».
    await user.click(options.getByRole("button", { name: "Scegli questa: Carbonara" }));
    const decided = await screen.findByRole("article", { name: "Carbonara" });
    expect(week.meals[0]!.kind).toBe("recipe");
    expect(within(decided).getByRole("img", { name: "Carbonara" })).toHaveAttribute("src", photo.imageUrl);
    expect(within(decided).getByRole("button", { name: "Annulla" })).toHaveFocus();
  });

  it.each(["mine", "house"] as const)("put from «Aggiungi», focus goes to the new card and not to a field (%s)", async (where) => {
    const { user } = open(
      [],
      (week) => ({
        [`POST /calendars/${where === "mine" ? MINE : HOME}/meals`]: () => ((week.meals = [undecided([], where === "mine" ? personal : {})]), json(week.meals[0], 201)),
      }),
      where,
      DAY,
    );
    await user.click(await screen.findByRole("button", { name: /^Aggiungi cena/ }, LAZY));
    await user.click(await screen.findByRole("button", { name: "Metti un pasto da decidere" }));
    const card = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    await waitFor(() => expect(card).toHaveFocus());
    // In one's own calendar nobody votes: only the text.
    expect(card.querySelector(".lucide-vote") !== null).toBe(where === "house");
    expect(screen.queryByRole("dialog")).toBeNull();
    // It stays there once the engine's three have come.
    await within(card).findByRole("region", { name: "Aggiungi un'opzione" });
    expect(card).toHaveFocus();
  });

  it("an API of before, without the count of the discarded, shows no «Opzioni scartate»", async () => {
    const old = { discardedCount: undefined } as unknown as Partial<Meal>;
    open([undecided([option(O1, "Carbonara")], old)], undefined, "house", DAY);
    await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    expect(screen.queryByText(/Opzioni scartate/)).toBeNull();
    cleanup();
    open([recipeMeal(old)], undefined, "house", DAY);
    const card = await screen.findByRole("article", { name: "Carbonara" }, LAZY);
    expect(screen.queryByText(/Opzioni scartate/)).toBeNull();
    expect(within(card).queryByRole("heading", { level: 3, name: /deciso|Opzioni/ })).toBeNull();
  });

  it("an option's title and its short actions are as big as a finger", async () => {
    open([undecided([option(O1, "Carbonara"), mineOption])], undefined, "house", DAY);
    const card = within(await screen.findByRole("article", { name: "Da decidere" }, LAZY));
    expect(own.optionLink).toBeTruthy();
    expect(card.getByRole("link", { name: "Carbonara" })).toHaveClass(own.optionLink!);
    expect(card.getByRole("button", { name: "Ritira: Pizza fuori" })).toHaveClass(own.optionAction!);
  });

  it("without options opens on what to propose; in «Mie» a house one is read, not changed", async () => {
    open([undecided([])], undefined, "house", DAY);
    const card = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    expect(within(card).getByText("Nessuna opzione: proponi qualcosa.")).toBeVisible();
    expect(within(card).getByRole("region", { name: "Aggiungi un'opzione" })).toBeVisible();
    cleanup();
    open([undecided([option(O1, "Carbonara"), option(O2, "Risotto")], { readOnly: true })], undefined, "mine", DAY);
    const read = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    expect(within(within(read).getByRole("list", { name: "Opzioni (2)" })).getAllByRole("listitem")).toHaveLength(2);
    expect(within(read).queryByRole("button", { name: /Scegli|Ritira|Aggiungi/ })).toBeNull();
    expect(within(read).getByRole("link", { name: "Apri in Casa Milano" })).toBeVisible();
  });
});

describe("what the page says about options", () => {
  it("names the limits, the choice and what a deletion takes along", () => {
    const mine = Array.from({ length: 4 }, (_, i) => option(`${i}`, `${i}`, { mine: true }));
    expect(addingProblem(undecided(mine))).toMatch(/Hai già proposto 4 opzioni/);
    expect(addingProblem(undecided(mine, personal))).toBeNull();
    expect(addingProblem(undecided([...mine, option("5", "5"), option("6", "6")]))).toMatch(/Ci sono già 6 opzioni/);
    expect(decidedLabel({ how: "chosen", by: null })).toBe("Scelto tra le tue opzioni.");
    expect(deleteLines(recipeMeal())).toEqual([]);
    expect(deleteLines(recipeMeal({ comments: { count: 1, unread: 0, unreadWritten: 0, open: true } })).join(" ")).toBe("C'è 1 commento: sparisce con il pasto. Con «Annulla» tornano anche loro.");
    expect(deleteLines(recipeMeal({ discardedCount: 2 }))[0]).toBe("Le opzioni scartate spariscono con il pasto.");
    expect(copyNeedsChoice(undecided([option(O1, "A", { selectable: false })]))).toBe(true);
    expect(copyNeedsChoice(undecided([option(O1, "A")]))).toBe(false);
    expect(optionsPreview(undecided([], { vote: { ...undecided([]).vote!, open: false } }))).toBe("Nessuna opzione");
  });

  it("writes the lines of the system, and a neutral one for what it doesn't know", () => {
    const base = { kind: "system", author: { name: "Giulia", inHouse: true }, moved: null, previousTitle: null, vote: null } as unknown as MealComment;
    const line = (vote: MealComment["vote"]) => systemLine({ ...base, kind: vote!.kind, vote });
    expect(systemLine(base)).toBe("Aggiornamento del pasto.");
    expect(line({ kind: "vote_opened", round: 1, optionId: O1, title: "Vellutata" })).toBe("Giulia ha proposto un'alternativa: Vellutata.");
    expect(line({ kind: "meal_undecided", round: 1 })).toBe("Giulia ha messo il pasto da decidere.");
    expect(line({ kind: "option_added", round: 1, optionId: O1, title: "Risotto" })).toBe("Giulia ha proposto: Risotto.");
    expect(line({ kind: "decided", round: 1, optionId: O1, title: "Risotto", how: "chosen", votes: null, tableMembers: null })).toBe("Giulia ha scelto: Risotto.");
    const byItself = { round: 1, optionId: O1, title: "Risotto", how: "deadline" as const };
    expect(line({ kind: "decided", ...byItself, votes: 3, tableMembers: 3 })).toBe("Deciso alla scadenza: Risotto, 3 voti su 3.");
    expect(line({ kind: "decided", ...byItself, votes: 1, tableMembers: 2 })).toBe("Deciso alla scadenza: Risotto, 1 voto su 2.");
    expect(line({ kind: "vote_unresolved", round: 1, reason: "no_votes" })).toBe("Scadenza passata senza voti: decidete voi.");
    expect(line({ kind: "vote_unresolved", round: 1, reason: "tie" })).toBe("Pari alla scadenza: decidete voi.");
    expect(line({ kind: "vote_unresolved", round: 1, reason: "unavailable" })).toMatch(/non si possono più scegliere: decidete voi\.$/);
    expect(line({ kind: "decision_undone", round: 1 })).toBe("Giulia ha annullato la scelta: si torna a votare.");
  });
});

describe("«Mi va» and the deadline on the page (step 4b)", () => {
  // Thirty days on: the evening before and the morning are both ahead whatever the hour the tests run.
  const far = addDays(today, 30);
  const farWeek = `&settimana=${addDays(far, -((new Date(`${far}T12:00:00Z`).getUTCDay() + 6) % 7))}`;
  const eve = zonedHour(addDays(far, -1), 20).toISOString();

  it("«Mi va» shows at once, sends a value and keeps the row under the finger where it was", async () => {
    const sent: unknown[] = [];
    let answer: (r: Response) => void = () => {};
    const before = inVote([option(O1, "Carbonara", { votes: votes() }), option(O2, "Risotto", { votes: votes() })], { awaitingMyVote: true });
    const after = inVote([option(O2, "Risotto", { votes: votes("Bianca"), standing: "leading" }), option(O1, "Carbonara", { votes: votes() })]);
    const { user, week } = open([before], () => ({
      [`PUT /meals/${MEAL}/options/${O2}/vote`]: (init) => {
        sent.push(bodyOf(init));
        return new Promise<Response>((resolve) => (answer = resolve));
      },
    }));
    const dialog = await press(user, /Da decidere, 2 opzioni.*da votare/);
    expect(within(dialog).getByText("Tocca «Mi va» su tutte quelle che ti vanno bene.")).toBeVisible();
    // Without one ahead the page suggests nothing (the wheel is step 4c).
    expect(within(dialog).queryByRole("button", { name: /^Scegli (Carbonara|Risotto)$/ })).toBeNull();
    const chip = () => within(dialog).getByRole("button", { name: /^Mi va: Risotto/ });
    expect(chip()).toHaveAttribute("aria-pressed", "false");
    expect(chip()).toHaveAccessibleName("Mi va: Risotto, nessun voto");
    const lines = within(within(dialog).getByRole("list", { name: "Opzioni (2)" })).getAllByRole("listitem").map((r) => r.querySelectorAll("p").length);
    expect(within(dialog).getAllByText("Nessun voto")).toHaveLength(2);
    await user.click(chip());
    expect(chip()).toHaveAttribute("aria-pressed", "true");
    expect(chip()).toHaveTextContent("✓");
    // Still being sent: another tap does nothing, and focus stays.
    await user.click(chip());
    expect(chip()).toHaveFocus();
    expect(sent).toEqual([{ approve: true }]);
    week.meals = [after];
    answer(json(after));
    await waitFor(() => expect(chip()).toHaveAccessibleName("Mi va: Risotto, 1 voto"));
    const rows = within(within(dialog).getByRole("list", { name: "Opzioni (2)" })).getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("link").textContent)).toEqual(["Carbonara", "Risotto"]);
    // Nobody had voted for less lines before, nobody has more now: the rows don't move under the finger.
    expect(rows.map((r) => r.querySelectorAll("p").length)).toEqual(lines);
    expect(rows[1]).toHaveTextContent("In testa");
    expect(rows[1]).toHaveTextContent("Mi va: Tu");
    expect(within(dialog).getByRole("button", { name: "Scegli Risotto" })).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Scegli questa: Risotto" })).toBeVisible();
  });

  it("a vote refused goes back, with the reason", async () => {
    const { user } = open([inVote([option(O1, "Carbonara", { votes: votes("Giulia") })])], () => ({
      [`PUT /meals/${MEAL}/options/${O1}/vote`]: () => apiError(409, "VOTE_CLOSED", "Il voto è chiuso: il pasto è già deciso."),
    }));
    const dialog = await press(user, /Da decidere/);
    await user.click(within(dialog).getByRole("button", { name: /^Mi va: Carbonara/ }));
    expect(await within(dialog).findByText("Il voto è chiuso: il pasto è già deciso.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: /^Mi va: Carbonara/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("a vote pressed after the deadline leaves the focus on how it was decided, not nowhere", async () => {
    const { user, week } = open([inVote([option(O1, "Carbonara", { votes: votes("Giulia") }), option(O2, "Risotto", { votes: votes() })])], (w) => ({
      [`PUT /meals/${MEAL}/options/${O2}/vote`]: () => {
        w.meals = [recipeMeal({ version: 1, discardedCount: 1, decided: { round: 1, how: "deadline", at: NOW, by: null, tally: { votes: 1, members: 2 }, undoUntil: NOW, decidedVersion: 1 } })];
        return apiError(409, "VOTE_CLOSED", "Il voto è chiuso: il pasto è già deciso.");
      },
    }));
    const dialog = await press(user, /Da decidere/);
    within(dialog).getByRole("button", { name: /^Mi va: Risotto/ }).focus();
    await user.keyboard("{Enter}");
    expect(await within(dialog).findByRole("heading", { name: "Come è stato deciso" })).toHaveFocus();
    expect(within(dialog).getByText("Il voto è chiuso: il pasto è già deciso.")).toBeVisible();
    expect(week.meals[0]!.decided!.how).toBe("deadline");
  });

  it("asks before choosing against the vote and before withdrawing what others voted for", async () => {
    const calls: string[] = [];
    const against = option(O2, "Vellutata", { votes: votes("Giulia", { name: "Bianca", proposer: true }), mine: true, canWithdraw: true });
    const { user } = open([inVote([option(O1, "Risotto", { votes: votes("Bianca", "Giulia", "Anna"), standing: "leading" }), against])], () => ({
      [`POST /meals/${MEAL}/decision`]: (init) => (calls.push(JSON.stringify(bodyOf(init))), json(recipeMeal({ title: "Vellutata" }))),
      [`DELETE /meals/${MEAL}/options/${O2}`]: () => (calls.push("withdraw"), new Response(null, { status: 204 })),
    }));
    const dialog = await press(user, /Da decidere/);
    const choose = within(dialog).getByRole("button", { name: "Scegli questa: Vellutata" });
    await user.click(choose);
    expect(choose).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText("Risotto ha 3 voti, Vellutata 2. Scegliere Vellutata lo stesso?")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Lascia stare" }));
    expect(calls).toEqual([]);
    expect(choose).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Ritira: Vellutata" }));
    expect(within(dialog).getByText("Giulia l'aveva votata. Ritirarla? Resta tra le scartate.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Ritira lo stesso" }));
    await waitFor(() => expect(calls).toEqual(["withdraw"]));
    await user.click(await within(dialog).findByRole("button", { name: "Scegli questa: Vellutata" }));
    await user.click(within(dialog).getByRole("button", { name: "Scegli lo stesso" }));
    await waitFor(() => expect(calls.at(-1)).toBe(JSON.stringify({ optionId: O2, expectedRound: 1 })));
  });

  it("says when it closes, and anyone changes it", async () => {
    const sent: unknown[] = [];
    const meal = inVote([option(O1, "Carbonara", { votes: votes("Bianca"), standing: "leading" })], { closeRule: "evening_before", closesAt: eve }, { date: far, version: 4 });
    const manual = { ...meal, version: 5, vote: { ...meal.vote!, closeRule: "manual" as const, closesAt: null } };
    const { user } = open(
      [meal],
      (week) => ({
        [`PATCH /meals/${MEAL}`]: (init) => {
          sent.push(bodyOf(init));
          week.meals = [manual];
          return json(manual);
        },
      }),
      "house",
      farWeek,
    );
    const dialog = await press(user, /Da decidere, 1 opzione: Carbonara, si decide \w{3} 20:00/);
    expect(within(dialog).getByText(/^Si decide da solo (lunedì|martedì|mercoledì|giovedì|venerdì|sabato|domenica) \d+ alle 20:00\.$/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Cambia la scadenza" }));
    await user.click(within(dialog).getByRole("button", { name: /Quando si decide/ }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([expect.stringMatching(/^La sera prima \(\S+ alle 20:00\)/), expect.stringMatching(/^La mattina stessa \(\S+ alle 10:00\)/), "Decidiamo a mano"]);
    await user.click(screen.getByRole("option", { name: "Decidiamo a mano" }));
    await waitFor(() => expect(sent).toEqual([{ expectedVersion: 4, closeRule: "manual" }]));
    expect((await within(dialog).findAllByText("Lo decidete voi: nessuna scadenza.")).length).toBeGreaterThan(0);
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Cambia la scadenza" })).toHaveFocus());
  });

  it("while the server is closing one reads, without buttons", async () => {
    const { user } = open([inVote([option(O1, "Carbonara", { votes: votes("Giulia"), standing: "leading" })], { closeRule: "evening_before", closesAt: NOW, closing: true, open: false })]);
    const dialog = await press(user, /si sta decidendo/);
    expect(within(dialog).getByText("Si sta decidendo…")).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /Mi va|Cambia la scadenza|Aggiungi un'opzione/ })).toBeNull();
    expect(within(dialog).queryByText(/Il giorno è passato/)).toBeNull();
    expect(dialog).toHaveTextContent("1 voto");
  });

  it("after a move past its time says one decides by hand", async () => {
    const meal = inVote([option(O1, "Carbonara", { votes: votes("Bianca") })], { closeRule: "evening_before", closesAt: eve }, { date: far });
    const { user } = open([meal], () => ({ [`PATCH /meals/${MEAL}`]: () => json({ ...meal, slot: "lunch", vote: { ...meal.vote!, closeRule: "manual", closesAt: null } }) }), "house", farWeek);
    const dialog = await press(user, /Da decidere/);
    await user.click(within((await openRow(user, dialog, "Modifica")).content).getByRole("button", { name: "Sposta in un altro giorno" }));
    await user.click(within(dialog).getByRole("button", { name: /^(Cena )?Pasto$|Pasto/ }));
    await user.click(await screen.findByRole("option", { name: "Pranzo" }));
    await user.click(within(dialog).getByRole("button", { name: "Sposta qui" }));
    expect(await within(dialog).findByText(/^Spostato a pranzo .*La scadenza era già passata: lo decidete voi\.$/)).toBeVisible();
  });

  it("on top of the house's week: how many to decide, whose vote is missing, and what was left behind", async () => {
    const first = inVote([option(O1, "Carbonara", { votes: votes("Bianca") })]);
    const second = inVote([option(O2, "Risotto", { votes: votes("Giulia") })], { awaitingMyVote: true }, { id: OTHER, position: 1 });
    const { user } = open([first, second], () => ({ [`GET /meals/${OTHER}/comments`]: () => json({ items: [], count: 0, open: true, full: false }) }), "house", "", [{ mealId: MEAL, date: "2026-12-17", slot: "dinner" }]);
    expect(await screen.findByText("2 pasti da decidere questa settimana, 1 aspetta il tuo voto", undefined, LAZY)).toBeVisible();
    expect(screen.getByText("Giovedì cena è rimasta da decidere")).toBeVisible();
    expect(screen.getByRole("button", { name: "Decidi: Giovedì cena è rimasta da decidere" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Vedi il pasto da decidere" }));
    expect(within(await screen.findByRole("dialog")).getByRole("button", { name: /^Mi va: Risotto/ })).toBeVisible();
  });

  it("a meal to vote in another week is on top too, and «Vedi» goes there", async () => {
    const next = inVote([option(O1, "Carbonara", { votes: votes("Giulia") })], { awaitingMyVote: true }, { date: addDays(today, 7) });
    const { user } = open([next], undefined, "house", "", [], { toDecide: { total: 1, awaiting: 1, first: { mealId: MEAL, date: next.date } } });
    expect(await screen.findByText("1 pasto da decidere in un'altra settimana, 1 aspetta il tuo voto", undefined, LAZY)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Vedi il pasto da decidere" }));
    expect(await within(await screen.findByRole("dialog", undefined, LAZY)).findByRole("button", { name: /^Mi va: Carbonara/ })).toBeVisible();
    expect(screen.getByText("1 pasto da decidere questa settimana, 1 aspetta il tuo voto")).toBeInTheDocument();
  });

  it("from the page Casa one lands on that meal, open, in its week", async () => {
    const next = inVote([option(O1, "Carbonara", { votes: votes("Giulia") })], { awaitingMyVote: true }, { date: addDays(today, 7) });
    const { user } = open([next], undefined, "house", "", [], { firstToDecide: { mealId: MEAL, date: next.date }, path: "/casa" });
    await user.click(await screen.findByRole("link", { name: "Pasti da decidere nel calendario" }, LAZY));
    const dialog = await screen.findByRole("dialog", undefined, LAZY);
    expect(within(dialog).getByRole("button", { name: /^Mi va: Carbonara/ })).toBeVisible();
    // Closed, it stays closed: the address doesn't ask for it any more.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("in the day view «Vedi» goes to the card of the other day, without a panel", async () => {
    const day = addDays(today, 1);
    const next = inVote([option(O1, "Carbonara", { votes: votes("Giulia") })], { awaitingMyVote: true }, { date: day });
    const { user } = open([next], undefined, "house", `&vista=giorno&data=${today}`, [], { toDecide: { total: 1, awaiting: 1, first: { mealId: MEAL, date: day } } });
    await user.click(await screen.findByRole("button", { name: "Vedi il pasto da decidere" }, LAZY));
    const card = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    await waitFor(() => expect(card).toHaveFocus());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the grid says the time alone, and a reader hears the sentence; a tie and a missing vote too", async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const tied = inVote([option(O1, "Carbonara", { votes: votes("Giulia"), standing: "tied" }), option(O2, "Risotto", { votes: votes("Anna"), standing: "tied" })], { closeRule: "evening_before", closesAt: eve, awaitingMyVote: true }, { date: far });
    open([tied], undefined, "house", farWeek);
    const tile = await screen.findByRole("button", { name: /^Da decidere, 2 opzioni: Carbonara · Risotto, si decide \w{3} 20:00, pari, da votare/ }, LAZY);
    expect(tile).toHaveTextContent(/2 opzioni\w{3} 20:00PariDa votare/);
    expect(tile).not.toHaveTextContent("si decide");
  });

  it("how many to decide: this week, elsewhere, both; in the day view only the ones of other days", () => {
    const here = inVote([option(O1, "Carbonara", { votes: votes() })], { awaitingMyVote: true });
    const first = { mealId: OTHER, date: addDays(today, 7) };
    const text = (meals: Meal[], ahead: CalendarDays["toDecide"], daily = false) => undecidedNews(meals, today, ahead, daily)?.text ?? null;
    expect(text([here], undefined)).toBe("1 pasto da decidere questa settimana, 1 aspetta il tuo voto");
    expect(text([here], { total: 3, awaiting: 2, first })).toBe("3 pasti da decidere, 2 aspettano il tuo voto");
    expect(text([], { total: 2, awaiting: 0, first })).toBe("2 pasti da decidere nelle altre settimane");
    expect(text([], { total: 0, awaiting: 0, first: null })).toBeNull();
    expect(text([here], { total: 1, awaiting: 1, first: { mealId: MEAL, date: today } }, true)).toBeNull();
    expect(text([here], { total: 2, awaiting: 1, first }, true)).toBe("2 pasti da decidere, 1 aspetta il tuo voto");
  });

  it("in «Mie» a house meal says who voted and has nothing to press; one's own has no votes", async () => {
    const { user } = open([inVote([option(O1, "Carbonara", { votes: votes("Giulia", { name: "Anna", counts: false }) })], { awaitingMyVote: true }, { readOnly: true })], undefined, "mine");
    const dialog = await press(user, /da votare/);
    expect(dialog).toHaveTextContent("1 voto");
    expect(dialog).toHaveTextContent("Mi va: Giulia, Anna (non c'è)");
    expect(within(dialog).queryByRole("button", { name: /Mi va/ })).toBeNull();
    // The line on top is of the house's calendar.
    expect(screen.queryByText(/da decidere questa settimana/)).toBeNull();
  });

  it("with an API of before, after a rollback, the page works without votes and deadline", async () => {
    const { votes: _v, standing: _s, ...old } = option(O1, "Carbonara");
    const meal = undecided([old as MealOption, { ...old, id: O2, title: "Risotto" } as MealOption]);
    const { user } = open([{ ...meal, vote: { round: 1, open: true, options: meal.vote!.options } as unknown as Meal["vote"] }], undefined, "house", "", undefined as never);
    const dialog = await press(user, /Da decidere, 2 opzioni/);
    expect(within(dialog).getByRole("button", { name: "Scegli questa: Carbonara" })).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: /Mi va|Cambia la scadenza/ })).toBeNull();
  });

  it("the words: who counts, against the vote, withdrawing, the choices of the deadline, what is left", () => {
    expect([voterLabel({ name: "Giulia", inHouse: true, counts: false }), voterLabel({ name: "Marco", inHouse: false, counts: false }), voterLabel({ name: "Bianca", inHouse: true, me: true, counts: false })]).toEqual(["Giulia (non c'è)", "Marco (non è più in casa)", "Tu (non ci sei)"]);
    const [a, b, c] = [option(O1, "Risotto", { votes: votes("Anna", "Giulia") }), option(O2, "Gricia", { votes: votes("Anna", "Marco") }), option(O3, "Zuppa", { votes: votes() })];
    const m = undecided([a!, b!, c!]);
    expect([againstVote(m, a!), againstVote(m, c!)]).toEqual([null, "Risotto e Gricia hanno 2 voti, Zuppa nessuno. Scegliere Zuppa lo stesso?"]);
    const giulia = { name: "Giulia", proposer: true };
    expect(withdrawQuestion(option(O1, "X", { mine: true, votes: votes({ name: "Bianca", proposer: true }, "Giulia", "Anna") }))).toBe("Giulia e Anna l'avevano votata. Ritirarla? Resta tra le scartate.");
    expect(withdrawQuestion(option(O1, "X", { votes: votes(giulia, "Bianca") }))).toBe("L'avevi votata anche tu. Toglierla? Resta tra le scartate.");
    expect(withdrawQuestion(option(O1, "X", { votes: votes(giulia, "Bianca", "Anna") }))).toBe("Tu e Anna l'avevate votata. Toglierla? Resta tra le scartate.");
    expect(withdrawQuestion(option(O1, "X", { votes: votes(giulia) }))).toBeNull();
    // Another Giulia, in the house after the one who proposed it: her vote is not the proposer's.
    expect(withdrawQuestion(option(O1, "X", { votes: votes({ ...giulia, inHouse: false, counts: false }, "Giulia") }))).toBe("Giulia l'aveva votata. Toglierla? Resta tra le scartate.");
    const at = new Date("2026-12-23T19:30:00Z");
    expect(deadlineChoices({ date: "2026-12-24", slot: "dinner" }, at).map((o) => [o.label, o.disabled])).toEqual([["La sera prima (già passata)", true], ["La mattina stessa (giovedì alle 10:00)", false], ["Decidiamo a mano", false]]);
    expect(deadlineChoices({ date: "2026-12-24", slot: "breakfast" }, at).map((o) => o.value)).toEqual(["evening_before", "manual"]);
    expect(leftUndecidedLine({ date: "2026-12-17", slot: "lunch" }, 2)).toBe("Giovedì pranzo è rimasto da decidere, e altri 2 pasti");
    expect(decidedLabel({ how: "vote", by: null, tally: { votes: 3, members: 3 } })).toBe("Deciso col voto: 3 voti su 3.");
    expect(decidedLabel({ how: "deadline", by: null })).toBe("Deciso alla scadenza.");
    expect(deleteLines(undecided([a!, b!, c!]))[0]).toBe("C'è un voto aperto con 3 opzioni: sparisce con il pasto.");
    expect(deleteLines(undecided([a!], personal))[0]).toBe("C'è una scelta aperta con 1 opzione: sparisce con il pasto.");
  });
});
