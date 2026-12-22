import type { PantryDetail, PantryLot } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** The pantry as rows (docs/design.md, «La dispensa»): the order, one row open at a time, the undo. */

const PANTRY = "11111111-1111-4111-8111-111111111111";
const HOUSE = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-22T10:00:00.000Z";
const LAZY = { timeout: 8000 };

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = {
  principalId: "99999999-9999-4999-8999-999999999999",
  kind: "account",
  expiresAt: "2027-12-22T10:00:00.000Z",
  account: { provider: "pocketid", email: null },
  preferences: { locale: "it-IT", theme: "system", version: 0 },
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const lot = (n: number, name: string, over: Partial<PantryLot> = {}): PantryLot => ({
  id: id(n),
  ingredient: { id: id(500 + n), name },
  quantityState: "known",
  quantity: { value: "500", unit: "g" },
  storage: null,
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  expired: false,
  note: null,
  lastEvent: null,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const dated = (n: number, name: string, expiresOn: string, over: Partial<PantryLot> = {}) => lot(n, name, { expiresOn, expirySource: "user", expired: expiresOn < "2026-12-22", ...over });
const finishedNow = (l: PantryLot): PantryLot => ({
  ...l,
  quantityState: "absent",
  quantity: null,
  openedOn: null,
  expiresOn: null,
  expirySource: null,
  packageQuantity: null,
  version: l.version + 1,
  lastEvent: { type: "finished", at: NOW, byMe: true, by: null, reason: null, quantity: null },
});

const pantry = (lots: PantryLot[], over: Partial<PantryDetail> = {}): PantryDetail => ({
  id: PANTRY,
  name: "Dispensa di casa",
  owner: { kind: "house", houseId: HOUSE, houseName: "Casa Milano" },
  canDelete: true,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  lots,
  ...over,
});

function renderPantry(first: PantryDetail, handlers: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  let current = first;
  stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /ingredients/basics": () => json({ items: [{ id: id(900), name: "sale" }] }),
    [`GET /pantries/${PANTRY}`]: () => json(current),
    [`GET /pantries/${PANTRY}/outlook`]: () => json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] }),
    // «Finito» on any lot.
    [`POST /pantries/${PANTRY}/inventory-events`]: (init) => {
      const lotId = (JSON.parse(String(init?.body)) as { adjustments: Array<{ lotId: string }> }).adjustments[0]!.lotId;
      current = { ...current, version: current.version + 1, lots: current.lots.map((l) => (l.id === lotId ? finishedNow(l) : l)) };
      return json({ eventId: id(901), operationId: "x", replayed: false, pantry: current, notSubtracted: [] }, 201);
    },
    ...handlers,
  });
  const { client } = renderRoutes(routes, `/dispense/${PANTRY}`);
  return {
    now: () => current,
    set: (p: PantryDetail) => (current = p),
    poll: () => act(() => client.refetchQueries({ queryKey: ["pantries", PANTRY] })),
  };
}

