import type { HouseSummary, PantryDetail, PantrySummary } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { queryKeys } from "../../lib/queries.ts";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { houseLabel } from "../houses/data.ts";
import { DeletedNotice } from "./PantryTop.tsx";

/** `/dispense`: which pantry it opens, the choice among them, and where the first one is made. */

const NOW = "2026-12-22T10:00:00.000Z";
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const MILANO: HouseSummary = { id: id(8), name: "NonLoSo", role: "admin", memberCount: 2, newCalendarComments: 0, mealsToDecide: 0 };
const MARE: HouseSummary = { id: id(9), name: "Casa al mare", role: "member", memberCount: 3, newCalendarComments: 0, mealsToDecide: 0 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

type Pantry = { id: string; name: string; house?: HouseSummary };
const HOME: Pantry = { id: id(1), name: "Casa" };
const CELLAR: Pantry = { id: id(2), name: "Cantina" };
const SHARED: Pantry = { id: id(3), name: "Cucina", house: MILANO };

const detail = (p: Pantry): PantryDetail => ({
  id: p.id,
  name: p.name,
  owner: p.house ? { kind: "house", houseId: p.house.id, houseName: p.house.name } : { kind: "me" },
  canDelete: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  lots: [],
});
const summary = (p: Pantry): PantrySummary => {
  const { lots: _, ...rest } = detail(p);
  return rest;
};

/** A server that keeps the pantries: deleting and making one changes what it answers next. */
function renderAt(path: string, start: Pantry[], houses: HouseSummary[] = [], extra: Record<string, Handler> = {}, options: { staleTime?: number } = {}) {
  let pantries = start;
  const of = (house?: HouseSummary) => json({ items: pantries.filter((p) => p.house?.id === house?.id).map(summary) });
  const handlers: Record<string, Handler> = {
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: houses, maxHouses: 5 }),
    "GET /pantries": () => of(),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /ingredients/basics": () => json({ items: [] }),
    "POST /sessions/guest": () => json(me),
    "POST /pantries": (init) => {
      const made = { id: id(7), name: (JSON.parse(String(init!.body)) as { name: string }).name };
      pantries = [...pantries, made];
      return json(summary(made), 201);
    },
  };
  for (const h of houses) {
    handlers[`GET /houses/${h.id}/pantries`] = () => of(h);
    handlers[`POST /houses/${h.id}/pantries`] = (init) => {
      const made = { id: id(7), name: (JSON.parse(String(init!.body)) as { name: string }).name, house: h };
      pantries = [...pantries, made];
      return json(summary(made), 201);
    };
  }
  for (const p of [...start, { id: id(7), name: "" }]) {
    handlers[`GET /pantries/${p.id}`] = () => {
      const now = pantries.find((x) => x.id === p.id);
      return now ? json(detail(now)) : apiError(404, "NOT_FOUND");
    };
    handlers[`GET /pantries/${p.id}/outlook`] = () => json({ pantryId: p.id, staples: [], restock: [], expiring: [] });
    handlers[`DELETE /pantries/${p.id}`] = () => {
      pantries = pantries.filter((x) => x.id !== p.id);
      return new Response(null, { status: 204 });
    };
  }
  const fetchMock = stubApi({ ...handlers, ...extra });
  return { ...renderRoutes(routes, path, options), fetchMock };
}

