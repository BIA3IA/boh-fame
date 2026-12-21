import type { CalendarDays, CalendarSummary, Meal, MealComment, MealCommentList } from "@boh/contracts";
import { addDays, daysFrom, zonedDate } from "@boh/domain";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { systemLine } from "./data.ts";

/**
 * Step 4a0 (docs/algoritmi/calendario-proposte.md §14, A.1): rollback compatibility for
 * «Pasto da decidere». An undecided meal renders read-only in the week and in its panel
 * without edit/move/swap/copy/delete buttons, and future 4a system comment lines render a
 * neutral fallback text instead of failing or showing empty lines.
 */

const MINE = "11111111-1111-4111-8111-111111111111";
const HOME = "33333333-3333-4333-8333-333333333333";
const HOUSE = "44444444-4444-4444-8444-444444444444";
const UNDECIDED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NORMAL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const C2 = "c2c2c2c2-c2c2-4c2c-8c2c-c2c2c2c2c2c2";
const C3 = "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3";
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
const house = { id: HOUSE, name: "Casa Milano", role: "admin", memberCount: 2, newCalendarComments: 1 };
const today = zonedDate(new Date());

const calendars: CalendarSummary[] = [
  { id: MINE, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
  { id: HOME, owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, version: 0 },
];

const undecidedMeal: Meal = {
  id: UNDECIDED,
  calendarId: HOME,
  date: today,
  slot: "dinner",
  position: 0,
  kind: "undecided",
  title: "Da decidere",
  recipe: null,
  servings: 2,
  followTable: true,
  note: "Qualcosa di leggero",
  createdBy: { name: "Bianca", inHouse: true },
  table: {
    present: [
      { memberId: "m1", name: "Bianca", inHouse: true, me: true },
      { memberId: "m2", name: "Giulia", inHouse: true, me: false },
    ],
    absent: [],
    guests: [],
    size: 2,
  },
  warning: null,
  comments: { count: 1, unread: 1, open: true },
  readOnly: false,
  houseId: HOUSE,
  houseName: "Casa Milano",
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
};

const normalMeal: Meal = {
  ...undecidedMeal,
  id: NORMAL,
  position: 1,
  kind: "free",
  title: "Pizza fuori",
  servings: null,
  followTable: false,
  note: null,
  comments: { count: 0, unread: 0, open: true },
};

const commentList: MealCommentList = {
  items: [
    {
      id: C1,
      mealId: UNDECIDED,
      kind: "vote_opened",
      author: { name: "Giulia", me: false, inHouse: true },
      body: null,
      moved: null,
      previousTitle: null,
      removed: null,
      edited: false,
      createdAt: NOW,
      unread: false,
      canEdit: false,
      canDelete: false,
      canRemove: false,
      version: 0,
    },
    {
      id: C2,
      mealId: UNDECIDED,
      kind: "text",
      author: { name: "Giulia", me: false, inHouse: true },
      body: "Bon, mi va tutto",
      moved: null,
      previousTitle: null,
      removed: null,
      edited: false,
      createdAt: NOW,
      unread: true,
      canEdit: false,
      canDelete: false,
      canRemove: true,
      version: 0,
    },
    {
      id: C3,
      mealId: UNDECIDED,
      kind: "system",
      author: { name: null, me: false, inHouse: false },
      body: null,
      moved: null,
      previousTitle: null,
      removed: null,
      edited: false,
      createdAt: NOW,
      unread: false,
      canEdit: false,
      canDelete: false,
      canRemove: false,
      version: 0,
    },
  ],
  count: 1,
  open: true,
  full: false,
};

function daysFor(calendar: CalendarSummary, url: string, meals: Meal[]): CalendarDays {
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
    unreadComments: calendar.owner.kind === "house" ? { total: 1, first: { mealId: UNDECIDED, date: today } } : null,
  };
}

beforeEach(() => {
  localStorage.clear();
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

describe("calendar rollback compatibility for undecided meals (step 4a0)", () => {
  it("renders an undecided meal read-only in the week and panel, with future system comments", async () => {
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [house], maxHouses: 3 }),
      "GET /calendars": () => json({ items: calendars }),
      [`GET /calendars/${MINE}/days`]: (_init, url) => json(daysFor(calendars[0]!, url, [])),
      [`GET /calendars/${HOME}/days`]: (_init, url) => json(daysFor(calendars[1]!, url, [undecidedMeal, normalMeal])),
      [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
      [`GET /meals/${UNDECIDED}/comments`]: () => json(commentList),
      [`PUT /meals/${UNDECIDED}/comments/read`]: () => json({ ok: true }),
    });
    renderRoutes(routes, `/calendario?casa=${HOUSE}`);

    const undecidedBtn = await screen.findByRole("button", { name: /Da decidere, in sola lettura/ }, LAZY);
    expect(undecidedBtn).toHaveTextContent("Da decidere");
    expect(undecidedBtn).toHaveTextContent("In sola lettura");

    const user = userEvent.setup();
    await user.click(undecidedBtn);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Da decidere")).toBeInTheDocument();
    expect(within(dialog).getByText("Questo pasto è ancora da decidere e non si può modificare in questa versione.")).toBeInTheDocument();
    expect(within(dialog).getByText("Qualcosa di leggero")).toBeInTheDocument();

    // No mutation buttons that would fail with 409 MEAL_UNDECIDED.
    for (const label of ["Salva", "Sposta", "Scambia con…", "Copia in…", "Elimina", "Non ci sono", "Aggiungi un ospite"]) {
      expect(within(dialog).queryByRole("button", { name: label })).not.toBeInTheDocument();
    }

    // Existing text comment and future 4a system rows render cleanly.
    expect(await within(dialog).findByText("Bon, mi va tutto")).toBeInTheDocument();
    expect(within(dialog).getAllByText(/Aggiornamento del pasto\./)).toHaveLength(2);
  });

  it("disables undecided meals as swap targets when swapping another meal", async () => {
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /houses": () => json({ items: [house], maxHouses: 3 }),
      "GET /calendars": () => json({ items: calendars }),
      [`GET /calendars/${MINE}/days`]: (_init, url) => json(daysFor(calendars[0]!, url, [])),
      [`GET /calendars/${HOME}/days`]: (_init, url) => json(daysFor(calendars[1]!, url, [undecidedMeal, normalMeal])),
      [`GET /houses/${HOUSE}/recipe-shares`]: () => json({ items: [] }),
      [`GET /meals/${NORMAL}/comments`]: () => json({ items: [], count: 0, open: true, full: false }),
    });
    renderRoutes(routes, `/calendario?casa=${HOUSE}`);

    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Pizza fuori/ }, LAZY));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Scambia con…" }));

    const undecidedBtn = screen.getByRole("button", { name: /Da decidere, in sola lettura/ });
    expect(undecidedBtn).toBeDisabled();
  });

  it("formats future 4a system comment kinds with a neutral fallback line", () => {
    const base: MealComment = commentList.items[0]!;
    for (const kind of ["vote_opened", "meal_undecided", "option_added", "decided", "vote_unresolved", "decision_undone", "system"] as const) {
      expect(systemLine({ ...base, kind })).toBe("Aggiornamento del pasto.");
    }
  });
});
