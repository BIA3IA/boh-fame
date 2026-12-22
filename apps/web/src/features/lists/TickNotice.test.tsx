import type { ShoppingItem } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** A tick that was not saved, said in the row it is about: the personal list and the room's (issue #130). */

const LIST = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-22T10:00:00.000Z";
const LATER = new Date(Date.now() + 86_400_000).toISOString();
const LAZY = { timeout: 8000 };
const idOf = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const room = {
  id: ROOM,
  name: "Cena di sabato",
  mode: "vote",
  state: "decided",
  version: 1,
  createdAt: NOW,
  expiresAt: LATER,
  maxMembers: 12,
  me: { memberId: ME, role: "member", displayName: "Bruno", constraints: { diet: null, excludedIngredientIds: [], allergens: [] }, useTaste: false, sharedItems: [] },
  members: [{ id: ME, displayName: "Bruno", role: "member", isMe: true, waiting: false, joinedAt: NOW }],
  settings: { people: 2, peopleFixed: false, maxTotalMinutes: null, salesContextId: null, storeName: null, budget: null, representedGuestConstraints: null },
  constraintsSummary: null,
  ingredientNames: {},
  sharedAvailability: [],
  sharedRecipes: [],
  inviteActive: true,
  round: null,
  notice: null,
  chosen: null,
  wheel: { picks: [], draws: [] },
  list: null,
};

const row = (n: number, name: string, over: Partial<ShoppingItem> = {}): ShoppingItem => ({
  id: idOf(n),
  origin: "manual",
  content: null,
  restock: null,
  name,
  quantityText: "200 g",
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

const PAGES = [
  { page: "personal list", path: `/liste/${LIST}`, api: `/shopping-lists/${LIST}`, items: `/shopping-lists/${LIST}/items`, inPantry: "è già in dispensa" },
  { page: "room list", path: `/gruppi/${ROOM}/lista`, api: `/rooms/${ROOM}/list`, items: `/rooms/${ROOM}/list/items`, inPantry: "è già a disposizione" },
];
type Page = (typeof PAGES)[number];
type Tick = { checked: boolean; expectedCheckVersion?: number; seen?: { quantityText: string | null } };

/** A list as the server keeps it: a tick on another amount is refused, a row that is gone is not found. */
function serve(page: Page, items: ShoppingItem[]) {
  const server = { items, covered: [] as string[], gone: false, sent: [] as Array<{ n: number; body: Tick }>, hold: null as Promise<unknown> | null, holdList: null as Promise<unknown> | null, refuse: null as (() => Response) | null };
  const personal = page === PAGES[0];
  const list = () => ({
    id: LIST,
    name: "Spesa",
    owner: personal ? { kind: "me" } : { kind: "room", roomId: ROOM },
    canDelete: personal,
    status: "active",
    recipeTitles: [],
    recipes: [],
    itemCount: server.items.length,
    checkedCount: 0,
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    selections: [],
    items: server.items,
    context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
    notice: null,
    coveredByPantry: server.covered,
    totals: { knownCents: null, undeterminedRows: server.items.length, complete: false },
  });
  const ticks = Object.fromEntries(
    items.map((first, n) => [
      `PUT ${page.items}/${first.id}/check`,
      async (init: RequestInit | undefined) => {
        const body = JSON.parse(String(init!.body)) as Tick;
        server.sent.push({ n, body });
        await server.hold;
        if (server.refuse) return server.refuse();
        const now = server.gone ? undefined : server.items.find((i) => i.id === first.id);
        if (!now) return apiError(404, "NOT_FOUND", "Non abbiamo trovato quello che cercavi, oppure non è tuo.");
        if (body.expectedCheckVersion !== undefined && body.expectedCheckVersion !== now.checkVersion) return apiError(409, "CHECK_CONFLICT");
        if (body.seen && body.seen.quantityText !== now.quantityText)
          return json(
            {
              error: {
                code: "VERSION_CONFLICT",
                message: "…",
                fieldErrors: {},
                retryable: false,
                requestId: "r",
                currentVersion: now.version,
                details: { now: { required: null, missing: null, hasUnknownPart: false, quantityText: now.quantityText } },
              },
            },
            409,
          );
        const next = { ...now, checked: body.checked, checkedAt: body.checked ? NOW : null, checkVersion: now.checkVersion + 1 };
        server.items = server.items.map((i) => (i.id === next.id ? next : i));
        return json(next);
      },
    ]),
  );
  stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json({ principalId: ME, kind: "account", expiresAt: LATER, account: { email: null }, preferences: {} }),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    [`GET /rooms/${ROOM}`]: () => (server.gone ? apiError(404, "NOT_FOUND") : json(room)),
    [`GET ${page.api}`]: async () => ((await server.holdList, server.gone) ? apiError(404, "NOT_FOUND", "Non abbiamo trovato quello che cercavi, oppure non è tuo.") : json(list())),
    ...ticks,
  });
  renderRoutes(routes, page.path);
  return server;
}