const fix = (name: string) => screen.findByRole("button", { name: `Correggi ${name}` }, LAZY);
const rowTexts = (region: HTMLElement) => within(region).getAllByRole("listitem").map((li) => li.textContent);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  // «Domani» needs a clock; real timers still drive the page.
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("what the page says at a glance", { timeout: 20_000 }, () => {
  it("«Da usare presto» first, expired then soon, each with its date in words; then the rest", async () => {
    renderPantry(
      pantry([
        lot(1, "farina"),
        dated(2, "yogurt", "2026-12-23", { storage: "fridge" }),
        dated(3, "panna", "2026-12-21"),
        dated(4, "riso", "2027-06-01", { storage: "pantry" }),
        dated(5, "ricotta", "2026-12-10"),
        dated(6, "latte", "2026-12-22", { openedOn: "2026-12-20" }),
      ]),
    );
    const soon = await screen.findByRole("region", { name: "Da usare presto 4" }, LAZY);
    expect(rowTexts(soon)).toEqual([
      expect.stringMatching(/^Ricotta500.gScadeva il 10 dicFinito$/),
      expect.stringMatching(/^Panna500.gScadeva ieriFinito$/),
      expect.stringMatching(/^Latte500.gScade oggi.*aperto il 20 dicFinito$/),
      expect.stringMatching(/^Yogurt500.gScade domani.*FrigoFinito$/),
    ]);
    const rest = screen.getByRole("region", { name: "Tutto il resto 2" });
    expect(rowTexts(rest)).toEqual([expect.stringMatching(/^Farina500.gFinito$/), expect.stringMatching(/^Riso500.gDispensa.*scade il 1 giuFinito$/)]);
    expect(soon.compareDocumentPosition(rest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a quantity or a date nobody gave is said in words, never zero", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "sale", { quantityState: "present_unknown", quantity: null }), lot(2, "tonno", { quantityState: "check_expiry", quantity: null })]));
    const list = await screen.findByRole("region", { name: "In dispensa 2" }, LAZY);
    expect(rowTexts(list)).toEqual(["Salec'è, non so quantoFinito", "Tonnoda verificareFinito"]);
    expect(list).not.toHaveTextContent(/\b0\b/);
    await user.click(await fix("sale"));
    expect(screen.getByText("Non segnata: non sappiamo quando scade.")).toBeInTheDocument();
  });

  it("folds with nothing in them are not there; the staples say what they are for", async () => {
    renderPantry(pantry([lot(1, "farina")]));
    expect(await screen.findByText("Le basi", {}, LAZY)).toBeInTheDocument();
    expect(screen.getByText(/Quello che non deve mai mancare in Casa Milano/)).toBeInTheDocument();
    expect(screen.queryByText(/^(Finiti|Da ricomprare)/)).toBeNull();
    expect(screen.queryByRole("region", { name: /Da usare presto/ })).toBeNull();
  });

  it("an empty pantry starts from the basics, and they stay there after the first tap", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([]), {
      [`POST /pantries/${PANTRY}/lots`]: () => {
        page.set(pantry([lot(1, "sale", { ingredient: { id: id(900), name: "sale" }, quantityState: "present_unknown", quantity: null })]));
        return json(page.now(), 201);
      },
    });
    const basics = await screen.findByRole("region", { name: "Oppure tocca le basi che hai" }, LAZY);
    expect(basics.closest("details")).toBeNull();
    expect(screen.getByText("Qui è ancora vuoto")).toBeInTheDocument();
    await user.click(within(basics).getByRole("button", { name: "sale", pressed: false }));
    await screen.findByRole("region", { name: "In dispensa 1" });
    expect(within(screen.getByRole("region", { name: "Oppure tocca le basi che hai" })).getByRole("button", { name: "sale", pressed: true })).toHaveFocus();
  });

  it("how much, where and until when come only with a food; the barcode is one tap away", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "farina")]), { "GET /ingredients/suggest": () => json({ items: [{ id: id(700), name: "latte", dimension: "volume" }] }) });
    const form = await screen.findByRole("form", { name: "Aggiungi un ingrediente" }, LAZY);
    expect(within(form).queryByLabelText("Quantità")).toBeNull();
    expect(within(form).queryByRole("group", { name: /Dove lo tieni/ })).toBeNull();
    expect(within(form).getByRole("button", { name: "Aggiungi con il codice" })).toHaveAttribute("aria-expanded", "false");
    await user.type(within(form).getByRole("combobox"), "latte");
    await user.click(await screen.findByRole("option", { name: "latte" }));
    expect(within(form).getByLabelText("Quantità")).toBeInTheDocument();
    expect(within(form).getByRole("group", { name: /Dove lo tieni/ })).toBeInTheDocument();
  });
});

describe("one row at a time", { timeout: 20_000 }, () => {
  it("the pencil opens in place, closes the other, and Escape brings the focus back to it", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "farina"), lot(2, "riso")]));
    await user.click(await fix("farina"));
    expect(await fix("farina")).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById((await fix("farina")).getAttribute("aria-controls")!)!;
    expect(panel).toContainElement(document.activeElement as HTMLElement);

    await user.click(await fix("riso"));
    expect(screen.queryByRole("form", { name: "Correggi farina" })).toBeNull();
    expect(await fix("farina")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("form", { name: "Correggi riso" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "Correggi riso" })).toBeNull();
    await waitFor(async () => expect(await fix("riso")).toHaveFocus());
  });

  it("stays open where it is when a refresh would move the food to the other list", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([lot(1, "farina"), lot(2, "yogurt")]));
    await user.click(await fix("yogurt"));
    await user.clear(screen.getByLabelText("Quantità"));
    await user.type(screen.getByLabelText("Quantità"), "125");
    // Someone else in the house writes that it expires tomorrow.
    page.set(pantry([lot(1, "farina"), dated(2, "yogurt", "2026-12-23", { version: 2 })], { version: 2 }));
    await page.poll();
    await screen.findByText("Scade domani");
    expect(screen.getByLabelText("Quantità")).toHaveValue("125");
    // Closed, it goes where it belongs.
    await user.click(await fix("yogurt"));
    expect(within(screen.getByRole("region", { name: "Da usare presto 1" })).getByText("Yogurt")).toBeInTheDocument();
  });
});

