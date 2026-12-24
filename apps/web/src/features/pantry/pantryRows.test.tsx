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
  note: null, declaredAllergens: null, allergensAttribution: null,
  lastEvent: null,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const dated = (n: number, name: string, expiresOn: string, over: Partial<PantryLot> = {}) => lot(n, name, { expiresOn, expirySource: "user", expired: expiresOn < "2026-12-22", ...over });
/** As the server writes it: only the quantity goes, the dates and the place stay. */
const finishedNow = (l: PantryLot): PantryLot => ({
  ...l,
  quantityState: "absent",
  quantity: null,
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
    /** Someone else in the house writes on a food; seen at the next poll. */
    other: (name: string, over: Partial<PantryLot>) => {
      current = { ...current, version: current.version + 1, lots: current.lots.map((l) => (l.ingredient.name === name ? { ...l, version: l.version + 1, ...over } : l)) };
    },
    without: (name: string) => {
      current = { ...current, version: current.version + 1, lots: current.lots.filter((l) => l.ingredient.name !== name) };
    },
    leave: () => void client.refetchQueries({ queryKey: ["pantries", PANTRY], exact: true }),
    poll: () => act(() => client.refetchQueries({ queryKey: ["pantries", PANTRY] })),
  };
}

const fix = (name: string) => screen.findByRole("button", { name: `Correggi ${name}` }, LAZY);
const rowOf = (name: string) => screen.getByRole("button", { name: `Correggi ${name}` }).closest("li")!;
/** What the page says aloud without being asked. */
const spoken = () => document.querySelector<HTMLElement>("p.visually-hidden[role=status]")!;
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
  it("«Da usare presto» first, expired then soon, each with its date in words; then each place, and what has none", async () => {
    renderPantry(
      pantry([
        lot(1, "farina"),
        dated(2, "yogurt", "2026-12-23", { storage: "fridge" }),
        dated(3, "panna", "2026-12-21"),
        dated(4, "riso", "2027-06-01", { storage: "pantry" }),
        dated(5, "ricotta", "2026-12-10"),
        dated(6, "latte", "2026-12-22", { openedOn: "2026-12-20" }),
        lot(7, "piselli", { storage: "freezer" }),
        lot(8, "uova", { storage: "fridge" }),
      ]),
    );
    const soon = await screen.findByRole("region", { name: "Da usare presto 4" }, LAZY);
    expect(rowTexts(soon)).toEqual([
      expect.stringMatching(/^Ricotta500.gScadeva il 10 dicFinito$/),
      expect.stringMatching(/^Panna500.gScadeva ieriFinito$/),
      expect.stringMatching(/^Latte500.gScade oggi.*aperto il 20 dicFinito$/),
      expect.stringMatching(/^Yogurt500.gScade domani.*FrigoFinito$/),
    ]);
    // The place is the title of the list: its rows don't say it again.
    expect(rowTexts(screen.getByRole("region", { name: "Frigo 1" }))).toEqual([expect.stringMatching(/^Uova500.gFinito$/)]);
    expect(rowTexts(screen.getByRole("region", { name: "Dispensa 1" }))).toEqual([expect.stringMatching(/^Riso500.gscade il 1 giuFinito$/)]);
    expect(rowTexts(screen.getByRole("region", { name: "Senza un posto 1" }))).toEqual([expect.stringMatching(/^Farina500.gFinito$/)]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Da usare presto 4", "Frigo 1", "Freezer 1", "Dispensa 1", "Senza un posto 1"]);
  });

  it("nobody ever said where: no places, one list", async () => {
    renderPantry(pantry([lot(1, "farina"), dated(2, "yogurt", "2026-12-23")]));
    expect(await screen.findByRole("region", { name: "Tutto il resto 1" }, LAZY)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /Frigo|Freezer|Senza un posto/ })).toBeNull();
  });

  it("a quantity or a date nobody gave is said in words, never zero", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "sale", { quantityState: "present_unknown", quantity: null }), lot(2, "tonno", { quantityState: "check_expiry", quantity: null })]));
    const list = await screen.findByRole("region", { name: "In dispensa 2" }, LAZY);
    expect(rowTexts(list)).toEqual(["Salec'èFinito", "Tonnoda verificareFinito"]);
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
    expect(spoken()).toHaveTextContent("Finito: riso. Puoi annullare.");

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
    // Neither its row nor the page still offer what is no longer there.
    expect(screen.queryByText(/Puoi annullare/)).toBeNull();
    expect(rowOf("riso")).toHaveTextContent(/^Riso1.kg.*Finito$/);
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

