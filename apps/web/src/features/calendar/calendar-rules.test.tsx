import type { CalendarDays, CalendarFillPlace, CalendarRule, CalendarSuggestionsResponse, CalendarSummary, RecipeSummary } from "@boh/contracts";
import { addDays, daysFrom, mondayOf, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { emptiedBy, fillRow, regenerated } from "./fill.ts";
import { ruleSentence } from "./rules.ts";
import { nothingFor } from "./shopping.ts";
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

const gear = () => screen.findByRole("button", { name: /^Impostazioni del calendario/ }, LAZY);
/** Opens the window of the gear. */
const settings = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await gear());
  return screen.findByRole("dialog", { name: "Impostazioni del calendario" });
};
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
    expect(regenerated(at, empty, false)).toMatchObject({ ruleExcludes: true, note: "Ancora niente per questo posto." });
    expect(regenerated(at, { ...empty, ruleExcludes: undefined }, true)).toMatchObject({ ruleExcludes: false, note: "Niente nemmeno tra quelle più lunghe." });
    expect(regenerated({ ...at, retry: true }, empty, false).retry).toBe(false);
  });

  it("an empty place reads as a sentence", () => {
    const at = (slot: CalendarRule["slot"] | "dessert") => ({ date: "2026-12-25", slot });
    expect((["breakfast", "lunch", "snack", "dinner", "dessert"] as const).map((x) => nothingFor(at(x)))).toEqual([
      "Nessuna ricetta per venerdì a colazione",
      "Nessuna ricetta per venerdì a pranzo",
      "Nessuna ricetta per venerdì a merenda",
      "Nessuna ricetta per venerdì a cena",
      "Nessun dolce per venerdì",
    ]);
    expect(nothingFor(at("dinner"), { numbered: true, still: true })).toBe("Ancora nessuna ricetta per venerdì 25 a cena");
  });

  it("a changed rule touches only the places it had emptied", () => {
    const every = rule(R1, { weekday: null });
    const rows = [monday, friday, addDays(friday, 7)].map((date) => fillRow({ date, slot: "dinner", suggestion: null, longerExist: false, ruleExcludes: true }));
    const lunch = fillRow({ date: friday, slot: "lunch", suggestion: null, longerExist: false, ruleExcludes: true });
    const free = fillRow({ date: friday, slot: "dinner", suggestion: null, longerExist: false });
    const dates = (changed: CalendarRule, rules: CalendarRule[]) => emptiedBy([...rows, lunch, free], changed, rules).map((x) => x.date);
    expect(dates(fish, [every, fish])).toEqual([friday, addDays(friday, 7)]);
    // Taken away: the same days, now under the every-day one.
    expect(dates(fish, [every])).toEqual([friday, addDays(friday, 7)]);
    expect(dates(every, [every, fish])).toEqual([monday]);
    expect(dates(every, [])).toEqual([monday, friday, addDays(friday, 7)]);
  });
});

