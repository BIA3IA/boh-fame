import type { ListPurchasesResult, PantryOutlook, PantryStaple, RestockItem, ProposedItem, ShoppingItem, ShoppingList } from "@boh/contracts";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, json, renderRoutes, stubApi } from "../../test-utils.tsx";

/** «Aggiungi gli acquisti alla dispensa» on the list page (docs/algoritmi/frigo.md §4.1). */

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LIST = id(1);
const PANTRY = id(2);
const OTHER_PANTRY = id(3);
const NOW = "2026-12-20T10:00:00.000Z";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = { principalId: id(99), kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} };

const content = (name: string, over: Partial<ProposedItem> = {}): ProposedItem => ({
  key: name,
  requirementIds: [name],
  ingredientId: id(200 + name.length),
  name,
  department: "dispensa",
  required: { value: "300", unit: "g" },
  missing: { value: "300", unit: "g" },
  hasUnknownPart: false,
  product: null,
  uncertainty: null,
  recipes: [],
  ...over,
});

const row = (n: number, name: string, over: Partial<ShoppingItem> = {}): ShoppingItem => ({
  id: id(100 + n),
  origin: "recipe",
  content: content(name),
  restock: null,
  name,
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

const SPAGHETTI = row(1, "spaghetti", {
  checked: true,
  content: content("spaghetti", {
    product: {
      productId: id(50),
      name: "Spaghetti n.5",
      brand: null,
      packageLabel: "500 g",
      packages: 1,
      purchased: { value: "500", unit: "g" },
      leftover: { value: "200", unit: "g" },
      costCents: 89,
      estimatedCostCents: 89,
      observedAt: NOW,
      sourceType: "manual",
      fresh: true,
    },
  }),
});
const PECORINO = row(2, "pecorino", { checked: true, content: content("pecorino", { missing: null }) });
const UOVA = row(3, "uova");
const SALE = row(4, "sale", { checked: true, addedToPantry: { at: NOW, by: null } });
const TOVAGLIOLI = row(5, "tovaglioli", { origin: "manual", content: null, checked: true });

const list = (items: ShoppingItem[]): ShoppingList => ({
  id: LIST,
  name: "Spesa di sabato",
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: items.length,
  checkedCount: items.filter((i) => i.checked).length,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [],
  items,
  context: { salesContextId: null, storeName: null, pantryId: OTHER_PANTRY, pantryName: "Cantina", quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  notice: null,
  coveredByPantry: [],
  totals: { knownCents: null, undeterminedRows: 0, complete: true },
});

const pantries = {
  items: [
    { id: PANTRY, name: "Casa", owner: { kind: "me" }, canDelete: true, version: 0, createdAt: NOW, updatedAt: NOW },
    { id: OTHER_PANTRY, name: "Cantina", owner: { kind: "me" }, canDelete: true, version: 0, createdAt: NOW, updatedAt: NOW },
  ],
};

function setup(items: ShoppingItem[], post: (body: Record<string, unknown>) => Response, outlook: Partial<PantryOutlook> = {}) {
  const sent: Array<Record<string, unknown>> = [];
  stubApi({
    "GET /meta": () => json(meta),
    "GET /me": () => json(me),
    "GET /pantries": () => json(pantries),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    // Only the pantry of the list has staples.
    [`GET /pantries/${PANTRY}/outlook`]: () => json({ pantryId: PANTRY, staples: [], restock: [], expiring: [] }),
    [`GET /pantries/${OTHER_PANTRY}/outlook`]: () => json({ pantryId: OTHER_PANTRY, staples: [], restock: [], expiring: [], ...outlook }),
    [`GET /shopping-lists/${LIST}`]: () => json(list(items)),
    [`POST /shopping-lists/${LIST}/purchases`]: (init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push(body);
      return post(body);
    },
  });
  renderRoutes(routes, `/liste/${LIST}`);
  return sent;
}

// The page is a chunk of its own: on a busy machine loading it the first time takes longer than the
// first test waits for the button. Loaded here, that time is nobody's.
beforeAll(async () => {
  await import("./ListDetailPage.tsx");
}, 60_000);
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

const staple = (r: ShoppingItem): PantryStaple => ({ ingredient: { id: r.content!.ingredientId!, name: r.name, dimension: "mass" }, threshold: null, recorded: null, version: 0, updatedAt: NOW });
const finished = (r: ShoppingItem): RestockItem => ({ ingredient: { id: r.content!.ingredientId!, name: r.name }, reason: "finished", recorded: null, threshold: null, suggested: null, lastEvent: null, inList: null });

describe("«Aggiungi gli acquisti alla dispensa»", { timeout: 20_000 }, () => {
  it("«Prima ne avevi?» only for a staple the pantry does not know as finished; «Non so» sends nothing", async () => {
    const user = userEvent.setup();
    const items = [SPAGHETTI, PECORINO, { ...UOVA, checked: true }];
    const sent = setup(items, (body) => json({ eventId: id(900), operationId: String(body.operationId), replayed: false, pantryId: OTHER_PANTRY, added: items.map((i) => i.id), alreadyAdded: [], list: list(items) } satisfies ListPurchasesResult, 201), {
      staples: [staple(SPAGHETTI), staple(PECORINO)],
      restock: [finished(PECORINO)],
    });
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });

    // One question: spaghetti. Pecorino is already marked finished, eggs are not a staple.
    const before = await within(panel).findByRole("radiogroup", { name: "Prima ne avevi?" });
    expect(within(before).getByRole("radio", { name: "Non so" })).toBeChecked();
    await user.click(within(before).getByRole("radio", { name: "Finito" }));
    await user.click(within(before).getByRole("radio", { name: "Non so" }));
    await user.click(within(before).getByRole("radio", { name: "Ancora un po'" }));
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 3 acquisti" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const lines = sent[0]!.lines as Array<Record<string, unknown>>;
    expect(lines.map((l) => l.before)).toEqual(["some", undefined, undefined]);
    expect("before" in lines[1]!).toBe(false);
  });

  it("another pantry, where it is not a staple: no question, and an answer given before is not sent", async () => {
    const user = userEvent.setup();
    const sent = setup([SPAGHETTI], (body) => json({ eventId: id(900), operationId: String(body.operationId), replayed: false, pantryId: PANTRY, added: [SPAGHETTI.id], alreadyAdded: [], list: list([SPAGHETTI]) } satisfies ListPurchasesResult, 201), { staples: [staple(SPAGHETTI)] });
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });
    await user.click(await within(panel).findByRole("radio", { name: "Finito" }));
    await user.click(within(panel).getByRole("button", { name: /In quale dispensa/ }));
    await user.click(await screen.findByRole("option", { name: "Casa" }));
    await vi.waitFor(() => expect(within(panel).queryByRole("radiogroup", { name: "Prima ne avevi?" })).toBeNull());
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 1 acquisto" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect("before" in (sent[0]!.lines as object[])[0]!).toBe(false);
  });

  it("proposes the ticked rows with the whole packages; empty stays «non so quanto»; one press, the rows say «in dispensa»", async () => {
    const user = userEvent.setup();
    const sent = setup([SPAGHETTI, PECORINO, UOVA, SALE, TOVAGLIOLI], (body) => {
      const after = list([
        { ...SPAGHETTI, addedToPantry: { at: NOW, by: null } },
        { ...PECORINO, addedToPantry: { at: NOW, by: null } },
        UOVA,
        SALE,
        TOVAGLIOLI,
      ]);
      const out: ListPurchasesResult = { eventId: id(900), operationId: String(body.operationId), replayed: false, pantryId: OTHER_PANTRY, added: [SPAGHETTI.id, PECORINO.id], alreadyAdded: [], list: after };
      return json(out, 201);
    });
    const open = await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 });
    await user.click(open);
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });

    // The list's pantry is proposed; the ticked ingredient rows are chosen, the others not.
    expect(within(panel).getByRole("button", { name: /In quale dispensa/ })).toHaveTextContent("Cantina");
    const spaghetti = within(panel).getByRole("checkbox", { name: /Spaghetti/ });
    expect(spaghetti).toBeChecked();
    expect(within(panel).getByText("1 × 500 g · ne servivano 300 g")).toBeInTheDocument();
    expect(within(panel).getByRole("checkbox", { name: /Pecorino/ })).toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: /Uova/ })).not.toBeChecked();
    // A manual row is a note, not an ingredient; a row already in is only named.
    expect(within(panel).queryByRole("checkbox", { name: /Tovaglioli/ })).toBeNull();
    expect(within(panel).getByText(/Già in dispensa:/).parentElement).toHaveTextContent("Sale");

    const amounts = within(panel).getAllByLabelText("Quanto ne hai preso");
    expect(amounts.map((a) => (a as HTMLInputElement).value)).toEqual(["500", ""]);
    // Not a number: said under the field, and nothing is sent.
    await user.clear(amounts[0]!);
    await user.type(amounts[0]!, "tanti");
    expect(within(panel).getByText("Scrivi un numero, ad esempio 500, o lascia vuoto.")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Aggiungi 2 acquisti" })).toBeDisabled();
    await user.clear(amounts[0]!);
    await user.type(amounts[0]!, "1000");
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 2 acquisti" }));

    expect(await screen.findByRole("status", {}, { timeout: 4000 })).toHaveTextContent("2 acquisti sono nella dispensa «Cantina»: Spaghetti, Pecorino.");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      pantryId: OTHER_PANTRY,
      lines: [
        { itemId: SPAGHETTI.id, quantity: { value: "1000", unit: "g" }, expiresOn: null },
        { itemId: PECORINO.id, quantity: null, expiresOn: null },
      ],
    });
    expect(String(sent[0]!.operationId)).not.toContain(":");
    expect(screen.queryByRole("region", { name: "Cosa hai comprato" })).toBeNull();
    expect(screen.getByRole("link", { name: "Apri la dispensa" })).toHaveAttribute("href", `/dispense/${OTHER_PANTRY}`);
    const spRow = screen.getByText("Spaghetti", { selector: "span" }).closest("li")!;
    expect(within(spRow).getByText("in dispensa")).toBeInTheDocument();
  });

  it("nothing ticked: every row is there to choose, none chosen; an error keeps the panel and says why", async () => {
    const user = userEvent.setup();
    const sent = setup([{ ...SPAGHETTI, checked: false }, UOVA], () => apiError(404, "NOT_FOUND", "Non trovato."));
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });
    expect(within(panel).getByText("Non hai spuntato niente: scegli tu cosa hai preso.")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Aggiungi 0 acquisti" })).toBeDisabled();
    await user.click(within(panel).getByRole("checkbox", { name: /Uova/ }));
    // Uova had no product: what was missing is proposed.
    expect((within(panel).getByLabelText("Quanto ne hai preso") as HTMLInputElement).value).toBe("300");
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 1 acquisto" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("La lista o la dispensa sono cambiate");
    expect(sent[0]).toMatchObject({ lines: [{ itemId: UOVA.id, quantity: { value: "300", unit: "g" } }] });
  });

  it("a row to top up proposes only the top-up; zero is not a quantity; an empty row keeps its own unit", async () => {
    const user = userEvent.setup();
    setup([{ ...SPAGHETTI, topUp: { value: "200", unit: "g" } }, { ...UOVA, checked: true, content: content("uova", { missing: null, required: { value: "4", unit: "piece" } }) }], () => json({}, 500));
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });
    expect(within(panel).getByText("da integrare: 200 g")).toBeInTheDocument();
    const [spaghetti, uova] = within(panel).getAllByLabelText("Quanto ne hai preso") as HTMLInputElement[];
    expect(spaghetti!.value).toBe("200");
    expect(uova!.value).toBe("");
    expect(within(panel).getAllByRole("button", { name: /Unità/ })[1]).toHaveTextContent("pezzi");
    await user.clear(spaghetti!);
    await user.type(spaghetti!, "0");
    expect(within(panel).getByText("Zero no: se non sai quanto, lascia vuoto.")).toBeInTheDocument();
  });

  it("a row to top up whose first purchase never went in proposes both", async () => {
    const user = userEvent.setup();
    setup([{ ...SPAGHETTI, topUp: { value: "200", unit: "g" }, boughtInPantry: false }], () => json({}, 500));
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    const panel = screen.getByRole("region", { name: "Cosa hai comprato" });
    const bought = Number(SPAGHETTI.content!.product!.purchased.value) + 200;
    expect((within(panel).getByLabelText("Quanto ne hai preso") as HTMLInputElement).value).toBe(String(bought));
    expect(within(panel).getByText(/· da integrare: 200 g$/)).toBeInTheDocument();
  });

  /** One box of eggs for the yolks and the eggs: the row says no ingredient of its own. */
  const EGGS = [
    { ingredientId: id(301), name: "uovo" },
    { ingredientId: id(302), name: "tuorlo" },
  ];
  const several = (over: Partial<ShoppingItem> = {}) =>
    row(6, "tuorlo, uovo", {
      checked: true,
      content: content("tuorlo, uovo", { ingredientId: null, requirementIds: [`ing:${id(301)}:count`, `ing:${id(302)}:count`], missing: { value: "6", unit: "piece" }, required: { value: "6", unit: "piece" } }),
      pantryFoods: EGGS,
      ...over,
    });
  const answer = (item: ShoppingItem) => (body: Record<string, unknown>) =>
    json({ eventId: id(900), operationId: String(body.operationId), replayed: false, pantryId: OTHER_PANTRY, added: [item.id], alreadyAdded: [], list: list([{ ...item, addedToPantry: { at: NOW, by: null } }]) } satisfies ListPurchasesResult, 201);
  const openPanel = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }, { timeout: 8000 }));
    return screen.getByRole("region", { name: "Cosa hai comprato" });
  };

  it("a row bought for several ingredients asks which one goes in, with the list's proposal chosen", async () => {
    const user = userEvent.setup();
    const sent = setup([several()], answer(several()));
    const panel = await openPanel(user);
    expect(within(panel).getByRole("checkbox", { name: /Tuorlo, uovo/ })).toBeChecked();
    const choice = within(panel).getByRole("radiogroup", { name: "In dispensa va come" });
    expect(within(choice).getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual(["Uovo", "Tuorlo"]);
    expect(within(choice).getByRole("radio", { name: "Uovo" })).toBeChecked();
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 1 acquisto" }));
    // The answer names what went in, not the whole row.
    expect(await screen.findByRole("status", {}, { timeout: 4000 })).toHaveTextContent("Uovo è nella dispensa «Cantina».");
    expect(sent[0]!.lines).toEqual([{ itemId: several().id, quantity: { value: "6", unit: "piece" }, expiresOn: null, ingredientId: id(301) }]);
  });

  it("the other ingredient can be chosen; a row of one ingredient sends none and asks nothing", async () => {
    const user = userEvent.setup();
    const sent = setup([several(), SPAGHETTI], answer(several()));
    const panel = await openPanel(user);
    expect(within(panel).getAllByRole("radiogroup", { name: "In dispensa va come" })).toHaveLength(1);
    await user.click(within(panel).getByRole("radio", { name: "Tuorlo" }));
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 2 acquisti" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const lines = sent[0]!.lines as Array<Record<string, unknown>>;
    expect(lines.find((x) => x.itemId === several().id)).toMatchObject({ ingredientId: id(302) });
    expect(lines.find((x) => x.itemId === SPAGHETTI.id)).not.toHaveProperty("ingredientId");
  });

  it("names too long for the segments are a menu; one ingredient left is said, not asked", async () => {
    const user = userEvent.setup();
    const long = several({ pantryFoods: [{ ingredientId: id(301), name: "formaggio spalmabile fresco" }, { ingredientId: id(302), name: "robiola" }] });
    const one = { ...several({ pantryFoods: [EGGS[1]!] }), id: id(107) };
    setup([long, one], () => json({}, 500));
    const panel = await openPanel(user);
    expect(within(panel).queryByRole("radiogroup")).toBeNull();
    expect(within(panel).getByRole("button", { name: /In dispensa va come/ })).toHaveTextContent("Formaggio spalmabile fresco");
    expect(within(panel).getByText("In dispensa va come «Tuorlo».")).toBeInTheDocument();
  });

  it("a row that no longer says its ingredients stays in sight, with the reason", async () => {
    const user = userEvent.setup();
    setup([several({ pantryFoods: [] })], () => json({}, 500));
    const panel = await openPanel(user);
    expect(within(panel).getByText("Tuorlo, uovo").closest("li")).toHaveTextContent("Vale per più ingredienti, ma non riusciamo a dire quali");
    expect(within(panel).queryByRole("checkbox")).toBeNull();
    expect(within(panel).queryByText(/Non c'è niente da aggiungere/)).toBeNull();
  });

  it("a row that comes while the panel is open is proposed like the others, not chosen; ticking it works", async () => {
    const user = userEvent.setup();
    const late = row(8, "farina", { checked: true, content: content("farina", { required: { value: "250", unit: "g" }, missing: { value: "250", unit: "g" } }) });
    const items = [SPAGHETTI];
    const sent = setup(items, answer(late));
    const panel = await openPanel(user);
    expect(within(panel).queryByRole("checkbox", { name: /Farina/ })).toBeNull();
    // Another phone added it: the list is read again.
    items.push(late);
    window.dispatchEvent(new Event("visibilitychange"));
    const box = await within(panel).findByRole("checkbox", { name: /Farina/ }, { timeout: 4000 });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(box).toBeChecked();
    expect(within(panel).getAllByLabelText("Quanto ne hai preso").map((x) => (x as HTMLInputElement).value)).toEqual(["500", "250"]);
    await user.click(within(panel).getByRole("button", { name: "Aggiungi 2 acquisti" }));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.lines).toMatchObject([{ itemId: SPAGHETTI.id }, { itemId: late.id, quantity: { value: "250", unit: "g" }, expiresOn: null }]);
  });

  it("no button when every ingredient row is already in a pantry; who did it is shown in a house list", async () => {
    setup([{ ...SALE, addedToPantry: { at: NOW, by: { name: "Giulia", inHouse: true } } }, TOVAGLIOLI], () => json({}, 500));
    expect(await screen.findByText("messa in dispensa da Giulia", {}, { timeout: 8000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aggiungi gli acquisti alla dispensa" })).toBeNull();
  });
});