describe("«Annulla» never undoes what someone else did", { timeout: 20_000 }, () => {
  const latte = dated(2, "latte", "2026-12-23", { quantity: { value: "1", unit: "l" }, version: 4 });

  it("«Finito» on a food changed meanwhile has no undo, and says where to correct it", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([latte, lot(1, "farina")]));
    await screen.findByRole("button", { name: "Finito: latte" }, LAZY);
    page.other("latte", { quantity: { value: "200", unit: "ml" } });
    await user.click(screen.getByRole("button", { name: "Finito: latte" }));
    const said = await screen.findByText(/^Finito: latte. Nel frattempo era cambiato qualcosa: se serve, lo correggi da «Finiti».$/, { selector: "li *" });
    expect(said.closest("section")).toHaveAccessibleName("Da usare presto");
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();
    expect(spoken()).not.toHaveTextContent("Puoi annullare");
    expect(screen.getByText("Finiti 1")).toBeInTheDocument();
    // No «Annulla» to go to, nor other foods in this list: its title.
    await waitFor(() => expect(within(said.closest("section")!).getByRole("heading")).toHaveFocus());
  });

  it("the same for a whole «Buttato», and for a food someone else had already finished", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([latte, lot(1, "farina")]), {
      [`POST /pantries/${PANTRY}/inventory-events`]: (init) => {
        const lotId = (JSON.parse(String(init?.body)) as { adjustments: Array<{ lotId: string }> }).adjustments[0]!.lotId;
        // Like the server: nothing to do on a food already finished.
        page.set({ ...page.now(), lots: page.now().lots.map((l) => (l.id === lotId && l.quantityState !== "absent" ? finishedNow(l) : l)) });
        return json({ eventId: id(901), operationId: "x", replayed: false, pantry: page.now(), notSubtracted: [] }, 201);
      },
    });
    await user.click(await fix("latte"));
    await user.click(screen.getByRole("button", { name: "Buttato" }));
    page.other("latte", { note: "di Marco" });
    await user.click(screen.getByRole("button", { name: "Butta via" }));
    await screen.findByText(/^Buttato: latte. Nel frattempo era cambiato qualcosa/, { selector: "li *" });
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();

    page.set({ ...page.now(), lots: page.now().lots.map((l) => (l.ingredient.name === "farina" ? { ...finishedNow(l), lastEvent: { type: "finished", at: NOW, byMe: false, by: { name: "Marco", inHouse: true }, reason: null, quantity: null } } : l)) });
    await user.click(screen.getByRole("button", { name: "Finito: farina" }));
    await screen.findByText(/^Finito: farina. Nel frattempo era cambiato qualcosa/, { selector: "li *" });
    expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull();
  });
});