const box = (name: string) => screen.getByRole("checkbox", { name: new RegExp(`^${name}`) });
const rowOf = (name: string) => box(name).closest("li")!;
const plain = (el: HTMLElement) => el.textContent!.replaceAll("\u00a0", " ");
const amountTo = (quantityText: string) => (i: ShoppingItem) => ({ ...i, quantityText, version: 1 });
const network = (on: boolean) =>
  act(async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(on);
    window.dispatchEvent(new Event(on ? "online" : "offline"));
  });

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(PAGES)("a tick that was not saved: $page", { timeout: 20_000 }, (page) => {
  const three = () => [row(1, "farina"), row(2, "spaghetti"), row(3, "zucchero")];

  it("is said inside its row, once, and the row stays where it was", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.items = server.items.map((i) => (i.name === "spaghetti" ? amountTo("600 g")(i) : i));
    await user.click(box("Spaghetti"));
    const alert = await screen.findByRole("alert");
    expect(rowOf("Spaghetti")).toContainElement(alert);
    expect(plain(alert)).toContain("Era «200 g», adesso è «600 g»: spunta non salvata.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    // The row itself does not move: the notice comes after its checkbox, in the same item.
    expect(box("Spaghetti").compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByRole("checkbox").map((c) => c.closest("li")).indexOf(rowOf("Spaghetti"))).toBe(1);
    await waitFor(() => expect(box("Spaghetti")).not.toBeChecked());
  });

  it("two of them found when the network is back: one notice each, each with its buttons", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    await network(false);
    await user.click(box("Farina"));
    await user.click(box("Zucchero"));
    expect(server.sent).toEqual([]);
    server.items = server.items.map(amountTo("600 g"));
    await network(true);
    await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
    for (const name of ["Farina", "Zucchero"]) {
      expect(within(rowOf(name)).getByRole("alert")).toHaveTextContent(/spunta non salvata/);
      expect(within(rowOf(name)).getByRole("button", { name: /^Va bene/ })).toBeInTheDocument();
    }
    // One answered, the other still there.
    await waitFor(() => expect(within(rowOf("Farina")).getByText(/^600/)).toBeInTheDocument());
    await user.click(within(rowOf("Farina")).getByRole("button", { name: /^Spunta di nuovo/ }));
    await waitFor(() => expect(server.items.map((i) => i.checked)).toEqual([true, false, false]));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(within(rowOf("Zucchero")).getByRole("alert")).toBeInTheDocument();
  });

  it("the focus goes to the row's checkbox after either button", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.items = server.items.map(amountTo("600 g"));
    await user.click(box("Farina"));
    await user.click(await within(rowOf("Farina")).findByRole("button", { name: /^Va bene/ }));
    expect(box("Farina")).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();

    server.items = server.items.map(amountTo("900 g"));
    await user.click(box("Spaghetti"));
    await user.click(await within(rowOf("Spaghetti")).findByRole("button", { name: /^Spunta di nuovo/ }));
    expect(box("Spaghetti")).toHaveFocus();
    await waitFor(() => expect(server.items[1]!.checked).toBe(true));
    expect(box("Spaghetti")).toHaveFocus();
  });

  it("a row that is gone says so where it was, until dismissed; then the focus is on the next row", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.items = server.items.filter((i) => i.name !== "spaghetti");
    await user.click(box("Spaghetti"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("«Spaghetti» non è più nella lista.");
    expect(alert).not.toHaveTextContent(/già/);
    expect(screen.queryByRole("checkbox", { name: /^Spaghetti/ })).toBeNull();
    const li = alert.closest("li")!;
    expect(li.previousElementSibling).toBe(rowOf("Farina"));
    expect(li.nextElementSibling).toBe(rowOf("Zucchero"));
    // Not a row any more: it does not count.
    expect(screen.getByRole("heading", { level: 2, name: /^Dispensa/ })).toHaveTextContent("0/2");
    expect(screen.queryByText(/Non abbiamo trovato quello che cercavi/)).toBeNull();

    await user.click(within(li).getByRole("button", { name: /^Va bene/ }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(box("Zucchero")).toHaveFocus();
  });

  it("a row that is gone because it is already at home says that; the last of its section leaves the focus on the row before, not on the title above them all", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Zucchero/ }, LAZY);
    server.items = server.items.filter((i) => i.name !== "zucchero");
    server.covered = ["zucchero"];
    await user.click(box("Zucchero"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`«Zucchero» non è più nella lista: ${page.inPantry}.`);
    await user.click(within(alert).getByRole("button", { name: /^Va bene/ }));
    expect(box("Spaghetti")).toHaveFocus();
  });

  it("the only row of the list, gone: the notice stays, then the focus is on the page's title", async () => {
    const user = userEvent.setup();
    const server = serve(page, [row(1, "farina")]);
    await screen.findByRole("checkbox", { name: /^Farina/ }, LAZY);
    server.items = [];
    await user.click(box("Farina"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("«Farina» non è più nella lista.");
    await user.click(within(alert).getByRole("button", { name: /^Va bene/ }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("the whole list gone is not told as a row that is gone", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.gone = true;
    await user.click(box("Spaghetti"));
    if (page === PAGES[0]) expect(await screen.findByRole("heading", { level: 1, name: "Pagina non trovata" })).toBeInTheDocument();
    else expect(await screen.findByText("Non abbiamo trovato quello che cercavi, oppure non è tuo.")).toBeInTheDocument();
    expect(screen.queryByText(/non è più nella lista/)).toBeNull();
  });

  it("three quick taps on a stale row: the last wish goes at once, and what it finds is said", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.items = server.items.map(amountTo("600 g"));
    const first = deferred<void>();
    server.hold = first.promise;
    for (let i = 0; i < 3; i++) await user.click(box("Spaghetti"));
    expect(server.sent).toHaveLength(1);
    server.hold = null;
    await act(async () => first.resolve());
    // Well before the 5 s of the retry.
    await waitFor(() => expect(server.sent).toHaveLength(2), { timeout: 1500 });
    expect(within(rowOf("Spaghetti")).getByRole("alert")).toHaveTextContent(/spunta non salvata/);
    expect(server.items.every((i) => !i.checked)).toBe(true);
  });

  it("opening under the edge of the screen it is brought in view; next to a row off screen the page stays", async () => {
    const moved: Element[] = [];
    let top = 740;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 300, 60));
    Element.prototype.scrollIntoView = function () {
      moved.push(this);
    };
    try {
      const user = userEvent.setup();
      const server = serve(page, three());
      await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
      const spaghettiTo = (amount: string) => {
        server.items = server.items.map((i) => (i.name === "spaghetti" ? amountTo(amount)(i) : i));
      };
      spaghettiTo("600 g");
      const reading = deferred<void>();
      server.holdList = reading.promise;
      await user.click(box("Spaghetti"));
      const alert = await within(rowOf("Spaghetti")).findByRole("alert");
      expect(moved).toEqual([alert]);
      // And once more when the list was read again.
      await act(async () => reading.resolve());
      await waitFor(() => expect(moved).toEqual([alert, alert]));
      moved.length = 0;
      // The amount changes again: said there, the page stays.
      spaghettiTo("900 g");
      server.refuse = () => apiError(403, "FORBIDDEN", "Questa lista ora è chiusa.");
      await user.click(box("Zucchero"));
      await waitFor(() => expect(plain(alert)).toContain("adesso è «900 g»"));
      expect(moved).not.toContain(alert);
      moved.length = 0;
      top = window.innerHeight + 500;
      await user.click(box("Farina"));
      await within(rowOf("Farina")).findByRole("alert");
      expect(moved).toEqual([]);
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("a row that was alone in its section, gone: the focus goes to the nearest row left, not to the top of the page", async () => {
    const user = userEvent.setup();
    const server = serve(page, [row(1, "mele", { department: "ortofrutta" }), row(2, "farina"), row(3, "tovaglioli", { department: "altro" })]);
    await screen.findByRole("checkbox", { name: /^Farina/ }, LAZY);
    for (const [name, next] of [["Farina", "Tovaglioli"], ["Tovaglioli", "Mele"]] as const) {
      server.items = server.items.filter((i) => i.name !== name.toLowerCase());
      await user.click(box(name));
      await user.click(within(await screen.findByRole("alert")).getByRole("button", { name: /^Va bene/ }));
      expect(box(next)).toHaveFocus();
    }
  });

  it("refused for another reason: the server's words in the row, not at the top of the page", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.refuse = () => apiError(403, "FORBIDDEN", "Questa lista ora è chiusa.");
    await user.click(box("Spaghetti"));
    expect(await within(rowOf("Spaghetti")).findByRole("alert")).toHaveTextContent("Spunta non salvata. Questa lista ora è chiusa.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    server.refuse = null;
    await user.click(within(rowOf("Spaghetti")).getByRole("button", { name: /^Spunta di nuovo/ }));
    await waitFor(() => expect(server.items[1]!.checked).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the amount changes again while the notice is there: it says the one of the row", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.items = server.items.map(amountTo("600 g"));
    await user.click(box("Spaghetti"));
    const alert = await within(rowOf("Spaghetti")).findByRole("alert");
    server.items = server.items.map(amountTo("900 g"));
    // A tick on another row reads the list again.
    await user.click(box("Farina"));
    await waitFor(() => expect(plain(alert)).toContain("Era «200 g», adesso è «900 g»: spunta non salvata."));
    // Back to what it was: not the amount of the refusal.
    server.items = server.items.map(amountTo("200 g"));
    await user.click(box("Zucchero"));
    await waitFor(() => expect(plain(alert)).toContain("La quantità è cambiata: spunta non salvata."));
  });

  it("a row not found that is still there: said once, and later readings of the list do not say it again", async () => {
    const user = userEvent.setup();
    const server = serve(page, three());
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    server.refuse = () => apiError(404, "NOT_FOUND", "…");
    await user.click(box("Spaghetti"));
    const alert = await within(rowOf("Spaghetti")).findByRole("alert");
    expect(alert).toHaveTextContent("Non siamo riusciti a salvare la spunta: riprova.");
    const reading = deferred<void>();
    server.holdList = reading.promise;
    await user.click(box("Farina"));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    expect(within(rowOf("Spaghetti")).getByRole("alert")).toBe(alert);
    await act(async () => reading.resolve());
    await within(rowOf("Farina")).findByRole("alert");
    expect(within(rowOf("Spaghetti")).getByRole("alert")).toBe(alert);
  });
});

describe("personal list: ticks from the offline queue", { timeout: 20_000 }, () => {
  const page = PAGES[0]!;

  it("changed by somebody else meanwhile: said in the row, and the person's tick can go back", async () => {
    const user = userEvent.setup();
    const server = serve(page, [row(1, "farina"), row(2, "spaghetti")]);
    await screen.findByRole("checkbox", { name: /^Spaghetti/ }, LAZY);
    await network(false);
    await user.click(box("Spaghetti"));
    server.items = server.items.map((i) => (i.name === "spaghetti" ? { ...i, checkVersion: 2, checkedBy: { name: "Anna", inHouse: true } } : i));
    // Said once, when it is known who changed it: not first «altrove», then «Anna».
    const reading = deferred<void>();
    server.holdList = reading.promise;
    await network(true);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    await waitFor(() => expect(box("Spaghetti")).not.toBeChecked());
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => reading.resolve());
    const alert = await within(rowOf("Spaghetti")).findByRole("alert");
    await waitFor(() => expect(alert).toHaveTextContent("Mentre eri senza rete Anna ha tolto la spunta a «Spaghetti»: abbiamo tenuto la sua."));
    await user.click(within(alert).getByRole("button", { name: "Spunta di nuovo: spaghetti" }));
    expect(box("Spaghetti")).toHaveFocus();
    await waitFor(() => expect(server.items[1]!.checked).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("on a row already gone when the page was loaded again: said without a name nobody saw", async () => {
    window.sessionStorage.setItem(`bohfame.checks.${ME}.${LIST}`, JSON.stringify({ [idOf(9)]: { checked: true, base: 0, offline: true } }));
    serve(page, [row(1, "farina")]);
    expect(await screen.findByRole("alert", undefined, LAZY)).toHaveTextContent("Una riga che avevi cambiato non è più nella lista.");
    expect(box("Farina")).toBeInTheDocument();
  });
});

describe("a room that is closed", { timeout: 20_000 }, () => {
  it("does not take ticks: the boxes say so", async () => {
    room.state = "closed";
    try {
      const server = serve(PAGES[1]!, [row(1, "farina")]);
      const user = userEvent.setup();
      const farina = await screen.findByRole("checkbox", { name: /^Farina/ }, LAZY);
      expect(farina).toHaveAttribute("aria-disabled", "true");
      await user.click(farina);
      // The focus stays on it: a `disabled` box would drop it.
      expect(farina).toHaveFocus();
      expect(farina).not.toBeChecked();
      expect(server.sent).toEqual([]);
      expect(screen.getByText(/^La stanza è chiusa: la lista si può solo leggere/)).toBeInTheDocument();
      expect(screen.queryByText(/^Puoi spuntare/)).toBeNull();
    } finally {
      room.state = "decided";
    }
  });
});
