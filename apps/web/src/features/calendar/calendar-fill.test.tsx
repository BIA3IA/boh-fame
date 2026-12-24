import type { CalendarDays, CalendarFillPlace, CalendarFillPreview, CalendarFillResult, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { chosenRows, fillDone, fillRow, regenerated } from "./fill.ts";

/** «Riempi i giorni vuoti» (docs/algoritmi/calendario.md §4.3, §13.5). */

const CAL = "11111111-1111-4111-8111-111111111111";
const HOUSE_CAL = "22222222-2222-4222-8222-222222222222";
const HOUSE = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";
const B = "55555555-5555-4555-8555-555555555555";
const C = "66666666-6666-4666-8666-666666666666";
const NOW = "2026-12-21T10:00:00.000Z";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
// Next week: whole and ahead whatever day the test runs on.
const monday = addDays(mondayOf(today), 7);
const sunday = addDays(monday, 6);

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
const place = (date: string, slot: CalendarFillPlace["slot"], recipe: RecipeSummary | null, over: Partial<CalendarFillPlace> = {}): CalendarFillPlace => ({
  date,
  slot,
  suggestion: recipe && { recipe, reason: null },
  longerExist: false,
  ...over,
});
const carbonara = summary(A, "Carbonara");
const zuppa = summary(B, "Zuppa di farro");
const frittata = summary(C, "Frittata");

describe("the words and the rows of a filling", () => {
  const at = (date: string, slot: CalendarFillPlace["slot"] = "dinner") => ({ date, slot });

  it("says what went in and why the rest did not", () => {
    const created = daysFrom("2026-12-21", "2026-12-27").map((d) => ({ ...at(d), mealId: A }));
    expect(fillDone({ created, skipped: [] }, false)).toBe("Fatto: 7 pasti nel calendario.");
    expect(fillDone({ created, skipped: [{ ...at("2026-12-24"), reason: "occupied", by: "Giulia" }] }, false)).toBe("Fatto: 7 pasti nel calendario, 1 saltato. Giovedì cena l'ha già messa Giulia.");
    expect(
      fillDone(
        {
          created: created.slice(0, 1),
          skipped: [
            { ...at("2026-12-24", "lunch"), reason: "occupied", by: null },
            { ...at("2026-12-25"), reason: "not_for_table", by: null },
            { ...at("2026-12-26"), reason: "gone", by: null },
            { ...at("2026-12-27"), reason: "gone", by: null },
          ],
        },
        false,
      ),
    ).toBe("Fatto: 1 pasto nel calendario, 4 saltati. Giovedì pranzo era già occupato. Venerdì cena: non va più bene per chi è a tavola. Sabato cena: la ricetta non c'è più. E un altro.");
    expect(fillDone({ created: [], skipped: [{ ...at("2026-12-24"), reason: "occupied", by: null }] }, true)).toBe("Nessun pasto messo nel calendario, 1 saltato. Giovedì 24 cena era già occupata.");
  });

  it("keeps the proposal when there is nothing else, and never saves a place taken or left out", () => {
    const row = fillRow(place("2026-12-24", "dinner", carbonara));
    const same = regenerated(row, place("2026-12-24", "dinner", null), false);
    expect(same).toMatchObject({ suggestion: row.suggestion, step: 1, note: "Non c'è altro da proporre qui." });
    // Longer ones exist: the row says that the next «Rigenera» looks there.
    expect(regenerated(row, place("2026-12-24", "dinner", null, { longerExist: true }), false)).toMatchObject({ suggestion: row.suggestion, longerExist: true, note: expect.stringContaining("più lunghe") });
    const next = regenerated(same, place("2026-12-24", "dinner", zuppa), false);
    expect(next).toMatchObject({ step: 2, seen: [A, B], note: null });
    const taken = regenerated(next, undefined, false);
    expect(chosenRows([next, taken, { ...next, off: true }, fillRow(place("2026-12-25", "lunch", null))])).toEqual([{ date: "2026-12-24", slot: "dinner", recipeId: B }]);
  });
});

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "2", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};
const settings = { pinnedSlots: [], weekdayMaxMinutes: null };
const mine = { id: CAL, owner: { kind: "me" as const }, settings, version: 0 };
const houses = { id: HOUSE_CAL, owner: { kind: "house" as const, houseId: HOUSE, houseName: "Milano" }, settings, version: 0 };

function render(path: string, handlers: Record<string, Handler>) {
  const days =
    (calendar: CalendarDays["calendar"]): Handler =>
    (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      return json({
        calendar,
        from: q.get("from")!,
        to: q.get("to")!,
        today,
        writableFrom: addDays(today, -14),
        writableTo: addDays(today, 180),
        days: daysFrom(q.get("from")!, q.get("to")!).map((date) => ({ date, meals: [], tableSize: null })),
        unreadComments: null,
        leftUndecided: [],
      } satisfies CalendarDays);
    };
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [] }),
    "GET /pantries": () => json({ items: [] }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /calendars": () => json({ items: [mine, houses] }),
    [`GET /calendars/${CAL}/days`]: days(mine),
    [`GET /calendars/${HOUSE_CAL}/days`]: days(houses),
    ...handlers,
  });
  const calls = (p: string) => fetchMock.mock.calls.filter(([url, init]) => init?.method === "POST" && String(url) === `/api/v1${p}`);
  const bodies = (p: string) => calls(p).map(([, init]) => JSON.parse(String(init?.body ?? "null")));
  const keys = (p: string) => calls(p).map(([, init]) => new Headers(init?.headers).get("idempotency-key"));
  return { ...renderRoutes(routes, path), bodies, keys };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

