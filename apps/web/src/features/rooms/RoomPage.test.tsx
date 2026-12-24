import type { RoomView, RoundCandidate, ShoppingItem } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi, type Handler } from "../../test-utils.tsx";
import { roomListQuery, roomQuery } from "./data.ts";

const ROOM = "11111111-1111-4111-8111-111111111111";
const ROUND = "22222222-2222-4222-8222-222222222222";
const CANDIDATE = "33333333-3333-4333-8333-333333333333";
const ME = "44444444-4444-4444-8444-444444444444";
const HOST = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-19T10:00:00.000Z";
const LATER = new Date(Date.now() + 86_400_000).toISOString();
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };

const candidate: RoundCandidate = {
  id: CANDIDATE,
  position: 0,
  recipeId: null,
  recipeVersionId: null,
  title: "Pasta al pesto",
  imageUrl: null,
  imageAlt: null,
  totalMinutes: 20,
  difficulty: "easy",
  isPublic: false,
  compatibility: { status: "compatible", notes: [], contains: [] },
  estimate: null,
  quoteId: null,
  myVote: null,
  result: { outcome: "pending", yes: 0, maybe: 0, no: 0, missing: 2, selectable: false, rank: 1 },
};

const room: RoomView = {
  id: ROOM,
  name: "Cena di sabato",
  mode: "vote",
  state: "voting",
  version: 1,
  createdAt: NOW,
  expiresAt: LATER,
  maxMembers: 12,
  me: { memberId: ME, role: "member", displayName: "Bruno", constraints: { diet: null, excludedIngredientIds: [], allergens: [] }, useTaste: false, sharedItems: [] },
  members: [
    { id: HOST, displayName: "Anna", role: "host", isMe: false, waiting: false, joinedAt: NOW },
    { id: ME, displayName: "Bruno", role: "member", isMe: true, waiting: false, joinedAt: NOW },
  ],
  settings: { people: 2, peopleFixed: false, maxTotalMinutes: null, salesContextId: null, storeName: null, budget: null, representedGuestConstraints: null },
  constraintsSummary: null,
  ingredientNames: {},
  sharedAvailability: [],
  sharedRecipes: [],
  inviteActive: true,
  round: {
    id: ROUND,
    revision: 1,
    status: "voting",
    createdAt: NOW,
    meIncluded: true,
    snapshot: { people: 2, storeName: null, budget: null, maxTotalMinutes: null, rulesVersion: "1", sharedItemCount: 0 },
    candidates: [candidate],
    progress: [
      { memberId: HOST, displayName: "Anna", voted: 0, total: 1 },
      { memberId: ME, displayName: "Bruno", voted: 0, total: 1 },
    ],
  },
  notice: null,
  chosen: null,
  wheel: { picks: [], draws: [] },
  list: null,
};

function renderRoom(handlers: Record<string, Handler> = {}) {
  const fetchMock = stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => apiError(401, "SESSION_REQUIRED"),
    "GET /pantries": () => apiError(401, "SESSION_REQUIRED"),
    [`GET /rooms/${ROOM}`]: () => json(room),
    ...handlers,
  });
  return { ...renderRoutes(routes, `/gruppi/${ROOM}`), fetchMock };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("room: the store", { timeout: 20_000 }, () => {
  it("the host is not offered a store only accounts may see", async () => {
    const user = userEvent.setup();
    const store = (n: number, storeName: string, extra: object = {}) => ({
      id: `66666666-6666-4666-8666-66666666666${n}`, providerId: null, storeId: null, retailerId: null, retailerName: null, storeName, address: null, city: null, postalCode: null, area: null,
      channel: "physical", fulfillment: "in_store", currency: "EUR", scope: "public", dataMode: "provider", osmId: null, ...extra,
    });
    renderRoom({
      [`GET /rooms/${ROOM}`]: () => json({ ...room, me: { ...room.me, role: "host" } }),
      "GET /sales-contexts": () => json({ items: [store(1, "Bottega Aperta"), store(2, "Catena Riservata", { accountOnly: true })] }),
    });
    await user.click(await screen.findByText("Impostazioni", {}, LAZY));
    await user.click(await screen.findByRole("button", { name: /Dove fate la spesa/ }));
    expect(await screen.findByRole("option", { name: /Bottega Aperta/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Catena Riservata/ })).not.toBeInTheDocument();
  });
});

