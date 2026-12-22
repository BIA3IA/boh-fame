import type { CalendarDays, CalendarFillPlace, CalendarRule, CalendarSuggestionsResponse, CalendarSummary, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { fillRow, regenerated } from "./fill.ts";
import { ruleSentence } from "./rules.ts";
import { addTo, regionOf } from "./test-rows.ts";

/** «Regole dei pasti» (docs/algoritmi/calendario.md §14 step 10). */

const CAL = "11111111-1111-4111-8111-111111111111";
const R1 = "22222222-2222-4222-8222-222222222222";
const R2 = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";
const LAZY = { timeout: 8000 };
const today = zonedDate(new Date());
// Next week: whole and ahead whatever day the test runs on.
const monday = addDays(mondayOf(today), 7);
const friday = addDays(monday, 4);

const rule = (id: string, over: Partial<CalendarRule> = {}): CalendarRule => ({ id, slot: "dinner", weekday: 4, foods: ["pesce"], ...over });
const breakfast = rule(R1, { slot: "breakfast", weekday: null, foods: ["dolci", "colazioni_merende"] });
const fish = rule(R2);

const salmon: RecipeSummary = {
  id: A,
  slug: "salmone",
  title: "Salmone al forno",
  description: null,
  visibility: "public",
  status: "ready",
  isOwn: false,
  isFavorite: false,
  attribution: { sourceKey: "boh-fame", sourceName: "Boh, fame.", author: null, url: null },
  imageUrl: null,
  imageAlt: null,
  categories: ["secondi"],
  difficulty: "easy",
  times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: 25, totalIsDerived: false },
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  ingredientCount: 4,
  dietary: null,
};

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "2", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

/** A server that remembers the rules; `undefined` is one of before. */
function render(start: CalendarRule[] | undefined, handlers: Record<string, Handler> = {}) {
  let rules = start;
  const mine = (): CalendarSummary => ({ id: CAL, owner: { kind: "me" }, settings: { pinnedSlots: [], weekdayMaxMinutes: null }, rules, version: 0 });
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [] }),
    "GET /pantries": () => json({ items: [] }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /calendars": () => json({ items: [mine()] }),
    [`GET /calendars/${CAL}/days`]: (_init, url) => {
      const q = new URL(url, "http://x").searchParams;
      const [from, to] = [q.get("from")!, q.get("to")!];
      const days = daysFrom(from, to).map((date) => ({ date, meals: [], tableSize: null }));
      return json({ calendar: mine(), from, to, today, writableFrom: addDays(today, -14), writableTo: addDays(today, 180), days, unreadComments: null, leftUndecided: [] } satisfies CalendarDays);
    },
    [`PUT /calendars/${CAL}/rules`]: (init) => {
      const body = JSON.parse(String(init!.body)) as Omit<CalendarRule, "id">;
      const old = rules!.find((r) => r.slot === body.slot && r.weekday === body.weekday);
      rules = old ? rules!.map((r) => (r === old ? { ...old, foods: body.foods } : r)) : [...rules!, { ...body, id: A }];
      return json({ rules });
    },
    [`DELETE /calendars/${CAL}/rules/${R1}`]: () => json({ rules: (rules = rules!.filter((r) => r.id !== R1)) }),
    [`DELETE /calendars/${CAL}/rules/${R2}`]: () => json({ rules: (rules = rules!.filter((r) => r.id !== R2)) }),
    ...handlers,
  });
  const bodies = (method: string, p: string) => fetchMock.mock.calls.filter(([url, init]) => init?.method === method && String(url) === `/api/v1${p}`).map(([, init]) => JSON.parse(String(init?.body ?? "null")));
  return { ...renderRoutes(routes, `/calendario?settimana=${monday}`), bodies };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

/** The `<summary>` of the closed row: its words are the title and what is chosen. */
const row = async () => (await screen.findByText("Regole dei pasti", undefined, LAZY)).closest("summary")!;
const PUT = `/calendars/${CAL}/rules`;

describe("the words of a rule", () => {
  it("is a sentence", () => {
    expect(ruleSentence(fish)).toBe("Venerdì a cena: pesce");
    expect(ruleSentence(breakfast)).toBe("Ogni giorno a colazione: dolci o colazioni e merende");
    expect(ruleSentence(rule(R1, { slot: "lunch", weekday: 6, foods: ["primi", "piatti_unici", "pesce"] }))).toBe("Domenica a pranzo: primi, piatti unici o pesce");
  });

  it("in «Riempi» an empty row says what was tried", () => {
    const empty: CalendarFillPlace = { date: friday, slot: "dinner", suggestion: null, longerExist: false, ruleExcludes: true };
    const at = fillRow(empty);
    expect(at.ruleExcludes).toBe(true);
    expect(regenerated(at, empty, false)).toMatchObject({ ruleExcludes: true, note: "Ancora niente, anche con la regola nuova." });
    expect(regenerated(at, { ...empty, ruleExcludes: undefined }, true)).toMatchObject({ ruleExcludes: false, note: "Niente nemmeno tra quelle più lunghe." });
  });
});