const LAZY = { timeout: 8000 };
/** The page of that pantry is up: its name is in the title, for the tab and for who listens. */
const opened = (p: { name: string }) => screen.findByRole("heading", { level: 1, name: `Boh, dispensa: ${p.name}` }, LAZY);
const choice = () => screen.queryByRole("navigation", { name: "Dispense" });
const words = () => within(choice()!).getAllByRole("link").map((a) => a.textContent);
const MENU = "Altre azioni sulla dispensa";
const fromMenu = async (user: ReturnType<typeof userEvent.setup>, action: string) => {
  await user.click(screen.getByRole("button", { name: MENU }));
  await user.click(screen.getByRole("menuitem", { name: action }));
};
const forShopping = () => screen.getByRole("switch", { name: "Conta per la spesa" });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("which pantry «Boh, dispensa» opens", { timeout: 20_000 }, () => {
  it("the last one looked at, before the one in use for the shopping", async () => {
    writePreference("lastPantryId", SHARED.id);
    writePreference("pantryId", CELLAR.id);
    const { router } = renderAt("/dispense", [HOME, CELLAR, SHARED], [MILANO]);
    await opened(SHARED);
    expect(router.state.location.pathname).toBe(`/dispense/${SHARED.id}`);
  });

  it("without a last one, or with one that is gone, the one in use for the shopping", async () => {
    writePreference("lastPantryId", id(6));
    writePreference("pantryId", CELLAR.id);
    const { fetchMock } = renderAt("/dispense", [HOME, CELLAR], []);
    await opened(CELLAR);
    // The page of the one that is gone was never asked for.
    expect(fetchMock.mock.calls.some(([url]) => url.includes(id(6)))).toBe(false);
    expect(readPreference("lastPantryId")).toBe(CELLAR.id);
  });

  it("with neither, the first of one's own; with none of one's own, a house's", async () => {
    const own = renderAt("/dispense", [SHARED, HOME, CELLAR], [MILANO]);
    await opened(HOME);
    own.unmount();
    window.localStorage.clear();
    renderAt("/dispense", [SHARED], [MARE, MILANO]);
    await opened(SHARED);
  });

  it("opening one is remembered here, and never changes the one in use for the shopping", async () => {
    writePreference("pantryId", HOME.id);
    const { fetchMock } = renderAt(`/dispense/${CELLAR.id}`, [HOME, CELLAR]);
    await opened(CELLAR);
    await waitFor(() => expect(readPreference("lastPantryId")).toBe(CELLAR.id));
    expect(readPreference("pantryId")).toBe(HOME.id);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET")).toEqual([]);
  });

  it("works when the browser keeps nothing", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("no storage");
    });
    renderAt("/dispense", [HOME]);
    await opened(HOME);
  });

  it("«Indietro» goes to the page before, not back into «Boh, dispensa»", async () => {
    const { router } = renderAt("/liste", [HOME, CELLAR]);
    await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
    await act(() => router.navigate("/dispense"));
    await opened(HOME);
    await act(() => router.navigate(-1));
    await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
    expect(router.state.location.pathname).toBe("/liste");
  });
});

it("«Dispensa» in the menu, pressed from a pantry, leaves no second step for «Indietro»", { timeout: 20_000 }, async () => {
  const user = userEvent.setup();
  const { router } = renderAt("/liste", [HOME, CELLAR]);
  await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
  const nav = screen.getByRole("navigation", { name: "Sezioni" });
  const toPantry = async () => {
    await user.click(within(nav).getByRole("button", { name: "Menu" }));
    await user.click(within(nav).getByRole("link", { name: /Boh, dispensa/ }));
  };
  await toPantry();
  await opened(HOME);
  await toPantry();
  await opened(HOME);
  await act(() => router.navigate(-1));
  await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
});

