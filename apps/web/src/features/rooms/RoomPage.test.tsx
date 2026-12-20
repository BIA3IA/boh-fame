import type { RoomView, RoundCandidate } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi, type Handler } from "../../test-utils.tsx";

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