describe("«Annulla» after «Finito»", { timeout: 20_000 }, () => {
  it("brings the food back exactly as it was, with no dialog, and the focus follows", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm");
    const latte = dated(2, "latte", "2026-12-23", { quantity: { value: "1", unit: "l" }, storage: "fridge", openedOn: "2026-12-20", packageQuantity: { value: "1", unit: "l" }, expirySource: "suggested", note: "bio", version: 4 });
    const sent: unknown[] = [];
    const page = renderPantry(pantry([lot(1, "farina"), latte]), {
      [`PATCH /pantries/${PANTRY}/lots/${latte.id}`]: (init) => {
        sent.push(JSON.parse(String(init?.body)));
        page.set({ ...page.now(), lots: page.now().lots.map((l) => (l.id === latte.id ? { ...latte, version: 6 } : l)) });
        return json(page.now());
      },
    });
    await user.click(await screen.findByRole("button", { name: "Finito: latte" }, LAZY));
    const undo = await screen.findByRole("button", { name: "Annulla «Finito»: latte" });
    await waitFor(() => expect(undo).toHaveFocus());
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    // It keeps its place, but it is finished: counted there, not here.
    expect(undo.closest("section")).toHaveAccessibleName("Da usare presto");
    expect(screen.getByText("Finiti 1")).toBeInTheDocument();

    await user.click(undo);
    await waitFor(() => expect(screen.getByRole("button", { name: "Finito: latte" })).toHaveFocus());
    expect(sent).toEqual([
      {
        expectedVersion: 5,
        quantityState: "known",
        quantity: { value: "1", unit: "l" },
        storage: "fridge",
        openedOn: "2026-12-20",
        expiresOn: "2026-12-23",
        expirySource: "suggested",
        packageQuantity: { value: "1", unit: "l" },
        note: "bio",
      },
    ]);
    expect(screen.queryByText("Finiti 1")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();
  });

  it("goes away when someone else changes the food, and at the next «Finito»", async () => {
    const user = userEvent.setup();
    const farina = lot(1, "farina");
    const page = renderPantry(pantry([farina, lot(2, "riso"), lot(3, "pasta")]));
    await user.click(await screen.findByRole("button", { name: "Finito: farina" }, LAZY));
    await screen.findByRole("button", { name: "Annulla «Finito»: farina" });
    await user.click(screen.getByRole("button", { name: "Finito: riso" }));
    await screen.findByRole("button", { name: "Annulla «Finito»: riso" });
    expect(screen.getAllByRole("button", { name: /^Annulla/ })).toHaveLength(1);

    // Brought back and thrown away by someone else: the old undo knows nothing of it.
    page.set({ ...page.now(), lots: page.now().lots.map((l) => (l.ingredient.name === "riso" ? { ...l, version: 4, lastEvent: { type: "discarded", at: NOW, byMe: false, by: { name: "Marco", inHouse: true }, reason: null, quantity: null } } : l)) });
    await page.poll();
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull());
    expect(screen.getByText("Finiti 2")).toBeInTheDocument();
    // Bought again: it's a row like the others.
    page.set({ ...page.now(), lots: page.now().lots.map((l) => (l.ingredient.name === "riso" ? { ...l, quantityState: "known", quantity: { value: "1", unit: "kg" }, version: 5 } : l)) });
    await page.poll();
    await screen.findByRole("button", { name: "Finito: riso" });
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();
  });

  it("refused by the server, it says so in the row", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "farina")]), { [`PATCH /pantries/${PANTRY}/lots/${id(1)}`]: () => apiError(500, "INTERNAL", "Qualcosa non va, riprova.") });
    await user.click(await screen.findByRole("button", { name: "Finito: farina" }, LAZY));
    await user.click(await screen.findByRole("button", { name: "Annulla «Finito»: farina" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Qualcosa non va, riprova.");
    expect(screen.getByRole("button", { name: "Annulla «Finito»: farina" })).toHaveFocus();
  });

  it("«Finiti» brings back a food finished before, with a number", async () => {
    const user = userEvent.setup();
    const riso = finishedNow(lot(2, "riso"));
    const page = renderPantry(pantry([lot(1, "farina"), riso]), {
      [`PATCH /pantries/${PANTRY}/lots/${riso.id}`]: () => {
        page.set(pantry([lot(1, "farina"), lot(2, "riso", { version: 3 })]));
        return json(page.now());
      },
    });
    await user.click(await screen.findByText("Finiti 1", {}, LAZY));
    await user.click(await fix("riso"));
    await user.type(screen.getByLabelText("Quantità"), "500");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.queryByText("Finiti 1")).toBeNull());
    const rest = screen.getByRole("region", { name: "In dispensa 2" });
    expect(within(rest).getByText("Riso: di nuovo in dispensa.")).toBeInTheDocument();
    await waitFor(() => expect(within(rest).getByRole("button", { name: "Correggi riso" })).toHaveFocus());
  });
});