describe("the choice among the pantries", { timeout: 20_000 }, () => {
  it("one: no choice, and who sees it only when it is a house's", async () => {
    const own = renderAt("/dispense", [HOME]);
    await opened(HOME);
    expect(choice()).toBeNull();
    expect(screen.queryByText(/chi è in casa la vede/)).toBeNull();
    // With nothing to choose from, the row says what it is called, and its menu is beside it.
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: MENU }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rinomina", "Nuova dispensa", "Elimina dispensa"]);
    own.unmount();
    window.localStorage.clear();
    renderAt("/dispense", [SHARED], [MILANO]);
    await opened(SHARED);
    expect(choice()).toBeNull();
    expect(screen.getAllByRole("link", { name: "Casa NonLoSo" })[0]).toHaveAttribute("href", `/casa/${MILANO.id}`);
  });

  it("one's own called «Casa» and a house's: whose they are, and the one on screen", async () => {
    const user = userEvent.setup();
    const { router } = renderAt("/dispense", [HOME, SHARED], [MILANO]);
    await opened(HOME);
    expect(words()).toEqual(["La mia", "Casa NonLoSo"]);
    expect(screen.getByRole("link", { name: "La mia" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Casa NonLoSo" })).not.toHaveAttribute("aria-current");

    await user.click(screen.getByRole("link", { name: "Casa NonLoSo" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/dispense/${SHARED.id}`));
    await opened(SHARED);
    expect(within(choice()!).getByRole("link", { name: "Casa NonLoSo" })).toHaveAttribute("aria-current", "page");
    // «Indietro» goes through the pantries one looked at.
    await act(() => router.navigate(-1));
    await opened(HOME);
  });

  it("many: names for one's own, «(mia)» on what reads like a house, house and name for a house's two", async () => {
    const pantries: Pantry[] = [HOME, CELLAR, SHARED, { id: id(4), name: "Garage", house: MILANO }, { id: id(5), name: "Mare", house: MARE }];
    renderAt("/dispense", pantries, [MILANO, MARE]);
    await opened(HOME);
    expect(words()).toEqual(["Casa (mia)", "Cantina", "Casa NonLoSo · Cucina", "Casa NonLoSo · Garage", "Casa al mare"]);
  });

  it("some could not be read: said, with a way to try again", async () => {
    const user = userEvent.setup();
    let down = true;
    renderAt("/dispense", [HOME, SHARED], [MILANO], {
      [`GET /houses/${MILANO.id}/pantries`]: () => (down ? apiError(500, "INTERNAL") : json({ items: [summary(SHARED)] })),
    });
    await opened(HOME);
    await screen.findByText("Non riusciamo a mostrarti tutte le dispense.", undefined, LAZY);
    expect(choice()).toBeNull();
    down = false;
    await user.click(screen.getByRole("button", { name: "Riprova" }));
    await waitFor(() => expect(words()).toEqual(["La mia", "Casa NonLoSo"]));
  });
});

describe("a house without a pantry", { timeout: 20_000 }, () => {
  it("is among the places to go, and its page makes the first one", async () => {
    const user = userEvent.setup();
    writePreference("pantryId", HOME.id);
    const { router, fetchMock } = renderAt("/dispense", [HOME], [MARE]);
    await opened(HOME);
    await user.click(screen.getByRole("link", { name: "Casa al mare" }));
    await screen.findByText("Casa al mare non ha ancora una dispensa", undefined, LAZY);
    expect(screen.getByRole("link", { name: "Casa al mare" })).toHaveAttribute("aria-current", "page");
    // Whose it is is already said: nothing to choose.
    expect(screen.queryByRole("radiogroup", { name: "Di chi è" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Crea la dispensa" }));
    await opened({ name: "Dispensa" });
    // The form is gone: the focus lands on the title of what it made.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa: Dispensa" })).toHaveFocus());
    expect(fetchMock.mock.calls.some(([url, init]) => init?.method === "POST" && url.endsWith(`/houses/${MARE.id}/pantries`))).toBe(true);
    expect(words()).toEqual(["La mia", "Casa al mare"]);
    // The one in use for the shopping stays.
    expect(readPreference("pantryId")).toBe(HOME.id);
    // «Indietro» skips the page that made it.
    await act(() => router.navigate(-1));
    await opened(HOME);
  });

  it("the link of the house opens that house's pantry, whatever was looked at last", async () => {
    writePreference("lastPantryId", HOME.id);
    writePreference("pantryId", HOME.id);
    const first = renderAt(`/dispense?casa=${MILANO.id}`, [HOME, SHARED], [MILANO, MARE]);
    await opened(SHARED);
    first.unmount();
    renderAt(`/dispense?casa=${MARE.id}`, [HOME, SHARED], [MILANO, MARE]);
    await screen.findByText("Casa al mare non ha ancora una dispensa", undefined, LAZY);
  });

  it("a house one is not in: any pantry will do", async () => {
    renderAt(`/dispense?casa=${id(5)}`, [HOME], [MILANO]);
    await opened(HOME);
  });

  it("the page of the house links there", async () => {
    const user = userEvent.setup();
    writePreference("lastPantryId", HOME.id);
    renderAt(`/casa/${MILANO.id}`, [HOME, SHARED], [MILANO], {
      [`GET /houses/${MILANO.id}`]: () =>
        json({
          id: MILANO.id,
          name: MILANO.name,
          settings: { membersCanInvite: false },
          version: 1,
          createdAt: NOW,
          maxMembers: 6,
          me: { memberId: id(4), displayName: "Anna", role: "member", implicitManager: false, canInvite: false },
          members: [{ id: id(4), displayName: "Anna", role: "member", manages: false, joinedAt: NOW, invitedByName: null, isMe: true }],
        }),
    });
    const main = await screen.findByRole("main", undefined, LAZY);
    await user.click(await within(main).findByRole("link", { name: /[Dd]ispens/ }, LAZY));
    await opened(SHARED);
  });
});

describe("making and deleting", { timeout: 20_000 }, () => {
  it("none: one page with the form, and the first one is the one in use for the shopping", async () => {
    const user = userEvent.setup();
    const { router } = renderAt("/dispense", []);
    await screen.findByText("Ancora nessuna dispensa", undefined, LAZY);
    expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/dispense");
    expect(screen.queryByRole("button", { name: MENU })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Crea la dispensa" }));
    await opened({ name: "Dispensa" });
    // The form is gone: the focus lands on the title of what it made.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa: Dispensa" })).toHaveFocus());
    expect(readPreference("pantryId")).toBe(id(7));
    expect(forShopping()).toBeChecked();
  });

  it("the list did not load: it does not say there are none", async () => {
    renderAt("/dispense", [], [], { "GET /pantries": () => apiError(500, "INTERNAL") });
    expect(await screen.findByRole("button", { name: "Riprova" }, LAZY)).toBeInTheDocument();
    expect(screen.queryByText("Ancora nessuna dispensa")).toBeNull();
    expect(screen.queryByRole("button", { name: "Crea la dispensa" })).toBeNull();
  });

  it("«Nuova dispensa» asks whose it is, one's own unless one says otherwise", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderAt("/dispense", [HOME, SHARED], [MILANO]);
    await opened(HOME);
    await fromMenu(user, "Nuova dispensa");
    const whose = screen.getByRole("radiogroup", { name: "Di chi è" });
    expect(within(whose).getByRole("radio", { name: "Mia" })).toBeChecked();
    await user.type(screen.getByLabelText("Nome della dispensa"), "Garage");
    await user.click(within(whose).getByRole("radio", { name: "Casa NonLoSo" }));
    await user.click(screen.getByRole("button", { name: "Crea la dispensa" }));
    await opened({ name: "Garage" });
    expect(fetchMock.mock.calls.some(([url, init]) => init?.method === "POST" && url.endsWith(`/houses/${MILANO.id}/pantries`))).toBe(true);
    expect(words()).toEqual(["La mia", "Casa NonLoSo · Cucina", "Casa NonLoSo · Garage"]);
  });

  it("deleting one opens another and says which one is gone; deleting the last goes to the form", async () => {
    const user = userEvent.setup();
    writePreference("pantryId", HOME.id);
    // The list takes its time after the deletion: the one that is gone does not open again meanwhile.
    const again = deferred<void>();
    let reads = 0;
    const { router } = renderAt(`/dispense/${HOME.id}`, [HOME, CELLAR], [], {
      "GET /pantries": async () => {
        if (reads++ > 0) await again.promise;
        return json({ items: reads > 1 ? [summary(CELLAR)] : [summary(HOME), summary(CELLAR)] });
      },
    });
    await opened(HOME);
    await fromMenu(user, "Elimina dispensa");
    await user.click(screen.getByRole("button", { name: "Elimina" }));
    await opened(CELLAR);
    expect(screen.getByText("Hai eliminato «Casa».")).toBeInTheDocument();
    expect(screen.queryByText("Dispensa non trovata")).toBeNull();
    // Nothing takes the place of the one in use without being asked.
    expect(readPreference("pantryId")).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());

    await fromMenu(user, "Elimina dispensa");
    await user.click(screen.getByRole("button", { name: "Elimina" }));
    await screen.findByText("Ancora nessuna dispensa", undefined, LAZY);
    expect(router.state.location.pathname).toBe("/dispense");
    expect(readPreference("lastPantryId")).toBeNull();
  });

  it("a house's one that one may not delete: the window says who can", async () => {
    const user = userEvent.setup();
    const { fetchMock } = renderAt("/dispense", [SHARED], [MILANO], {
      [`GET /pantries/${SHARED.id}`]: () => json({ ...summary(SHARED), canDelete: false, lots: [] }),
    });
    await opened(SHARED);
    await user.click(screen.getByRole("button", { name: MENU }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Rinomina", "Nuova dispensa", "Copia tra le mie", "Elimina dispensa"]);
    await user.click(screen.getByRole("menuitem", { name: "Elimina dispensa" }));
    const dialog = screen.getByRole("dialog", { name: "Elimina dispensa" });
    expect(within(dialog).getByText(/la elimina chi gestisce la casa o chi l'ha creata/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Elimina" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Ho capito" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE")).toEqual([]);
  });

  it("the address of one that is not there: said, and the button opens one that is", async () => {
    const user = userEvent.setup();
    writePreference("lastPantryId", id(6));
    const { router, fetchMock } = renderAt(`/dispense/${id(6)}`, [HOME]);
    // What happened is what gets the focus, not the title every pantry has.
    expect(await screen.findByRole("heading", { level: 2, name: "Dispensa non trovata" }, LAZY)).toHaveFocus();
    expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Le tue dispense" }));
    await opened(HOME);
    expect(router.state.location.pathname).toBe(`/dispense/${HOME.id}`);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith(`/pantries/${id(6)}`)).length).toBeLessThan(3);
  });

  it("only the switch makes it the one in use for the shopping, and it says what that does", async () => {
    const user = userEvent.setup();
    writePreference("pantryId", HOME.id);
    renderAt(`/dispense/${CELLAR.id}`, [HOME, CELLAR]);
    await opened(CELLAR);
    expect(screen.getByText(/^Ora idee, costi e nuove liste usano «Casa»/)).toBeInTheDocument();
    expect(forShopping()).not.toBeChecked();
    await user.click(forShopping());
    expect(readPreference("pantryId")).toBe(CELLAR.id);
    expect(forShopping()).toBeChecked();
    expect(screen.getByText(/^Idee, costi e nuove liste usano quello che c'è qui/)).toBeInTheDocument();
    // And back: none is, not the one before.
    await user.click(forShopping());
    expect(readPreference("pantryId")).toBeNull();
  });

  it("none in use: it says so, and offers this one", async () => {
    renderAt(`/dispense/${HOME.id}`, [HOME, CELLAR]);
    await opened(HOME);
    expect(forShopping()).not.toBeChecked();
    expect(forShopping()).toHaveAccessibleDescription("Ora idee, costi e nuove liste non usano nessuna dispensa. Vale solo su questo dispositivo.");
  });
});

/** As in the app: what was read less than 30 s ago is not asked for again. */
const PROD = { staleTime: 30_000 };
const DOWN = () => apiError(500, "INTERNAL");
const GONE = () => apiError(404, "NOT_FOUND");
const listOf = (...p: Pantry[]) => json({ items: p.map(summary) });

describe("when something does not answer", { timeout: 20_000 }, () => {
  it("a house still on its way does not hide the pantry, and its place fills in without taking the focus", async () => {
    const user = userEvent.setup();
    const late = deferred<Response>();
    renderAt(`/dispense/${HOME.id}`, [HOME, SHARED], [MILANO], { [`GET /houses/${MILANO.id}/pantries`]: () => late.promise });
    await opened(HOME);
    // The row is there already, so the food stays where it is when the rest comes.
    await waitFor(() => expect(words()).toEqual(["La mia"]));
    const field = screen.getByRole("combobox", { name: /Aggiungi un ingrediente/ });
    await user.type(field, "ri");
    await act(async () => late.resolve(listOf(SHARED)));
    await waitFor(() => expect(words()).toEqual(["La mia", "Casa NonLoSo"]));
    expect(field).toHaveFocus();
    expect(field).toHaveValue("ri");
  });

  it("«Boh, dispensa» does not wait for a house either, when it knows where to go", async () => {
    writePreference("lastPantryId", CELLAR.id);
    renderAt("/dispense", [HOME, CELLAR], [MILANO], { [`GET /houses/${MILANO.id}/pantries`]: () => new Promise<Response>(() => {}) });
    await opened(CELLAR);
  });

  it("a house's only pantry: no choice of one while its list is on its way", async () => {
    renderAt(`/dispense/${SHARED.id}`, [SHARED], [MILANO], { [`GET /houses/${MILANO.id}/pantries`]: () => new Promise<Response>(() => {}) });
    await opened(SHARED);
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Casa NonLoSo" })[0]).toHaveAttribute("href", `/casa/${MILANO.id}`));
    expect(choice()).toBeNull();
  });

  it("a pantry that cannot be read leaves the others to go to", async () => {
    const user = userEvent.setup();
    renderAt(`/dispense/${CELLAR.id}`, [HOME, CELLAR], [], { [`GET /pantries/${CELLAR.id}`]: DOWN });
    await screen.findByRole("button", { name: "Riprova" }, LAZY);
    expect(words()).toEqual(["Casa", "Cantina"]);
    await user.click(within(choice()!).getByRole("link", { name: "Casa" }));
    await opened(HOME);
    expect(screen.queryByRole("button", { name: "Riprova" })).toBeNull();
  });

  it("another one in place of the last, whose house did not answer: the last one stays the last", async () => {
    const user = userEvent.setup();
    writePreference("lastPantryId", SHARED.id);
    renderAt("/dispense", [HOME, CELLAR, SHARED], [MILANO], { [`GET /houses/${MILANO.id}/pantries`]: DOWN });
    await opened(HOME);
    await screen.findByText("Non riusciamo a mostrarti tutte le dispense.", undefined, LAZY);
    expect(readPreference("lastPantryId")).toBe(SHARED.id);
    // One the person goes to does count.
    await user.click(screen.getByRole("link", { name: "Cantina" }));
    await opened(CELLAR);
    await waitFor(() => expect(readPreference("lastPantryId")).toBe(CELLAR.id));
  });

  it("the form for a house's first one stays while another house keeps failing", async () => {
    const user = userEvent.setup();
    let asked = 0;
    renderAt(`/dispense?casa=${MARE.id}`, [HOME], [MILANO, MARE], {
      [`GET /houses/${MILANO.id}/pantries`]: () => {
        asked++;
        return DOWN();
      },
    });
    const name = await screen.findByLabelText("Nome della dispensa", undefined, LAZY);
    await user.clear(name);
    await user.type(name, "Scaffale");
    // The form reads the lists too, and that asks the house again: it must still be the same form.
    await waitFor(() => expect(asked).toBeGreaterThan(2), LAZY);
    await screen.findByText("Non riusciamo a mostrarti tutte le dispense.", undefined, LAZY);
    expect(name).toBeInTheDocument();
    expect(name).toHaveValue("Scaffale");
  });

  it("one's own first one can be made even if a house did not answer, and is not put in use by itself", async () => {
    const user = userEvent.setup();
    renderAt("/dispense?mia", [], [MILANO], { [`GET /houses/${MILANO.id}/pantries`]: DOWN });
    await user.click(await screen.findByRole("button", { name: "Crea la dispensa" }, LAZY));
    await opened({ name: "Dispensa" });
    // That house may have one: nobody knows that this is the first.
    expect(readPreference("pantryId")).toBeNull();
  });
});

describe("where the focus goes", { timeout: 20_000 }, () => {
  it("to the title, from a pantry to a house without one and back", async () => {
    const user = userEvent.setup();
    renderAt("/dispense", [HOME], [MARE]);
    await opened(HOME);
    await user.click(await screen.findByRole("link", { name: "Casa al mare" }));
    await screen.findByText("Casa al mare non ha ancora una dispensa", undefined, LAZY);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
    await user.click(screen.getByRole("link", { name: "La mia" }));
    await opened(HOME);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });

  it("what was deleted is written in a region that is already there, or it may not be read aloud", () => {
    expect(renderToStaticMarkup(<DeletedNotice arrival={{ arrived: true, deleted: "Casa" }} />)).toMatch(/^<p role="status"[^>]*><\/p>$/);
  });
});

describe("one that is no longer there", { timeout: 20_000 }, () => {
  it("out of a house: the house goes from the choice too, not left as one without a pantry", async () => {
    const user = userEvent.setup();
    let out = false;
    const { client } = renderAt(
      `/dispense/${SHARED.id}`,
      [HOME, SHARED],
      [MILANO],
      {
        "GET /houses": () => json({ items: out ? [] : [MILANO], maxHouses: 5 }),
        [`GET /houses/${MILANO.id}/pantries`]: () => (out ? GONE() : listOf(SHARED)),
        [`GET /pantries/${SHARED.id}`]: () => (out ? GONE() : json(detail(SHARED))),
      },
      PROD,
    );
    await opened(SHARED);
    await waitFor(() => expect(words()).toEqual(["La mia", "Casa NonLoSo"]));
    out = true;
    // What the page does by itself every 15 s.
    await act(() => client.invalidateQueries({ queryKey: queryKeys.pantry(SHARED.id), exact: true }));
    await screen.findByRole("heading", { level: 2, name: "Dispensa non trovata" }, LAZY);
    await user.click(screen.getByRole("link", { name: "Le tue dispense" }));
    await opened(HOME);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Casa NonLoSo" })).toBeNull());
    expect(choice()).toBeNull();
  });

  /** «Cantina» is looked at, then deleted from another device while one is elsewhere. */
  async function deletedElsewhere(left: Pantry[]) {
    let gone = false;
    const now = () => (gone ? left : [...left, CELLAR]);
    const r = renderAt(
      `/dispense/${CELLAR.id}`,
      [HOME, CELLAR],
      [],
      { "GET /pantries": () => listOf(...now()), [`GET /pantries/${CELLAR.id}`]: () => (gone ? GONE() : json(detail(CELLAR))) },
      PROD,
    );
    await opened(CELLAR);
    await waitFor(() => expect(readPreference("lastPantryId")).toBe(CELLAR.id));
    await act(() => r.router.navigate("/liste"));
    await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
    gone = true;
    return r;
  }

  it("the last one, deleted elsewhere: «Boh, dispensa» opens another", async () => {
    const { client, router } = await deletedElsewhere([HOME]);
    client.removeQueries({ queryKey: queryKeys.pantry(CELLAR.id) });
    await act(() => router.navigate("/dispense"));
    await opened(HOME);
    expect(screen.queryByText("Dispensa non trovata")).toBeNull();
    await act(() => router.navigate(-1));
    await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
  });

  it("the same, with its food still on screen for a moment: it says which one is gone", async () => {
    const { client, router } = await deletedElsewhere([HOME]);
    await act(() => client.invalidateQueries({ queryKey: queryKeys.pantry(CELLAR.id), exact: true, refetchType: "none" }));
    await act(() => router.navigate("/dispense"));
    await opened(HOME);
    expect(await screen.findByText("«Cantina» non c'è più.")).toBeInTheDocument();
  });

  it("the same, and it was the only one: the form for a new one", async () => {
    const { client, router } = await deletedElsewhere([]);
    client.removeQueries({ queryKey: queryKeys.pantry(CELLAR.id) });
    await act(() => router.navigate("/dispense"));
    await screen.findByText("Ancora nessuna dispensa", undefined, LAZY);
  });

  it("its own address still says it is not there", async () => {
    const { client, router } = await deletedElsewhere([HOME]);
    client.removeQueries({ queryKey: queryKeys.pantry(CELLAR.id) });
    await act(() => router.navigate(`/dispense/${CELLAR.id}`));
    await screen.findByRole("heading", { level: 2, name: "Dispensa non trovata" }, LAZY);
  });

  it("lists that go on naming one that is not there do not send round in circles", async () => {
    const { fetchMock } = renderAt("/dispense", [HOME], [], { [`GET /pantries/${HOME.id}`]: GONE });
    await waitFor(() => expect(screen.queryByText(/Dispensa non trovata|Ancora nessuna dispensa/)).not.toBeNull(), LAZY);
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith(`/pantries/${HOME.id}`)).length).toBeLessThan(5);
  });

  it("«Indietro» after deleting one never stops at its page", async () => {
    const user = userEvent.setup();
    const { router } = renderAt(`/dispense/${HOME.id}`, [HOME, CELLAR]);
    await opened(HOME);
    await user.click(await screen.findByRole("link", { name: "Cantina" }));
    await opened(CELLAR);
    await user.click(within(choice()!).getByRole("link", { name: "Casa" }));
    await opened(HOME);
    await fromMenu(user, "Elimina dispensa");
    await user.click(screen.getByRole("button", { name: "Elimina" }));
    await opened(CELLAR);
    await act(() => router.navigate(-2));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/dispense/${CELLAR.id}`));
    await opened(CELLAR);
    expect(screen.queryByText("Dispensa non trovata")).toBeNull();
  });
});

it("a second pantry is not put in use for the shopping by itself", { timeout: 20_000 }, async () => {
  const user = userEvent.setup();
  renderAt("/dispense", [HOME]);
  await opened(HOME);
  await fromMenu(user, "Nuova dispensa");
  await user.type(screen.getByLabelText("Nome della dispensa"), "Garage");
  await user.click(screen.getByRole("button", { name: "Crea la dispensa" }));
  await opened({ name: "Garage" });
  expect(readPreference("pantryId")).toBeNull();
});

it("«Casa» goes before a house's name unless the name says it already", () => {
  expect(["NonLoSo", "Casali", "Casa al mare", "La nostra casa", "Casetta", "La Casina blu"].map(houseLabel)).toEqual([
    "Casa NonLoSo",
    "Casa Casali",
    "Casa al mare",
    "La nostra casa",
    "Casetta",
    "La Casina blu",
  ]);
});
