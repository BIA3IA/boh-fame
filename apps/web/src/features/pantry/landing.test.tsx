import type { HouseSummary, PantryDetail, PantrySummary } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { apiError, deferred, type Handler, json, renderRoutes, stubApi } from "../../test-utils.tsx";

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
function renderAt(path: string, start: Pantry[], houses: HouseSummary[] = [], extra: Record<string, Handler> = {}) {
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
  return { ...renderRoutes(routes, path), fetchMock };
}

const LAZY = { timeout: 8000 };
/** The page of that pantry is up: its name is in the title, for the tab and for who listens. */
const opened = (p: { name: string }) => screen.findByRole("heading", { level: 1, name: `Boh, dispensa: ${p.name}` }, LAZY);
const choice = () => screen.queryByRole("navigation", { name: "Dispense" });
const words = () => within(choice()!).getAllByRole("link").map((a) => a.textContent);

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

it("«Dispensa» in the bar, pressed from a pantry, leaves no second step for «Indietro»", { timeout: 20_000 }, async () => {
  const user = userEvent.setup();
  const { router } = renderAt("/liste", [HOME, CELLAR]);
  await screen.findByRole("heading", { level: 1, name: "Boh, lista della spesa" }, LAZY);
  const bar = screen.getByRole("navigation", { name: "Principale (mobile)" });
  await user.click(within(bar).getByRole("link", { name: /dispensa/i }));
  await opened(HOME);
  await user.click(within(bar).getByRole("link", { name: /dispensa/i }));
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
    expect(screen.getByRole("button", { name: "Nuova dispensa" })).toBeInTheDocument();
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
    expect(choice()).toBeNull();
    expect(screen.getByText("Non riusciamo a mostrarti tutte le dispense.")).toBeInTheDocument();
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
    expect(screen.queryByRole("button", { name: "Nuova dispensa" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Crea la dispensa" }));
    await opened({ name: "Dispensa" });
    // The form is gone: the focus lands on the title of what it made.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa: Dispensa" })).toHaveFocus());
    expect(readPreference("pantryId")).toBe(id(7));
    expect(screen.getByText("In uso per la spesa")).toBeInTheDocument();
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
    await user.click(screen.getByRole("button", { name: "Nuova dispensa" }));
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
    vi.stubGlobal("confirm", () => true);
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
    await user.click(screen.getByText("Nome e altre azioni"));
    await user.click(screen.getByRole("button", { name: "Elimina dispensa" }));
    await opened(CELLAR);
    expect(screen.getByText("Hai eliminato «Casa».")).toBeInTheDocument();
    expect(screen.queryByText("Dispensa non trovata")).toBeNull();
    // Nothing takes the place of the one in use without being asked.
    expect(readPreference("pantryId")).toBeNull();
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());

    await user.click(screen.getByText("Nome e altre azioni"));
    await user.click(screen.getByRole("button", { name: "Elimina dispensa" }));
    await screen.findByText("Ancora nessuna dispensa", undefined, LAZY);
    expect(router.state.location.pathname).toBe("/dispense");
    expect(readPreference("lastPantryId")).toBeNull();
  });

  it("the address of one that is not there: said, and the button opens one that is", async () => {
    const user = userEvent.setup();
    writePreference("lastPantryId", id(6));
    const { router, fetchMock } = renderAt(`/dispense/${id(6)}`, [HOME]);
    await screen.findByRole("heading", { level: 2, name: "Dispensa non trovata" }, LAZY);
    expect(screen.getByRole("heading", { level: 1, name: "Boh, dispensa" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Le tue dispense" }));
    await opened(HOME);
    expect(router.state.location.pathname).toBe(`/dispense/${HOME.id}`);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith(`/pantries/${id(6)}`)).length).toBeLessThan(3);
  });

  it("only the button makes it the one in use for the shopping, and it says what that does", async () => {
    const user = userEvent.setup();
    writePreference("pantryId", HOME.id);
    renderAt(`/dispense/${CELLAR.id}`, [HOME, CELLAR]);
    await opened(CELLAR);
    expect(screen.getByText(/ora partono da «Casa»/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Usala per la spesa" }));
    expect(readPreference("pantryId")).toBe(CELLAR.id);
    expect(screen.getByText("In uso per la spesa")).toBeInTheDocument();
    expect(screen.getByText(/quello che hai già non te lo facciamo ricomprare/)).toHaveFocus();
  });
});