const PREVIEW = `/calendars/${CAL}/fill/preview`;
const FILL = `/calendars/${CAL}/fill`;
const WEEK = `/calendario?settimana=${monday}`;

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY));
  return screen.findByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
}

describe("«Riempi i giorni vuoti»", { timeout: 20_000 }, () => {
  it("on wide screens is an icon beside the gear, named, with a tooltip on focus", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const user = userEvent.setup();
    render(WEEK, {});
    const button = await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY);
    expect(button).toHaveTextContent("");
    expect(screen.getByRole("button", { name: "Crea la lista della spesa" })).toBeInTheDocument();
    // Keyboard focus shows the name, as hovering does.
    for (let i = 0; i < 60 && document.activeElement !== button; i++) await user.tab();
    expect(button).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Riempi i giorni vuoti");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Boh, riempi i giorni vuoti" })).toBeInTheDocument();
  });

  const two: CalendarFillPreview = { places: [place(monday, "lunch", carbonara), place(monday, "dinner", zuppa)] };

  it("proposes, changes one, leaves one out, and saves only at the end", async () => {
    const user = userEvent.setup();
    const result: CalendarFillResult = { created: [{ date: monday, slot: "dinner", mealId: A }], skipped: [] };
    const { bodies } = render(WEEK, {
      [`POST ${PREVIEW}`]: (init) => json(JSON.parse(String(init!.body)).regenerate ? { places: [place(monday, "dinner", frittata)] } : two),
      [`POST ${FILL}`]: () => json(result, 201),
    });
    const dialog = await openDialog(user);
    expect(within(dialog).getByText(/^Nel tuo calendario:/)).toBeInTheDocument();
    expect(within(dialog).getAllByRole("checkbox").filter((c) => (c as HTMLInputElement).checked)).toHaveLength(2);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    const said = await within(dialog).findByText("2 proposte. Niente è ancora nel calendario.");
    expect(said).toHaveFocus();
    expect(bodies(FILL)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Rigenera lunedì cena" }));
    expect(await within(dialog).findByText("Frittata")).toBeInTheDocument();
    expect(within(dialog).queryByText("Zuppa di farro")).not.toBeInTheDocument();
    const asked = { from: monday, to: sunday, slots: ["lunch", "dinner"] };
    expect(bodies(PREVIEW)).toEqual([asked, { ...asked, regenerate: { date: monday, slot: "dinner", step: 1, seen: [B], kept: [{ date: monday, slot: "lunch", recipeId: A }], anyTime: false } }]);

    await user.click(within(dialog).getByRole("button", { name: "Togli lunedì pranzo" }));
    expect(within(dialog).getByRole("button", { name: "Rimetti lunedì pranzo" })).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Metti nel calendario (1 pasto)" }));
    expect(await screen.findByText("Fatto: 1 pasto nel calendario.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(bodies(FILL)).toEqual([{ items: [{ date: monday, slot: "dinner", recipeId: C }] }]);
  });

  it("retries an answer lost on the way with the same key, and starts a new one the next time", async () => {
    const user = userEvent.setup();
    let lost = true;
    const { keys } = render(WEEK, {
      [`POST ${PREVIEW}`]: () => json(two),
      [`POST ${FILL}`]: () => {
        if (lost) {
          lost = false;
          throw new TypeError("network");
        }
        return json({ created: two.places.map(({ date, slot }) => ({ date, slot, mealId: A })), skipped: [] }, 201);
      },
    });
    let dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    const put = await within(dialog).findByRole("button", { name: "Metti nel calendario (2 pasti)" });
    await user.click(put);
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    await user.click(put);
    await screen.findByText("Fatto: 2 pasti nel calendario.");
    // The same days and recipes again, as after deleting the meals: another request.
    dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    await user.click(await within(dialog).findByRole("button", { name: "Metti nel calendario (2 pasti)" }));
    await waitFor(() => expect(keys(FILL)).toHaveLength(3));
    const [first, second, third] = keys(FILL);
    expect(first).toBeTruthy();
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("says who filled a place meanwhile, in the calendar of the house", async () => {
    const user = userEvent.setup();
    const house = { id: HOUSE, name: "Milano", role: "member", memberCount: 2, version: 0, createdAt: NOW, updatedAt: NOW };
    render(`/calendario?casa=${HOUSE}&settimana=${monday}`, {
      "GET /houses": () => json({ items: [house] }),
      [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
      [`POST /calendars/${HOUSE_CAL}/fill/preview`]: (init) => json(JSON.parse(String(init!.body)).regenerate ? { places: [] } : two),
      [`POST /calendars/${HOUSE_CAL}/fill`]: () => json({ created: [], skipped: [{ date: monday, slot: "lunch", reason: "occupied", by: "Giulia" }] }, 201),
    });
    const dialog = await openDialog(user);
    expect(within(dialog).getByText(/^Nel calendario di Casa Milano:/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    await user.click(await within(dialog).findByRole("button", { name: "Rigenera lunedì cena" }));
    expect(await within(dialog).findByText("Nel frattempo questo posto è stato riempito.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Metti nel calendario (1 pasto)" }));
    expect(await screen.findByText("Nessun pasto messo nel calendario, 1 saltato. Lunedì pranzo l'ha già messo Giulia.")).toBeInTheDocument();
  });

  it("offers the longer recipes for an empty place, and nothing to save until there is one", async () => {
    const user = userEvent.setup();
    const { bodies } = render(WEEK, {
      [`POST ${PREVIEW}`]: (init) => json({ places: [JSON.parse(String(init!.body)).regenerate ? place(monday, "dinner", zuppa) : place(monday, "dinner", null, { longerExist: true })] }),
    });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    expect(await within(dialog).findByText("Nessuna ricetta per lunedì a cena.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Metti nel calendario" })).toHaveAttribute("aria-disabled", "true");
    await user.click(within(dialog).getByRole("button", { name: "Cerca anche tra quelle più lunghe per lunedì cena" }));
    expect(await within(dialog).findByText("Zuppa di farro")).toBeInTheDocument();
    expect(bodies(PREVIEW)[1].regenerate).toMatchObject({ step: 1, anyTime: true });
  });

  it("stays on the days when nothing is empty, when they are wrong, and on an error", async () => {
    const user = userEvent.setup();
    let answer = () => json({ places: [] });
    const { bodies } = render(WEEK, { [`POST ${PREVIEW}`]: () => answer() });
    const dialog = await openDialog(user);
    const propose = within(dialog).getByRole("button", { name: "Proponi" });
    await user.click(propose);
    expect(await within(dialog).findByText("In questi giorni non c'è nessun posto vuoto.")).toBeInTheDocument();
    answer = () => apiError(429, "RATE_LIMITED", "Troppe richieste.");
    await user.click(propose);
    expect(await within(dialog).findByText("Troppe richieste.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("checkbox", { name: "Pranzo" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Cena" }));
    expect(within(dialog).getByText("Scegli almeno un pasto.")).toBeInTheDocument();
    await user.click(propose);
    expect(bodies(PREVIEW)).toHaveLength(2);
  });

  it("drops an answer to days or meals changed meanwhile", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    render(WEEK, { [`POST ${PREVIEW}`]: () => answer.promise });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Pranzo" }));
    await act(async () => answer.resolve(json(two)));
    expect(within(dialog).getByRole("button", { name: "Proponi" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/^2 proposte/)).not.toBeInTheDocument();
  });

  it("stays open while it saves, so that a failure is seen", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    render(WEEK, { [`POST ${PREVIEW}`]: () => json(two), [`POST ${FILL}`]: () => answer.promise });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    await user.click(await within(dialog).findByRole("button", { name: "Metti nel calendario (2 pasti)" }));
    await user.keyboard("{Escape}");
    await user.click(within(dialog).getByRole("button", { name: "Chiudi" }));
    await act(async () => answer.reject(new TypeError("network")));
    expect(await within(dialog).findByRole("alert")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("looks among the longer ones when nothing else is quick", async () => {
    const user = userEvent.setup();
    const { bodies } = render(WEEK, {
      [`POST ${PREVIEW}`]: (init) => {
        const again = JSON.parse(String(init!.body)).regenerate;
        return json({ places: [again?.anyTime ? place(monday, "dinner", zuppa) : place(monday, "dinner", again ? null : carbonara, { longerExist: !!again })] });
      },
    });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    const again = await within(dialog).findByRole("button", { name: "Rigenera lunedì cena" });
    await user.click(again);
    expect(await within(dialog).findByText(/cerca anche tra quelle più lunghe/)).toBeInTheDocument();
    await user.click(again);
    expect(await within(dialog).findByText("Zuppa di farro")).toBeInTheDocument();
    expect(bodies(PREVIEW)[2].regenerate).toMatchObject({ step: 2, anyTime: true });
  });

  it("from «Giorno» goes to the first day filled, when it is not the one on screen", async () => {
    const user = userEvent.setup();
    const filled = addDays(monday, 2);
    const { router } = render(`/calendario?vista=giorno&data=${monday}`, {
      [`POST ${PREVIEW}`]: () => json({ places: [place(filled, "dinner", zuppa)] }),
      [`POST ${FILL}`]: () => json({ created: [{ date: filled, slot: "dinner", mealId: A }], skipped: [] }, 201),
    });
    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    await user.click(await within(dialog).findByRole("button", { name: "Metti nel calendario (1 pasto)" }));
    expect(await screen.findByText("Fatto: 1 pasto nel calendario.")).toBeInTheDocument();
    expect(new URLSearchParams(router.state.location.search).get("data")).toBe(filled);
  });
});