describe("what goes wrong is said, and the focus never falls", { timeout: 20_000 }, () => {
  it("«Finito» on a food someone took away: the error stays in its place, the focus goes to the next", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([lot(1, "farina"), lot(2, "riso"), lot(3, "pasta")]), {
      [`POST /pantries/${PANTRY}/inventory-events`]: () => apiError(404, "NOT_FOUND", "Non trovato."),
    });
    await screen.findByRole("button", { name: "Finito: riso" }, LAZY);
    page.without("riso");
    await user.click(screen.getByRole("button", { name: "Finito: riso" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Finito: riso" })).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent(/^Non abbiamo segnato finito riso\./);
    const list = screen.getByRole("region", { name: "In dispensa 2" });
    expect(rowTexts(list)).toEqual([expect.stringMatching(/^Farina/), expect.stringMatching(/^Non abbiamo segnato finito riso\./), expect.stringMatching(/^Pasta/)]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi pasta" })).toHaveFocus());
    // The next thing you do takes it away.
    await user.click(screen.getByRole("button", { name: "Finito: pasta" }));
    await waitFor(() => expect(screen.getAllByText(/^Non abbiamo segnato finito pasta/).length).toBeGreaterThan(0));
    expect(screen.queryByText(/finito riso/)).toBeNull();
  });

  it("the last food taken away: the error is there, the focus is on the title", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([dated(1, "latte", "2026-12-23")]), {
      [`POST /pantries/${PANTRY}/inventory-events`]: () => apiError(404, "NOT_FOUND", "Non trovato."),
    });
    await screen.findByRole("button", { name: "Finito: latte" }, LAZY);
    page.without("latte");
    await user.click(screen.getByRole("button", { name: "Finito: latte" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Finito: latte" })).toBeNull());
    const soon = screen.getByRole("region", { name: "Da usare presto" });
    expect(rowTexts(soon)).toEqual([expect.stringMatching(/^Non abbiamo segnato finito latte\./)]);
    await waitFor(() => expect(within(soon).getByRole("heading")).toHaveFocus());
  });

  it.each([
    [409, "VERSION_CONFLICT", /^Farina: non abbiamo annullato, nel frattempo qualcun altro ha cambiato qualcosa/],
    [404, "NOT_FOUND", /^Farina: non abbiamo annullato, qualcun altro l'ha tolto dalla dispensa/],
  ])("«Annulla» refused with %i: said where the food was, and no more «Puoi annullare»", async (status, code, text) => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([lot(1, "farina"), lot(2, "riso")]), { [`PATCH /pantries/${PANTRY}/lots/${id(1)}`]: () => apiError(status, code, "No.") });
    await user.click(await screen.findByRole("button", { name: "Finito: farina" }, LAZY));
    const undo = await screen.findByRole("button", { name: "Annulla «Finito»: farina" });
    if (status === 404) page.without("farina");
    else page.other("farina", { note: "di Marco" });
    await user.click(undo);
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Annulla/ })).toBeNull());
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(rowTexts(screen.getByRole("region", { name: "In dispensa 1" }))).toEqual([expect.stringMatching(text), expect.stringMatching(/^Riso/)]);
    expect(spoken()).toBeEmptyDOMElement();
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi riso" })).toHaveFocus());
  });

  it("a poll takes «Annulla» away while it has the focus: said, and the focus moves on", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([lot(1, "farina"), lot(2, "riso")]));
    await user.click(await screen.findByRole("button", { name: "Finito: farina" }, LAZY));
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla «Finito»: farina" })).toHaveFocus());
    // Bought again by someone else: its own row takes the focus.
    page.other("farina", { quantityState: "known", quantity: { value: "1", unit: "kg" } });
    await page.poll();
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi farina" })).toHaveFocus());
    expect(spoken()).toHaveTextContent("Farina: qualcosa è cambiato, non si può più annullare.");
    expect(rowOf("farina")).not.toHaveTextContent("annullare");

    await user.click(screen.getByRole("button", { name: "Finito: riso" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Annulla «Finito»: riso" })).toHaveFocus());
    page.without("riso");
    await page.poll();
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi farina" })).toHaveFocus());
  });

  it("a poll takes away the food you had open: said in its place, and the focus moves on", async () => {
    const user = userEvent.setup();
    const page = renderPantry(pantry([lot(1, "farina"), lot(2, "riso")]));
    await user.click(await fix("farina"));
    page.without("farina");
    await page.poll();
    expect(await screen.findByRole("alert")).toHaveTextContent("Farina: non c'è più, qualcun altro l'ha tolto dalla dispensa.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Correggi riso" })).toHaveFocus());
  });

  it("a poll that left before «Finito» does not bring the food back", async () => {
    const user = userEvent.setup();
    let release: (() => void) | null = null;
    const first = pantry([lot(1, "farina"), lot(2, "riso")]);
    let slow = false;
    const page = renderPantry(first, {
      [`GET /pantries/${PANTRY}`]: () => (slow ? new Promise<Response>((done) => (release = () => done(json(first)))) : json(first)) as Response,
    });
    await screen.findByRole("button", { name: "Finito: farina" }, LAZY);
    slow = true;
    // As the timer does it, with nobody waiting for the answer.
    page.leave();
    await waitFor(() => expect(release).not.toBeNull());
    await user.click(screen.getByRole("button", { name: "Finito: farina" }));
    await screen.findByRole("button", { name: "Annulla «Finito»: farina" });
    await act(async () => {
      release!();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByRole("button", { name: "Annulla «Finito»: farina" })).toBeInTheDocument();
  });
});

