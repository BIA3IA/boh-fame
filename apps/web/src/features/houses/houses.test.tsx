import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { writePreference } from "../../lib/preferences.ts";
import { deferred } from "../../test-utils.tsx";

const PRINCIPAL = "99999999-9999-4999-8999-999999999999";
const HOUSE = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";
const LIST = "33333333-3333-4333-8333-333333333333";
const ROW = "44444444-4444-4444-8444-444444444444";
const ANNA = "55555555-5555-4555-8555-555555555555";
const BRUNO = "66666666-6666-4666-8666-666666666666";
const NOW = "2026-12-19T10:00:00.000Z";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = { principalId: PRINCIPAL, kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => json({ error: { code: "NOT_FOUND", message: "Non trovato.", fieldErrors: {}, retryable: false, requestId: "r" } }, 404);

function house(role: "admin" | "member") {
  return {
    id: HOUSE,
    name: "Casa Milano",
    settings: { membersCanInvite: false },
    version: 3,
    createdAt: NOW,
    maxMembers: 6,
    me: { memberId: role === "admin" ? ANNA : BRUNO, displayName: role === "admin" ? "Anna" : "Bruno", role, implicitManager: false, canInvite: role === "admin" },
    members: [
      { id: ANNA, displayName: "Anna", role: "admin", manages: true, joinedAt: NOW, invitedByName: null, isMe: role === "admin" },
      { id: BRUNO, displayName: "Bruno", role: "member", manages: false, joinedAt: NOW, invitedByName: "Anna", isMe: role === "member" },
    ],
  };
}

const item = {
  id: ROW,
  origin: "manual",
  content: null,
  name: "latte",
  quantityText: null,
  department: "altro",
  note: null,
  checked: true,
  checkedAt: NOW,
  checkVersion: 1,
  checkedBy: { name: "Giulia", inHouse: false },
  addedBy: { name: null, inHouse: false },
  state: "needed",
  topUp: null,
  paidCents: null,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
};

const houseList = {
  id: LIST,
  name: "Spesa di sabato",
  owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" },
  canDelete: false,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: 1,
  checkedCount: 1,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [],
  items: [item],
  context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  notice: "pantry_not_in_house",
  coveredByPantry: [],
  totals: { knownCents: null, undeterminedRows: 1, complete: false },
};

type Routes = Record<string, () => Response | Promise<Response>>;

function renderAt(path: string, extra: Routes = {}) {
  const handlers: Routes = {
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /houses": () => json({ items: [{ id: HOUSE, name: "Casa Milano", role: "member", memberCount: 2 }], maxHouses: 5 }),
    "GET /pantries": () => json({ items: [] }),
    "GET /sales-contexts": () => json({ items: [] }),
    ...extra,
  };
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/^\/api\/v1/, "").replace(/\?.*$/, "");
    const handler = handlers[`${init?.method ?? "GET"} ${path}`];
    return handler ? handler() : notFound();
  });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("«Casa» page", { timeout: 20_000 }, () => {
  it("an admin gets the controls: invite, roles, remove, the switch, delete", async () => {
    renderAt(`/casa/${HOUSE}`, { [`GET /houses/${HOUSE}`]: () => json(house("admin")), [`GET /houses/${HOUSE}/invites`]: () => json({ items: [] }) });
    expect(await screen.findByRole("heading", { level: 1, name: "Casa Milano" }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Crea il link" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Anche gli altri possono invitare" })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Elimina la casa" })).toBeInTheDocument();
    expect(screen.getByText(/con il link di Anna/)).toBeInTheDocument();
    // What one does to a person is behind «⋯», on their row only.
    expect(screen.getAllByRole("button", { name: /^Altro, / })).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole("button", { name: "Altro, Bruno" }));
    expect((await screen.findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Nomina amministratore", "Togli dalla casa"]);
  });

  it("the «invitare» switch keeps focus while its change is saved", async () => {
    const patch = deferred<Response>();
    renderAt(`/casa/${HOUSE}`, {
      [`GET /houses/${HOUSE}`]: () => json(house("admin")),
      [`GET /houses/${HOUSE}/invites`]: () => json({ items: [] }),
      [`PATCH /houses/${HOUSE}`]: () => patch.promise,
    });
    const sw = await screen.findByRole("switch", { name: "Anche gli altri possono invitare" }, { timeout: 3000 });
    sw.focus();
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-disabled", "true"));
    expect(sw).not.toBeDisabled();
    expect(sw).toHaveFocus();
    await act(async () => patch.resolve(json({ ...house("admin"), settings: { membersCanInvite: true }, version: 4 })));
    await waitFor(() => expect(sw).toBeChecked());
    // Same element, still focused: the panel isn't remounted for the new version.
    expect(sw).toHaveFocus();
  });

  it("a member sees an explanation instead of the controls, and the invites are never asked for", async () => {
    const fetchMock = renderAt(`/casa/${HOUSE}`, { [`GET /houses/${HOUSE}`]: () => json(house("member")) });
    expect(await screen.findByRole("heading", { level: 1, name: "Casa Milano" }, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.getByText("Bruno (tu)")).toBeInTheDocument();
    expect(screen.getByText(/I link d'invito li crea chi amministra la casa: chiedi a Anna/)).toBeInTheDocument();
    for (const name of ["Crea il link", /^Altro, /, "Elimina la casa"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("button", { name: "Voglio uscire" })).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/invites"))).toBe(false);
  });

  it("before leaving says what of one's own stays: comments can go, not every option", async () => {
    renderAt(`/casa/${HOUSE}`, { [`GET /houses/${HOUSE}`]: () => json(house("member")) });
    fireEvent.click(await screen.findByRole("button", { name: "Voglio uscire" }, { timeout: 8000 }));
    expect(screen.getByText("I tuoi commenti sui pasti restano: se vuoi, eliminali prima di uscire, dopo non puoi più.")).toBeInTheDocument();
    expect(screen.getByText(/^Restano anche le opzioni che hai proposto: prima di uscire puoi ritirare solo quelle dei pasti ancora da decidere, e resta scritto che le avevi proposte/)).toBeInTheDocument();
    expect(screen.getByText(/ricette che avevi condiviso con la casa smettono di esserlo/)).toBeInTheDocument();
  });

  it("a house one is not in is a page that does not exist", async () => {
    renderAt(`/casa/${GONE}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Pagina non trovata" }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByText("Casa Milano")).toBeNull();
  });
});

describe("house invite page", () => {
  it("without a token says the link is incomplete", async () => {
    renderAt("/casa/invito");
    expect(await screen.findByRole("heading", { level: 1, name: "Invito non trovato" }, { timeout: 3000 })).toBeInTheDocument();
  });

  it("an expired, revoked or used link always reads the same", async () => {
    window.sessionStorage.setItem("bohfame.pendingHouseInvite", "a".repeat(32));
    renderAt("/casa/invito", { "POST /houses/invite-preview": notFound });
    expect(await screen.findByRole("heading", { level: 1, name: "Questo invito non vale più" }, { timeout: 3000 })).toBeInTheDocument();
  });
});

describe("owner selector and house lists", () => {
  it("a remembered house one left falls back to «Le mie» without an error", async () => {
    writePreference(`owner.${PRINCIPAL}`, GONE);
    renderAt("/liste", { "GET /shopping-lists": () => json({ items: [] }) });
    const mine = await screen.findByRole("button", { name: "Le mie" }, { timeout: 3000 });
    expect(mine).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Casa Milano" })).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByText("Nessuna lista per ora")).toBeInTheDocument();
  });

  it("a house list says whose it is, who ticked and added, and why its pantry went", async () => {
    renderAt(`/liste/${LIST}`, { [`GET /shopping-lists/${LIST}`]: () => json(houseList), [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }) });
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa di sabato" }, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText(/Tutti in casa la vedono, la spuntano e la cambiano/)).toBeInTheDocument();
    expect(screen.getByText(/La dispensa con cui era calcolata non è di questa casa/)).toBeInTheDocument();
    expect(screen.getByText(/^spuntata da Giulia \(non è più in casa\) (alle|il)/)).toBeInTheDocument();
    // Who added it is in the row's details, in its aisle that starts closed (all in the cart).
    fireEvent.click(screen.getByRole("button", { name: /^Altro/, expanded: false }));
    fireEvent.click(screen.getByRole("button", { name: "Dettagli di latte" }));
    expect(screen.getByText("aggiunta a mano da una persona che non è più in casa")).toBeVisible();
    // Not the creator nor a manager: archive, not delete; and a copy is always possible.
    fireEvent.click(screen.getByRole("button", { name: "Opzioni" }));
    expect(screen.getByRole("button", { name: "Archivia" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Elimina" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Fanne una copia per te/ }));
    expect(screen.getByRole("button", { name: "Copia tra le mie" })).toBeInTheDocument();
  });

  it("closing «Fanne una copia per te» does not forget a copy that failed: the retry keeps its key", async () => {
    const fetchMock = renderAt(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(houseList),
      [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
      [`POST /shopping-lists/${LIST}/copy`]: () => json({ error: { code: "INTERNAL", message: "Copia non riuscita.", fieldErrors: {}, retryable: true, requestId: "r" } }, 500),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Opzioni" }, { timeout: 3000 }));
    const manage = screen.getByRole("button", { name: /^Fanne una copia per te/ });
    const keys = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/copy")).map(([, init]) => new Headers(init?.headers).get("idempotency-key"));
    fireEvent.click(manage);
    fireEvent.click(screen.getByRole("button", { name: "Copia tra le mie" }));
    expect(await screen.findByText("Copia non riuscita.")).toBeInTheDocument();
    fireEvent.click(manage);
    expect(screen.queryByRole("button", { name: "Copia tra le mie" })).toBeNull();
    fireEvent.click(manage);
    fireEvent.click(screen.getByRole("button", { name: "Copia tra le mie" }));
    await waitFor(() => expect(keys()).toHaveLength(2));
    expect(keys()[0]).toBeTruthy();
    expect(keys()[1]).toBe(keys()[0]);
  });

  it("a tick the API cannot take now (a deploy, 503) waits in the queue instead of being dropped", async () => {
    const unavailable = () => json({ error: { code: "DEPENDENCY_UNAVAILABLE", message: "Riprova.", fieldErrors: {}, retryable: true, requestId: "r" } }, 503);
    const fetchMock = renderAt(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json(houseList),
      [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
      [`PUT /shopping-lists/${LIST}/items/${ROW}/check`]: unavailable,
    });
    // All in the cart when the page opened, its aisle starts closed.
    fireEvent.click(await screen.findByRole("button", { name: /^Altro/, expanded: false }, { timeout: 3000 }));
    const box = screen.getByRole("checkbox", { name: /^Latte/ });
    fireEvent.click(box);
    expect(await screen.findByText("non ancora salvata")).toBeInTheDocument();
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => String(url).endsWith("/check") && init?.method === "PUT")).toBe(true));
    // Still waiting, with the counter seen before the change, so a retry cannot undo someone else's tick.
    await vi.waitFor(() => {
      const saved = JSON.parse(window.sessionStorage.getItem(`bohfame.checks.${PRINCIPAL}.${LIST}`) ?? "{}");
      expect(saved[ROW]).toEqual({ checked: false, base: 1, offline: true });
    });
    expect(box).not.toBeChecked();
    expect(screen.queryByRole("alert", { name: /Non siamo riusciti/ })).toBeNull();
  });

  it("a tick on an amount that changed meanwhile: said with before and now, the list read again, the other ticks kept (issue #130)", async () => {
    const OTHER = "99999999-9999-4999-8999-999999999999";
    const amount = (quantityText: string) => ({ required: null, missing: null, hasUnknownPart: false, quantityText, packages: null });
    const row = { ...item, name: "birre", quantityText: "2 bottiglie" as string | null, checked: false, checkedAt: null as string | null, checkedBy: null };
    let items = [row, { ...row, id: OTHER, name: "pane", quantityText: null }];
    const busy = () => json({ error: { code: "DEPENDENCY_UNAVAILABLE", message: "Riprova.", fieldErrors: {}, retryable: true, requestId: "r" } }, 503);
    const stale = () => {
      items = items.map((i) => (i.id === ROW ? { ...i, quantityText: "6 bottiglie", version: 1 } : i));
      return json({ error: { code: "VERSION_CONFLICT", message: "…", fieldErrors: {}, retryable: false, requestId: "r", currentVersion: 1, details: { now: amount("6 bottiglie") } } }, 409);
    };
    let answer: () => Response = stale;
    const fetchMock = renderAt(`/liste/${LIST}`, {
      [`GET /shopping-lists/${LIST}`]: () => json({ ...houseList, items, checkedCount: 0, itemCount: 2 }),
      [`GET /houses/${HOUSE}/pantries`]: () => json({ items: [] }),
      [`PUT /shopping-lists/${LIST}/items/${ROW}/check`]: () => answer(),
      [`PUT /shopping-lists/${LIST}/items/${OTHER}/check`]: busy,
    });
    const sent = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(`${ROW}/check`)).map(([, init]) => JSON.parse(String(init!.body)));
    fireEvent.click(await screen.findByRole("checkbox", { name: /^Pane/ }, { timeout: 3000 }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Birre/ }));
    expect(await screen.findByText("Era «2 bottiglie», adesso è «6 bottiglie»: spunta non salvata.")).toBeInTheDocument();
    expect(sent()).toEqual([{ checked: true, seen: amount("2 bottiglie") }]);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: /^Birre/ })).not.toBeChecked());
    expect(screen.getByRole("checkbox", { name: /^Pane/ })).toBeChecked();

    // Read again, «Spunta di nuovo» sends the amount of now.
    await waitFor(() => expect(screen.getByText(/^6 bottiglie/)).toBeInTheDocument());
    answer = () => {
      items = items.map((i) => (i.id === ROW ? { ...i, checked: true, checkedAt: NOW, checkVersion: 2 } : i));
      return json(items[0]);
    };
    fireEvent.click(screen.getByRole("button", { name: "Spunta di nuovo: birre" }));
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual({ checked: true, seen: amount("6 bottiglie") });
    await waitFor(() => expect(screen.queryByText(/spunta non salvata/)).toBeNull());
    expect(screen.getByRole("checkbox", { name: /^Birre/ })).toBeChecked();
  });
});