describe("room: voting", { timeout: 20_000 }, () => {
  it("the radios stay usable while a vote is saved, and the last choice wins", async () => {
    const user = userEvent.setup();
    const first = deferred<Response>();
    const bodies: Array<{ value: string; expectedVoteVersion: number }> = [];
    // The server keeps the last vote, so the refetch after a save sees it.
    let saved: RoundCandidate["myVote"] = null;
    const withVote = () => ({ ...room, round: { ...room.round!, candidates: [{ ...candidate, myVote: saved }] } });
    renderRoom({
      [`GET /rooms/${ROOM}`]: () => json(withVote()),
      [`PUT /rounds/${ROUND}/votes/${CANDIDATE}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { value: "yes" | "no"; expectedVoteVersion: number };
        bodies.push(body);
        const answer = () => {
          saved = { value: body.value, version: body.expectedVoteVersion + 1 };
          return json(saved);
        };
        return bodies.length === 1 ? first.promise.then(answer) : answer();
      },
    });
    const group = await screen.findByRole("group", { name: "Il tuo voto per Pasta al pesto" }, LAZY);
    await user.click(within(group).getByRole("radio", { name: "Sì" }));
    expect(group).not.toBeDisabled();
    expect(group).toHaveAttribute("aria-busy", "true");

    const no = within(group).getByRole("radio", { name: "No" });
    await user.click(no);
    expect(no).toHaveFocus();
    expect(no).toBeChecked();
    expect(bodies).toHaveLength(1);

    await act(async () => first.resolve(json({})));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([
      { value: "yes", expectedVoteVersion: 0 },
      { value: "no", expectedVoteVersion: 1 },
    ]);
    await waitFor(() => expect(group).toHaveAttribute("aria-busy", "false"));
    expect(no).toBeChecked();
  });
});

describe("room: my panel and leaving", { timeout: 20_000 }, () => {
  it("«Salva i vincoli» keeps focus once saved, and an error is announced", async () => {
    const user = userEvent.setup();
    let fail = true;
    renderRoom({
      [`PUT /rooms/${ROOM}/me/constraints`]: () =>
        fail ? apiError(500, "INTERNAL", "Non siamo riusciti a salvare i vincoli.") : json({ ...room, me: { ...room.me, constraints: { diet: "vegetariano", excludedIngredientIds: [], allergens: [] } } }),
    });
    await user.click(await screen.findByRole("radio", { name: "Vegetariano" }, LAZY));
    const save = screen.getByRole("button", { name: "Salva i vincoli" });
    await user.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Non siamo riusciti a salvare i vincoli.");

    fail = false;
    await user.click(save);
    expect(await screen.findByText("Vincoli salvati.")).toBeInTheDocument();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).not.toBeDisabled();
    expect(save).toHaveFocus();
  });

  it("«Usa i miei gusti» is off, saved at once, and only offered to an account", async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    renderRoom({
      "GET /me": () => json({ principalId: ME, kind: "account", expiresAt: LATER, account: { email: null }, preferences: {} }),
      "GET /pantries": () => json({ items: [] }),
      "GET /recipes": () => json({ items: [], nextCursor: null }),
      [`PUT /rooms/${ROOM}/me/taste`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { useTaste: boolean };
        bodies.push(body);
        return json({ ...room, me: { ...room.me, useTaste: body.useTaste } });
      },
    });
    await user.click(await screen.findByText("I tuoi gusti", undefined, LAZY));
    const toggle = await screen.findByRole("switch", { name: "Usa i miei gusti per i suggerimenti" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(bodies).toEqual([{ useTaste: true }]);
    expect(toggle).toHaveFocus();
  });

  it("a guest is asked to sign in instead of the switch", async () => {
    const user = userEvent.setup();
    renderRoom();
    await user.click(await screen.findByText("I tuoi gusti", undefined, LAZY));
    expect(screen.queryByRole("switch", { name: "Usa i miei gusti per i suggerimenti" })).toBeNull();
    expect(screen.getByText(/Per usare quello che ti è piaciuto nei suggerimenti della stanza serve un account/)).toBeInTheDocument();
  });

  it("an error while leaving is announced", async () => {
    const user = userEvent.setup();
    renderRoom({ [`DELETE /rooms/${ROOM}/members/${ME}`]: () => apiError(500, "INTERNAL", "Non siamo riusciti a farti uscire.") });
    await user.click(await screen.findByRole("button", { name: "Esci dalla stanza" }, LAZY));
    await user.click(screen.getByRole("button", { name: "Sì, esci" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Non siamo riusciti a farti uscire.");
  });
});

describe("room list", { timeout: 20_000 }, () => {
  const amount = (value: string) => ({ required: { value, unit: "g" as const }, missing: { value, unit: "g" as const }, hasUnknownPart: false, quantityText: null, packages: null });
  const row = (value: string, over: Partial<ShoppingItem> = {}): ShoppingItem => ({
    id: CANDIDATE,
    origin: "recipe",
    content: { key: "k", requirementIds: ["k"], ingredientId: null, name: "spaghetti", department: "dispensa", required: amount(value).required, missing: amount(value).missing, hasUnknownPart: false, product: null, uncertainty: null, recipes: [] },
    restock: null,
    name: "spaghetti",
    quantityText: null,
    department: "dispensa",
    note: null,
    checked: false,
    checkedAt: null,
    checkVersion: 0,
    checkedBy: null,
    addedBy: null,
    state: "needed",
    topUp: null,
    paidCents: null,
    addedToPantry: null,
    version: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  });
  const listOf = (items: ShoppingItem[]) => ({
    id: ROUND,
    name: "Spesa della stanza",
    owner: { kind: "room", roomId: ROOM },
    canDelete: false,
    status: "active",
    recipeTitles: [],
    recipes: [],
    itemCount: 1,
    checkedCount: 0,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    selections: [],
    items,
    context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
    notice: null,
    coveredByPantry: [],
    totals: { knownCents: null, undeterminedRows: 1, complete: false },
  });

  it("a tick on an amount that changed meanwhile is not saved: it says before and now, and the list is read again (issue #130)", async () => {
    const user = userEvent.setup();
    let item = row("200");
    const bodies: unknown[] = [];
    const list = () => listOf([item]);
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => apiError(401, "SESSION_REQUIRED"),
      "GET /pantries": () => apiError(401, "SESSION_REQUIRED"),
      [`GET /rooms/${ROOM}`]: () => json(room),
      [`GET /rooms/${ROOM}/list`]: () => json(list()),
      [`PUT /rooms/${ROOM}/list/items/${CANDIDATE}/check`]: (init) => {
        bodies.push(JSON.parse(String(init?.body)));
        if (bodies.length === 1) {
          item = row("800", { version: 1 });
          return json({ error: { code: "VERSION_CONFLICT", message: "…", fieldErrors: {}, retryable: false, requestId: "r", currentVersion: 1, details: { now: amount("800") } } }, 409);
        }
        item = row("800", { version: 1, checked: true, checkedAt: NOW, checkVersion: 1 });
        return json(item);
      },
    });
    renderRoutes(routes, `/gruppi/${ROOM}/lista`);
    const box = () => screen.getByRole("checkbox", { name: /^Spaghetti/ });
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    await user.click(box());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Era 200\s?g, adesso sono 800\s?g: spunta non salvata\./);
    await waitFor(() => expect(box()).not.toBeChecked());
    await waitFor(() => expect(screen.getByText(/^servono 800/)).toBeInTheDocument());
    await user.click(box());
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies).toEqual([{ checked: true, seen: amount("200") }, { checked: true, seen: amount("800") }]);
    await waitFor(() => expect(box()).toBeChecked());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  const base = (over: Record<string, (init: RequestInit | undefined, url: string) => Response | Promise<Response>>) =>
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => apiError(401, "SESSION_REQUIRED"),
      "GET /pantries": () => apiError(401, "SESSION_REQUIRED"),
      ...over,
    });

  it("a room that could not be read is not shown as closed: loading, then the error with a retry", async () => {
    const user = userEvent.setup();
    let failing = true;
    base({
      [`GET /rooms/${ROOM}`]: () => (failing ? apiError(500, "INTERNAL", "Il server non risponde.") : json(room)),
      [`GET /rooms/${ROOM}/list`]: () => json(listOf([row("200")])),
    });
    renderRoutes(routes, `/gruppi/${ROOM}/lista`);
    expect(await screen.findByRole("alert", {}, { timeout: 15_000 })).toHaveTextContent("Il server non risponde.");
    expect(screen.queryByText(/La stanza è (chiusa|scaduta)/)).toBeNull();
    failing = false;
    await user.click(screen.getByRole("button", { name: "Riprova" }));
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    expect(screen.queryByText(/La stanza è (chiusa|scaduta)/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: /^Spaghetti/ })).not.toHaveAttribute("aria-disabled");
  });

  it("never read and failed: no poll puts the page back to «loading» in place of «Riprova»; with something on screen it goes on", () => {
    const error = new Error("boom");
    for (const query of [roomQuery(ROOM), roomListQuery(ROOM)]) {
      const every = (state: object) => (query.refetchInterval as unknown as (q: { state: object }) => number | false)({ state });
      expect(every({ data: undefined, error, fetchFailureCount: 3 })).toBe(false);
      expect(every({ data: { state: "voting" }, error, fetchFailureCount: 3 })).toBeGreaterThan(0);
      expect(every({ data: undefined, error: null, fetchFailureCount: 0 })).toBeGreaterThan(0);
    }
  });

  it("a room that closes while someone edits a row says so, and the open form gives way to the reason", async () => {
    const user = userEvent.setup();
    let state: RoomView["state"] = "voting";
    base({
      [`GET /rooms/${ROOM}`]: () => json({ ...room, state }),
      [`GET /rooms/${ROOM}/list`]: () => json(listOf([row("200")])),
    });
    renderRoutes(routes, `/gruppi/${ROOM}/lista`);
    await user.click(await screen.findByRole("button", { name: "Modifica spaghetti" }, LAZY));
    await user.type(screen.getByLabelText("Nota"), "integrali");
    expect(screen.getByRole("button", { name: "Salva" })).toBeEnabled();
    state = "closed";
    expect(await screen.findByText(/La stanza è stata chiusa: la lista non si può più cambiare/, {}, { timeout: 10_000 })).toBeInTheDocument();
    // The live region says it; the page keeps its own line too.
    expect(screen.getAllByRole("status").some((s) => s.classList.contains("visually-hidden") && /stata chiusa/.test(s.textContent ?? ""))).toBe(true);
    expect(screen.queryByRole("button", { name: "Salva" })).toBeNull();
    // The focus was in the form that went away: it goes back to the button that opened it.
    expect(screen.getByRole("button", { name: "Modifica spaghetti" })).toHaveFocus();
    expect(screen.getByRole("note")).toHaveTextContent(/non è stato salvato/);
    // A closed room does not open the form at all: the reason is there instead.
    await user.click(screen.getByRole("button", { name: "Modifica spaghetti" }));
    await user.click(screen.getByRole("button", { name: "Modifica spaghetti" }));
    expect(screen.queryByRole("textbox", { name: "Nota" })).toBeNull();
    expect(screen.getByText(/La stanza non è più aperta/)).toBeInTheDocument();
  });

  it("saving one field sends only that one: a note someone else wrote meanwhile stays", async () => {
    const user = userEvent.setup();
    let item = row("200");
    const patches: Record<string, unknown>[] = [];
    base({
      [`GET /rooms/${ROOM}`]: () => json(room),
      [`GET /rooms/${ROOM}/list`]: () => json(listOf([item])),
      [`PATCH /rooms/${ROOM}/list/items/${CANDIDATE}`]: (init) => {
        patches.push(JSON.parse(String(init?.body)));
        item = { ...item, paidCents: 250, version: item.version + 1 };
        return json(item);
      },
    });
    renderRoutes(routes, `/gruppi/${ROOM}/lista`);
    await screen.findByRole("button", { name: "Modifica spaghetti" }, LAZY);
    item = { ...item, note: "integrali", version: 1 };
    await user.click(screen.getByRole("button", { name: "Modifica spaghetti" }));
    // The form shows the row as it is now, not as it was when the page opened.
    await waitFor(() => expect(screen.getByLabelText("Nota")).toHaveValue("integrali"), { timeout: 10_000 });
    await user.type(screen.getByLabelText(/^Prezzo pagato/), "2,50");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(patches).toEqual([{ expectedVersion: 1, paidCents: 250 }]));
  });

  it("«Annulla» forgets what was written: the form opens again on what the row says", async () => {
    const user = userEvent.setup();
    let state: RoomView["state"] = "voting";
    base({
      [`GET /rooms/${ROOM}`]: () => json({ ...room, state }),
      [`GET /rooms/${ROOM}/list`]: () => json(listOf([row("200", { note: "integrali" })])),
    });
    renderRoutes(routes, `/gruppi/${ROOM}/lista`);
    const more = await screen.findByRole("button", { name: "Modifica spaghetti" }, LAZY);
    await user.click(more);
    await user.type(screen.getByLabelText("Nota"), " grossi");
    await user.click(screen.getByRole("button", { name: "Annulla" }));
    await user.click(more);
    expect(screen.getByLabelText("Nota")).toHaveValue("integrali");
    state = "closed";
    // Nothing was being written: the reason does not say that something was lost.
    expect(await screen.findByText(/La stanza non è più aperta/, {}, { timeout: 10_000 })).not.toHaveTextContent(/non è stato salvato/);
  });
});