describe("what you typed is not lost", { timeout: 20_000 }, () => {
  const amount = () => screen.getByLabelText("Quantità");
  const type = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.clear(amount());
    await user.type(amount(), text);
  };

  it("opening another row keeps the draft of the first, until «Annulla»", async () => {
    const user = userEvent.setup();
    renderPantry(pantry([lot(1, "farina"), lot(2, "riso")]));
    await user.click(await fix("farina"));
    await type(user, "123");
    await user.click(await fix("riso"));
    expect(amount()).toHaveValue("500");
    expect(rowOf("farina")).toHaveTextContent("modifica da salvare");
    await type(user, "77");
    await user.click(await fix("farina"));
    expect(amount()).toHaveValue("123");
    expect(rowOf("farina")).not.toHaveTextContent("modifica da salvare");
    await user.click(await fix("riso"));
    expect(amount()).toHaveValue("77");

    await user.click(within(screen.getByRole("form", { name: "Correggi riso" })).getByRole("button", { name: "Annulla" }));
    expect(rowOf("riso")).not.toHaveTextContent("modifica da salvare");
    await user.click(await fix("riso"));
    expect(amount()).toHaveValue("500");

    // Closed on another choice, it opens again there.
    await user.click(screen.getByRole("button", { name: "Buttato" }));
    await user.click(screen.getByRole("radio", { name: "Una parte" }));
    await user.type(screen.getByLabelText("Quanto ne hai buttato"), "40");
    await user.keyboard("{Escape}");
    await user.click(await fix("riso"));
    expect(screen.getByLabelText("Quanto ne hai buttato")).toHaveValue("40");
  });

  it("the other choices of the same row keep it too, and saving clears it", async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    const page = renderPantry(pantry([lot(1, "farina")]), {
      [`PATCH /pantries/${PANTRY}/lots/${id(1)}`]: (init) => {
        sent.push(JSON.parse(String(init?.body)));
        page.other("farina", { quantity: { value: "250", unit: "g" } });
        return json(page.now());
      },
    });
    await user.click(await fix("farina"));
    await type(user, "250");
    await user.click(screen.getByRole("button", { name: "Buttato" }));
    await user.click(screen.getByRole("radio", { name: "Una parte" }));
    await user.type(screen.getByLabelText("Quanto ne hai buttato"), "40");
    await user.click(screen.getByRole("button", { name: "Correggi" }));
    expect(amount()).toHaveValue("250");
    await user.click(screen.getByRole("button", { name: "Buttato" }));
    expect(screen.getByLabelText("Quanto ne hai buttato")).toHaveValue("40");
    await user.click(screen.getByRole("button", { name: "Correggi" }));
    await user.click(screen.getByRole("button", { name: "Salva" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Correggi farina" })).toBeNull());
    expect(sent).toEqual([expect.objectContaining({ expectedVersion: 1, quantity: { value: "250", unit: "g" } })]);
    expect(rowOf("farina")).not.toHaveTextContent("modifica da salvare");
    await user.click(await fix("farina"));
    await user.click(screen.getByRole("button", { name: "Buttato" }));
    expect(screen.queryByLabelText("Quanto ne hai buttato")).toBeNull();
  });
});

it("two rows of the same food: the buttons say which one is which", { timeout: 20_000 }, async () => {
  const latte = { id: id(700), name: "latte" };
  renderPantry(pantry([dated(1, "latte", "2026-12-23", { ingredient: latte }), lot(2, "latte", { ingredient: latte, quantity: { value: "200", unit: "ml" }, storage: "fridge" }), lot(3, "riso")]));
  const [first, second] = await screen.findAllByRole("button", { name: "Finito: latte" }, LAZY);
  expect(first).toHaveAccessibleDescription(/500.g.*Scade domani/);
  expect(second).toHaveAccessibleDescription(/200.ml.*Frigo/);
  expect(screen.getAllByRole("button", { name: "Correggi latte" })[1]).toHaveAccessibleDescription(/200.ml.*Frigo/);
  expect(screen.getByRole("button", { name: "Finito: riso" })).not.toHaveAccessibleDescription();
});

it("«Le basi» stay when what to buy again does not load, with a way to try again", { timeout: 20_000 }, async () => {
  const user = userEvent.setup();
  let down = true;
  renderPantry(pantry([lot(1, "farina")]), {
    [`GET /pantries/${PANTRY}/outlook`]: () => (down ? apiError(500, "INTERNAL", "Qualcosa non va.") : json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] })),
  });
  await user.click(await screen.findByText("Le basi", {}, LAZY));
  const retry = await screen.findByRole("button", { name: "Riprova" }, LAZY);
  expect(screen.getByRole("button", { name: "sale", pressed: false })).toBeInTheDocument();
  down = false;
  await user.click(retry);
  expect(await screen.findByRole("form", { name: "Aggiungi una cosa da tenere sempre" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Riprova" })).toBeNull();
  expect(document.activeElement).toHaveTextContent("Le basi");
  expect(document.activeElement?.tagName).toBe("SUMMARY");
});

it("less was there than what you threw away: said aloud as it is written", { timeout: 20_000 }, async () => {
  const user = userEvent.setup();
  const page = renderPantry(pantry([lot(1, "farina")]), {
    [`POST /pantries/${PANTRY}/inventory-events`]: () => {
      page.set({ ...page.now(), lots: page.now().lots.map(finishedNow) });
      return json({ eventId: id(901), operationId: "x", replayed: false, pantry: page.now(), notSubtracted: [{ ingredientId: id(501), quantity: { value: "100", unit: "g" } }] }, 201);
    },
  });
  await user.click(await fix("farina"));
  await user.click(screen.getByRole("button", { name: "Buttato" }));
  await user.click(screen.getByRole("button", { name: "Butta via" }));
  await screen.findByRole("button", { name: "Annulla «Buttato»: farina" });
  expect(spoken()).toHaveTextContent("Buttato: farina. Ce n'era meno di così: ora è finito. Puoi annullare.");
});
