import type { CalendarDays, CalendarSuggestionsResponse, CalendarSummary, HistoricalOption, Meal, MealComment, MealOption, OptionHistory, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, zonedDate } from "@boh/domain";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { openRow } from "./test-rows.ts";
import { addingProblem, copyNeedsChoice, decidedLabel, deleteLines, optionsPreview, roomForOptions } from "./choice.ts";
import { systemLine } from "./data.ts";
import own from "./options.module.css";

/** Step 4a (docs/algoritmi/calendario-proposte.md §12): the meal to be decided on the page, in a house and in «Mie». */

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
const house = { id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2, newCalendarComments: 0 };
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
  vote: { round: 1, open: true, options },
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

/** The page on a week whose meals the handlers change through `week.meals`. */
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
    } satisfies CalendarDays);
  };
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: where === "house" ? [house] : [], maxHouses: 3 }),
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
  renderRoutes(routes, `/calendario?${where === "house" ? `casa=${HOUSE}` : ""}${view}`);
  return { fetchMock, week, user: userEvent.setup() };
}
const press = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  await user.click(await screen.findByRole("button", { name }, LAZY));
  return screen.findByRole("dialog");
};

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
    for (const label of ["Sposta", "Scambia con un altro pasto", "Copia in un altro giorno", "Elimina"]) expect(within(dialog).getByRole("button", { name: label })).toBeEnabled();
  });

  it("chooses an option, keeps «Annulla» on the decided meal and takes the choice back", async () => {
    const before = undecided([option(O1, "Carbonara"), mineOption]);
    const undone: string[] = [];
    const { user, fetchMock } = open([before], (week) => ({
      [`POST /meals/${MEAL}/decision`]: () => {
        week.meals = [recipeMeal({ version: 1, discardedCount: 1, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Bianca", inHouse: true }, undoUntil: NOW, decidedVersion: 1 } })];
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
    expect(within((await openRow(user, dialog, "Modifica")).content).getByRole("button", { name: "Proponi un'alternativa" })).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Annulla" }));
    expect(await within(dialog).findByText("Scelta annullata: il pasto è di nuovo da decidere.")).toBeVisible();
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
    await openRow(user, dialog, "Modifica");
    await user.click(within(dialog).getByRole("button", { name: "Proponi un'alternativa" }));
    expect(within(dialog).getByRole("heading", { name: "Proponi un'alternativa" })).toHaveFocus();
    await user.type(within(dialog).getAllByRole("textbox", { name: "Voce libera" })[0]!, "Pizza fuori");
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    expect(await within(dialog).findByText("Hai proposto Pizza fuori: ora il pasto è da decidere.")).toBeVisible();
    expect(sent).toEqual({ expectedVersion: 3, option: { kind: "free", text: "Pizza fuori" } });
    expect(await within(dialog).findByRole("list", { name: "Opzioni (2)" })).toBeVisible();
    expect(within(dialog).queryByRole("heading", { name: "Proponi un'alternativa" })).toBeNull();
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
    const day = new Date(`${today}T12:00:00Z`).getUTCDate();
    await user.click(await screen.findByRole("button", { name: new RegExp(`^Aggiungi cena, \\S+ ${day}$`) }, LAZY));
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
    expect(notes.getByText("Tu", { exact: true })).toBeVisible();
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
    await user.click(within(dialog).getByRole("button", { name: "Elimina" }));
    expect(within(dialog).getByText("C'è una scelta aperta con 5 opzioni: sparisce con il pasto. Con «Annulla» torna tutto.")).toBeVisible();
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
    await openRow(user, dialog, "Modifica");
    await user.click(within(dialog).getByRole("button", { name: "Proponi un'alternativa" }));
    await user.click(within(dialog).getByRole("button", { name: "Lascia stare" }));
    expect(within(dialog).getByRole("button", { name: "Proponi un'alternativa" })).toHaveFocus();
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

describe("a meal to be decided in the day view", () => {
  const DAY = `&vista=giorno&data=${today}`;
  it("is a card like the others: its title once, a neutral picture, the options with their buttons", async () => {
    const photo = { id: RECIPE, available: true, unavailable: null, slug: "carbonara", yieldInServings: true, imageUrl: "https://example.test/carbonara.jpg", imageAlt: "Carbonara", categories: ["primi" as const] };
    const { user, week } = open(
      [undecided([option(O1, "Carbonara"), mineOption], { discardedCount: 1 })],
      (w) => ({
        [`POST /meals/${MEAL}/decision`]: () => ((w.meals = [recipeMeal({ version: 1, recipe: photo, discardedCount: 1, decided: { round: 1, how: "chosen", at: NOW, by: { name: "Bianca", inHouse: true }, undoUntil: NOW, decidedVersion: 1 } })]), json(w.meals[0])),
      }),
      "house",
      DAY,
    );
    const card = await screen.findByRole("article", { name: "Da decidere" }, LAZY);
    expect(within(card).getByRole("heading", { level: 4, name: "Da decidere" })).toBeVisible();
    // The section keeps its own heading for screen readers only: on screen the title is there once.
    expect(within(card).getByRole("heading", { level: 5, name: "Opzioni" })).toHaveClass("visually-hidden");
    expect(within(card).queryByRole("img")).toBeNull();
    expect(card.querySelector("svg")).not.toBeNull();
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
    expect(optionsPreview(undecided([], { vote: { round: 1, open: false, options: [] } }))).toBe("Nessuna opzione");
  });

  it("writes the lines of the system, and a neutral one for what it doesn't know", () => {
    const base = { kind: "system", author: { name: "Giulia", inHouse: true }, moved: null, previousTitle: null, vote: null } as unknown as MealComment;
    const line = (vote: MealComment["vote"]) => systemLine({ ...base, kind: vote!.kind, vote });
    expect(systemLine(base)).toBe("Aggiornamento del pasto.");
    expect(line({ kind: "vote_opened", round: 1, optionId: O1, title: "Vellutata" })).toBe("Giulia ha proposto un'alternativa: Vellutata.");
    expect(line({ kind: "meal_undecided", round: 1 })).toBe("Giulia ha messo il pasto da decidere.");
    expect(line({ kind: "option_added", round: 1, optionId: O1, title: "Risotto" })).toBe("Giulia ha proposto: Risotto.");
    expect(line({ kind: "decided", round: 1, optionId: O1, title: "Risotto", how: "chosen", votes: null, tableMembers: null })).toBe("Giulia ha scelto: Risotto.");
    expect(line({ kind: "decision_undone", round: 1 })).toBe("Giulia ha annullato la scelta: il pasto è di nuovo da decidere.");
  });
});