describe("«Regole dei pasti» after the days", { timeout: 20_000 }, () => {
  it("a server without rules has no row", async () => {
    render(undefined);
    await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY);
    expect(screen.queryByText("Regole dei pasti")).not.toBeInTheDocument();
  });

  it("adds one, closed until asked, and wants at least one thing", async () => {
    const user = userEvent.setup();
    const { bodies } = render([]);
    const toggle = await row();
    expect(toggle.closest("details")).not.toHaveAttribute("open");
    expect(toggle).toHaveTextContent(/Nessuna/);
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Aggiungi una regola" }));
    expect(screen.queryByRole("radio", { name: "Dolce" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Colazione" }));
    await user.click(screen.getByRole("button", { name: "Salva la regola" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Scegli almeno una cosa.");
    expect(bodies("PUT", PUT)).toEqual([]);
    await user.click(screen.getByRole("checkbox", { name: "Dolci" }));
    await user.click(screen.getByRole("button", { name: "Salva la regola" }));
    expect(await screen.findByText("Regola salvata. Ogni giorno a colazione: dolci.")).toBeInTheDocument();
    expect(bodies("PUT", PUT)).toEqual([{ slot: "breakfast", weekday: null, foods: ["dolci"] }]);
    await waitFor(async () => expect(await row()).toHaveTextContent(/Ogni giorno a colazione: dolci/));
  });

  it("changes one where it is, takes one away, and gives the focus back", async () => {
    const user = userEvent.setup();
    const { bodies } = render([breakfast, fish]);
    const toggle = await row();
    expect(toggle).toHaveTextContent(/2 regole/);
    await user.click(toggle);
    const list = screen.getByRole("list", { name: "Regole dei pasti" });
    const pencil = () => within(list).getByRole("button", { name: "Cambia la regola: venerdì a cena" });
    await user.click(pencil());
    const form = screen.getByRole("group", { name: "Venerdì a cena" });
    expect(within(form).getByRole("checkbox", { name: "Pesce" })).toBeChecked();
    await user.click(within(form).getByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(pencil()).toHaveFocus());

    await user.click(pencil());
    await user.click(within(list).getByRole("checkbox", { name: "Primi" }));
    await user.click(within(list).getByRole("button", { name: "Salva la regola" }));
    expect(await within(list).findByText("Venerdì a cena: primi o pesce", undefined, LAZY)).toBeInTheDocument();
    expect(bodies("PUT", PUT)[0]).toMatchObject({ slot: "dinner", weekday: 4 });

    await user.click(within(list).getByRole("button", { name: "Cambia la regola: ogni giorno a colazione" }));
    await user.click(within(list).getByRole("button", { name: "Togli la regola" }));
    expect(await screen.findByText("Regola tolta: ogni giorno a colazione.")).toBeInTheDocument();
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });

  it("a rule not saved stays open with what was chosen, and says why", async () => {
    const user = userEvent.setup();
    render([fish], { [`PUT ${PUT}`]: () => apiError(500, "INTERNAL", "Qualcosa è andato storto.") });
    await user.click(await row());
    await user.click(screen.getByRole("button", { name: "Cambia la regola: venerdì a cena" }));
    await user.click(screen.getByRole("checkbox", { name: "Primi" }));
    await user.click(screen.getByRole("button", { name: "Salva la regola" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Qualcosa è andato storto.");
    expect(screen.getByRole("checkbox", { name: "Primi" })).toBeChecked();
  });
});

describe("a rule too strict", { timeout: 20_000 }, () => {
  it("the proposals of a place say so and change it there", async () => {
    const user = userEvent.setup();
    let saved = false;
    const { bodies } = render([fish], {
      [`POST /calendars/${CAL}/suggestions`]: () =>
        json({ date: friday, slot: "dinner", draw: 0, hasMore: false, poolSize: Number(saved), items: saved ? [{ recipe: salmon, reason: null }] : [], ruleExcludes: !saved } satisfies CalendarSuggestionsResponse),
      [`PUT ${PUT}`]: () => {
        saved = true;
        return json({ rules: [{ ...fish, foods: ["secondi", "pesce"] }] });
      },
    });
    const form = await addTo(user, await regionOf(friday), "Cena");
    await user.click(within(form).getByRole("button", { name: "Proposte per questo posto" }));
    expect(await within(form).findByText("Nessuna ricetta per venerdì cena con queste regole.")).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Cambia la regola" }));
    const group = within(form).getByRole("group", { name: "Venerdì a cena" });
    await user.click(within(group).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(group).getByRole("button", { name: "Salva la regola" }));
    expect(await within(form).findByText("Salmone al forno")).toBeInTheDocument();
    expect(within(form).getByRole("list", { name: "Proposte per questo posto" })).toHaveFocus();
    expect(bodies("PUT", PUT)).toHaveLength(1);
  });

  it("«Riempi»: after the change the places it had emptied are asked again, one after the other", async () => {
    const user = userEvent.setup();
    const every = rule(R1, { weekday: null });
    const empty = (date: string): CalendarFillPlace => ({ date, slot: "dinner", suggestion: null, longerExist: false, ruleExcludes: true });
    const { bodies } = render([every], {
      [`POST /calendars/${CAL}/fill/preview`]: (init) => {
        const { regenerate } = JSON.parse(String(init!.body)) as { regenerate?: { date: string } };
        if (!regenerate) return json({ places: [empty(monday), empty(friday)] });
        return json({ places: [regenerate.date === monday ? { ...empty(monday), suggestion: { recipe: salmon, reason: null }, ruleExcludes: false } : empty(friday)] });
      },
    });
    await user.click(await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    expect(await within(dialog).findByText("Nessuna ricetta per venerdì cena con queste regole.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cambia la regola per lunedì cena" }));
    const group = within(dialog).getByRole("group", { name: "Ogni giorno a cena" });
    await user.click(within(group).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(group).getByRole("button", { name: "Salva la regola" }));
    expect(await within(dialog).findByText("Salmone al forno")).toBeInTheDocument();
    expect(await within(dialog).findByText("Ancora niente, anche con la regola nuova.")).toBeInTheDocument();
    const asked = bodies("POST", `/calendars/${CAL}/fill/preview`).slice(1);
    expect(asked.map((b) => b.regenerate.date)).toEqual([monday, friday]);
    // The second knows what the first got.
    expect(asked[1].regenerate.kept).toEqual([{ date: monday, slot: "dinner", recipeId: A }]);
  });
});