describe("«Regole dei pasti» behind the gear", { timeout: 20_000 }, () => {
  it("a personal calendar on a server without rules has nothing to set, so no gear", async () => {
    render(undefined);
    await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY);
    expect(screen.queryByRole("button", { name: /^Impostazioni del calendario/ })).not.toBeInTheDocument();
  });

  it("says how many rules are on without opening, and nothing about them is on the page", async () => {
    render([breakfast, fish]);
    expect(await gear()).toHaveAccessibleName("Impostazioni del calendario, 2 regole attive");
    expect(await gear()).toHaveTextContent("2");
    expect(screen.queryByText("Regole dei pasti")).not.toBeInTheDocument();
  });

  it("closes with Escape and with «Chiudi», and the focus goes back to the gear", async () => {
    const user = userEvent.setup();
    render([fish]);
    expect(await gear()).toHaveAccessibleName("Impostazioni del calendario, 1 regola attiva");
    const first = await settings(user);
    expect(within(first).getByText("Venerdì a cena: pesce")).toBeInTheDocument();
    // One's own calendar: no house to manage.
    expect(within(first).queryByRole("link", { name: "Gestisci la casa" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(async () => expect(await gear()).toHaveFocus());
    await user.click(within(await settings(user)).getByRole("button", { name: "Chiudi" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(async () => expect(await gear()).toHaveFocus());
  });

  it("cannot be closed while a rule is being saved", async () => {
    const user = userEvent.setup();
    const answer = deferred<Response>();
    render([fish], { [`PUT ${PUT}`]: () => answer.promise });
    const dialog = await settings(user);
    await user.click(within(dialog).getByRole("button", { name: "Cambia la regola: venerdì a cena" }));
    await user.click(within(dialog).getByRole("button", { name: "Salva la regola" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Chiudi" })).toBeDisabled());
    await user.keyboard("{Escape}");
    expect(dialog).toBeInTheDocument();
    answer.resolve(await json({ rules: [fish] }));
    expect(await within(dialog).findByText("Regola salvata. Venerdì a cena: pesce.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Chiudi" })).toBeEnabled();
  });

  it("adds one, says so in the window, and wants at least one thing", async () => {
    const user = userEvent.setup();
    const { bodies } = render([]);
    expect(await gear()).toHaveAccessibleName("Impostazioni del calendario");
    const dialog = await settings(user);
    await user.click(screen.getByRole("button", { name: "Aggiungi una regola" }));
    expect(screen.queryByRole("radio", { name: "Dolce" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Colazione" }));
    await user.click(screen.getByRole("button", { name: "Salva la regola" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Scegli almeno una cosa.");
    expect(bodies("PUT", PUT)).toEqual([]);
    await user.click(screen.getByRole("checkbox", { name: "Dolci" }));
    await user.click(screen.getByRole("button", { name: "Salva la regola" }));
    expect(await within(dialog).findByText("Regola salvata. Ogni giorno a colazione: dolci.")).toBeInTheDocument();
    expect(bodies("PUT", PUT)).toEqual([{ slot: "breakfast", weekday: null, foods: ["dolci"] }]);
    expect(await within(dialog).findByText("Ogni giorno a colazione: dolci")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(async () => expect(await gear()).toHaveAccessibleName("Impostazioni del calendario, 1 regola attiva"));
  });

  it("changes one where it is, takes one away, and gives the focus back", async () => {
    const user = userEvent.setup();
    const { bodies } = render([breakfast, fish]);
    await settings(user);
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
    // The pencil went with the rule.
    await waitFor(() => expect(screen.getByRole("button", { name: "Aggiungi una regola" })).toHaveFocus());
  });

  it("a rule not saved stays open with what was chosen, and says why", async () => {
    const user = userEvent.setup();
    render([fish], { [`PUT ${PUT}`]: () => apiError(500, "INTERNAL", "Qualcosa è andato storto.") });
    await settings(user);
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
    expect(await within(form).findByText("Nessuna ricetta per venerdì a cena con queste regole.")).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Cambia la regola" }));
    const group = within(form).getByRole("group", { name: "Venerdì a cena" });
    await user.click(within(group).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(group).getByRole("button", { name: "Salva la regola" }));
    expect(await within(form).findByText("Salmone al forno")).toBeInTheDocument();
    expect(within(form).getByRole("list", { name: "Proposte per questo posto" })).toHaveFocus();
    expect(bodies("PUT", PUT)).toHaveLength(1);
  });

  /** Proposals that stay empty: a server that answers what the rules say then. */
  const stillEmpty = (ruleExcludes: () => boolean) => ({
    [`POST /calendars/${CAL}/suggestions`]: () =>
      json({ date: friday, slot: "dinner", draw: 0, hasMore: false, poolSize: 0, items: [], ruleExcludes: ruleExcludes() } satisfies CalendarSuggestionsResponse),
  });

  it("changed and still empty, it says so and the focus is back on «Cambia la regola»", async () => {
    const user = userEvent.setup();
    render([fish], stillEmpty(() => true));
    const form = await addTo(user, await regionOf(friday), "Cena");
    await user.click(within(form).getByRole("button", { name: "Proposte per questo posto" }));
    for (const food of ["Secondi", "Primi"]) {
      await user.click(await within(form).findByRole("button", { name: "Cambia la regola" }));
      await user.click(within(form).getByRole("checkbox", { name: food }));
      await user.click(within(form).getByRole("button", { name: "Salva la regola" }));
      await waitFor(() => expect(within(form).getByRole("button", { name: "Cambia la regola" })).toHaveFocus());
      expect(within(form).getByText("Ancora nessuna ricetta per venerdì a cena con queste regole.")).toHaveAttribute("role", "status");
    }
  });

  it("taken away and still empty, the focus is on the line that says it", async () => {
    const user = userEvent.setup();
    let removed = false;
    render([fish], {
      ...stillEmpty(() => !removed),
      [`DELETE /calendars/${CAL}/rules/${R2}`]: () => {
        removed = true;
        return json({ rules: [] });
      },
    });
    const form = await addTo(user, await regionOf(friday), "Cena");
    await user.click(within(form).getByRole("button", { name: "Proposte per questo posto" }));
    await user.click(await within(form).findByRole("button", { name: "Cambia la regola" }));
    await user.click(within(form).getByRole("button", { name: "Togli la regola" }));
    const line = await within(form).findByText("Nessuna ricetta pronta rispetta tutti i vincoli per questo posto.");
    await waitFor(() => expect(line).toHaveFocus());
    expect(line).toHaveAttribute("role", "status");
  });

  const emptyAt = (date: string): CalendarFillPlace => ({ date, slot: "dinner", suggestion: null, longerExist: false, ruleExcludes: true });
  const fullAt = (date: string): CalendarFillPlace => ({ ...emptyAt(date), suggestion: { recipe: salmon, reason: null }, ruleExcludes: false });
  const PREVIEW = `/calendars/${CAL}/fill/preview`;
  const again = (init?: RequestInit) => (JSON.parse(String(init!.body)) as { regenerate?: { date: string } }).regenerate;
  const openFill = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
    await user.click(within(dialog).getByRole("button", { name: "Proponi" }));
    return dialog;
  };

  it.each([[[fish], true], [[], false]] as const)("«Riempi» says where the rules are changed, when there are some", async (rules, said) => {
    const user = userEvent.setup();
    render([...rules]);
    await user.click(await screen.findByRole("button", { name: "Riempi i giorni vuoti" }, LAZY));
    const dialog = await screen.findByRole("dialog", { name: "Boh, riempi i giorni vuoti" });
    expect(within(dialog).queryAllByText(/dall'ingranaggio in alto nel calendario/)).toHaveLength(said ? 1 : 0);
  });

  it("«Riempi»: the rule of a day asks again only that day", async () => {
    const user = userEvent.setup();
    const { bodies } = render([rule(R1, { weekday: null }), fish], {
      [`POST ${PREVIEW}`]: (init) => json({ places: again(init) ? [fullAt(friday)] : [emptyAt(monday), emptyAt(friday)] }),
    });
    const dialog = await openFill(user);
    await user.click(await within(dialog).findByRole("button", { name: "Cambia la regola per venerdì cena" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(dialog).getByRole("button", { name: "Salva la regola" }));
    expect(await within(dialog).findByText("Salmone al forno")).toBeInTheDocument();
    expect(within(dialog).getByText("Nessuna ricetta per lunedì a cena con queste regole.")).toBeInTheDocument();
    expect(within(dialog).queryByText("Ancora niente per questo posto.")).not.toBeInTheDocument();
    expect(bodies("POST", PREVIEW).slice(1).map((b) => b.regenerate.date)).toEqual([friday]);
  });

  it("«Riempi»: an error stops the asking, and those left have «Riprova»", async () => {
    const user = userEvent.setup();
    let limited = true;
    const { bodies } = render([rule(R1, { weekday: null })], {
      [`POST ${PREVIEW}`]: (init) => {
        const asked = again(init);
        if (!asked) return json({ places: [emptyAt(monday), emptyAt(friday)] });
        return limited ? apiError(429, "RATE_LIMITED", "Troppe richieste.") : json({ places: [fullAt(asked.date)] });
      },
    });
    const dialog = await openFill(user);
    await user.click(await within(dialog).findByRole("button", { name: "Cambia la regola per lunedì cena" }));
    await user.click(within(dialog).getByRole("button", { name: "Togli la regola" }));
    expect(await within(dialog).findByText("Troppe richieste.")).toBeInTheDocument();
    const last = await within(dialog).findByRole("button", { name: "Riprova per venerdì cena" });
    expect(bodies("POST", PREVIEW)).toHaveLength(2);
    expect(within(dialog).queryByText(/con queste regole/)).not.toBeInTheDocument();
    limited = false;
    await waitFor(() => expect(last).not.toHaveAttribute("aria-disabled"));
    await user.click(last);
    expect(await within(dialog).findByText("Salmone al forno")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Riprova per venerdì cena" })).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Riprova per lunedì cena" })).toBeInTheDocument();
    expect(bodies("POST", PREVIEW).slice(1).map((b) => b.regenerate.date)).toEqual([monday, friday]);
    await waitFor(() => expect(document.body).not.toHaveFocus());
  });

  it("«Riempi»: while a rule is being saved nothing else is asked", async () => {
    const user = userEvent.setup();
    const saving = deferred<Response>();
    const { bodies } = render([fish], {
      [`POST ${PREVIEW}`]: (init) => json({ places: again(init) ? [fullAt(friday)] : [fullAt(monday), emptyAt(friday)] }),
      [`PUT ${PUT}`]: () => saving.promise,
    });
    const dialog = await openFill(user);
    await user.click(await within(dialog).findByRole("button", { name: "Cambia la regola per venerdì cena" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(dialog).getByRole("button", { name: "Salva la regola" }));
    const other = within(dialog).getByRole("button", { name: "Rigenera lunedì cena" });
    await waitFor(() => expect(other).toHaveAttribute("aria-disabled", "true"));
    await user.click(other);
    expect(bodies("POST", PREVIEW)).toHaveLength(1);
    saving.resolve(json({ rules: [{ ...fish, foods: ["secondi", "pesce"] }] }) as Response);
    expect(await within(dialog).findByRole("button", { name: "Rigenera venerdì cena" })).toBeInTheDocument();
    expect(bodies("POST", PREVIEW)).toHaveLength(2);
    await waitFor(() => expect(other).not.toHaveAttribute("aria-disabled"));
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
    expect(await within(dialog).findByText("Nessuna ricetta per venerdì a cena con queste regole.")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Cambia la regola per lunedì cena" }));
    const group = within(dialog).getByRole("group", { name: "Ogni giorno a cena" });
    await user.click(within(group).getByRole("checkbox", { name: "Secondi" }));
    await user.click(within(group).getByRole("button", { name: "Salva la regola" }));
    expect(await within(dialog).findByText("Salmone al forno")).toBeInTheDocument();
    expect(await within(dialog).findByText("Ancora niente per questo posto.")).toBeInTheDocument();
    const asked = bodies("POST", `/calendars/${CAL}/fill/preview`).slice(1);
    expect(asked.map((b) => b.regenerate.date)).toEqual([monday, friday]);
    // The second knows what the first got.
    expect(asked[1].regenerate.kept).toEqual([{ date: monday, slot: "dinner", recipeId: A }]);
  });
});
