import type { ShoppingItem } from "@boh/contracts";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, renderUi, stubApi } from "../../test-utils.tsx";
import { PantryQuestion } from "./PantryCheck.tsx";

const LIST = "33333333-3333-4333-8333-333333333333";
const MILK = "44444444-4444-4444-8444-444444444444";
const BREAD = "55555555-5555-4555-8555-555555555555";
const NOW = "2026-12-19T10:00:00.000Z";

const meta = { name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } };
const me = { principalId: "99999999-9999-4999-8999-999999999999", kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} };

const item = (id: string, name: string) => ({
  id,
  origin: "manual",
  content: null,
  name,
  quantityText: null,
  department: "altro",
  note: null,
  checked: false,
  checkedAt: null,
  checkVersion: 0,
  checkedBy: null,
  addedBy: null,
  state: "needed",
  topUp: null,
  paidCents: null,
  version: 0,
  createdAt: NOW,
  updatedAt: NOW,
});

const list = {
  id: LIST,
  name: "Spesa di sabato",
  owner: { kind: "me" },
  canDelete: true,
  status: "active",
  recipeTitles: [],
  recipes: [],
  itemCount: 2,
  checkedCount: 0,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  selections: [],
  items: [item(MILK, "latte"), item(BREAD, "pane")],
  context: { salesContextId: null, storeName: null, pantryId: null, pantryName: null, quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  notice: null,
  coveredByPantry: [],
  totals: { knownCents: null, undeterminedRows: 2, complete: false },
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("shopping list row edit", { timeout: 20_000 }, () => {
  it("«Basta così» answers for a row nobody knows is enough, and keeps its tick", async () => {
    const user = userEvent.setup();
    const milk = { ...item(MILK, "latte"), checked: true, toCheck: true };
    let now = { ...list, items: [milk, item(BREAD, "pane")] };
    const sent: unknown[] = [];
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}/items/${MILK}`]: (init) => {
        sent.push(JSON.parse(String(init?.body)));
        const looked = { ...milk, toCheck: false, version: 1 };
        now = { ...now, items: [looked, now.items[1]!] };
        return json(looked);
      },
    });
    renderRoutes(routes, `/liste/${LIST}`);
    const enough = await screen.findByRole("button", { name: "Basta così: latte" }, { timeout: 8000 });
    expect(screen.getAllByText("Controlla se basta per tutti i pasti.")).toHaveLength(1);
    await user.click(enough);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Basta così/ })).toBeNull());
    expect(sent).toEqual([{ enough: true, expectedVersion: 0 }]);
    expect(screen.getByRole("checkbox", { name: /Latte/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Latte/ })).toHaveFocus();
  });

  it("says what is still to buy under the name, not beside the price", async () => {
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json({ ...list, items: [{ ...item(MILK, "latte"), checked: true, topUp: { value: "600", unit: "ml" } }] }),
    });
    renderRoutes(routes, `/liste/${LIST}`);
    const badge = await screen.findByText("da integrare +600 ml", undefined, { timeout: 8000 });
    expect(badge.closest("label")).toBe(screen.getByText("Latte").closest("label"));
  });

  it("what is typed while a save is on its way stays in the form, still to save", async () => {
    const user = userEvent.setup();
    const first = deferred<Response>();
    const sent: unknown[] = [];
    let milk = item(MILK, "latte");
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json({ ...list, items: [milk, item(BREAD, "pane")] }),
      [`PATCH /shopping-lists/${LIST}/items/${MILK}`]: (init) => {
        const body = JSON.parse(String(init?.body)) as { note: string };
        sent.push(body.note);
        milk = { ...milk, note: body.note as never, version: milk.version + 1 };
        return sent.length === 1 ? first.promise : json(milk);
      },
    });
    renderRoutes(routes, `/liste/${LIST}`);
    await user.click(await screen.findByRole("button", { name: "Dettagli di latte" }, { timeout: 8000 }));
    await user.type(screen.getByLabelText("Nota"), "uno");
    await user.click(screen.getByRole("button", { name: "Salva" }));
    await user.type(screen.getByLabelText("Nota"), " due");
    await act(async () => first.resolve(json(milk)));
    const save = await screen.findByRole("button", { name: "Salva" });
    expect(screen.getByLabelText("Nota")).toHaveValue("uno due");
    await user.click(save);
    await waitFor(() => expect(screen.queryByLabelText("Nota")).toBeNull());
    expect(sent).toEqual(["uno", "uno due"]);
  });

  it("saving one row leaves the others usable, and its error shows in the row", async () => {
    const user = userEvent.setup();
    const patch = deferred<Response>();
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json(list),
      [`PATCH /shopping-lists/${LIST}/items/${MILK}`]: () => patch.promise,
    });
    renderRoutes(routes, `/liste/${LIST}`);
    await user.click(await screen.findByRole("button", { name: "Dettagli di latte" }, { timeout: 8000 }));
    await user.click(screen.getByRole("button", { name: "Dettagli di pane" }));
    const [milkSave, breadSave] = screen.getAllByRole("button", { name: /^Salv/ });

    await user.type(within(milkSave!.closest("form")!).getByLabelText("Nota"), "intero");
    await user.click(milkSave!);
    expect(milkSave).toHaveTextContent("Salvo…");
    expect(milkSave).toHaveAttribute("aria-disabled", "true");
    expect(milkSave).toHaveFocus();
    expect(breadSave).toBeEnabled();
    // The saving row can't be removed or closed meanwhile: its answer is shown in it.
    const milkForm = milkSave!.closest("form")!;
    expect(within(milkForm).getByRole("button", { name: "Togli dalla lista" })).toBeDisabled();
    expect(within(milkForm).getByRole("button", { name: "Annulla" })).toBeDisabled();
    expect(breadSave).not.toHaveAttribute("aria-disabled");

    await act(async () => patch.resolve(apiError(500, "INTERNAL", "Non siamo riusciti a salvare la riga.")));
    const milkRow = screen.getByText("Latte").closest("li")!;
    expect(await within(milkRow).findByRole("alert")).toHaveTextContent("Non siamo riusciti a salvare la riga.");
    // Still open, so nothing typed is lost; nothing at the top of the page.
    expect(within(milkRow).getByRole("button", { name: "Salva" })).toBeInTheDocument();
    expect(within(milkRow).getByLabelText("Nota")).toHaveValue("intero");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

describe("a «Da ricomprare» row (frigo.md §8.2)", { timeout: 20_000 }, () => {
  const OIL = "66666666-6666-4666-8666-666666666666";
  const restockRow = {
    ...item(OIL, "olio"),
    origin: "restock",
    department: "spezie_condimenti",
    content: {
      key: `restock:${OIL}`,
      requirementIds: [],
      ingredientId: OIL,
      name: "olio",
      department: "spezie_condimenti",
      required: { value: "1", unit: "l" },
      missing: { value: "1", unit: "l" },
      hasUnknownPart: false,
      product: null,
      uncertainty: null,
      recipes: [],
    },
    restock: { reason: "below_threshold", recorded: { value: "300", unit: "ml" }, threshold: { value: "1", unit: "l" } },
    addedToPantry: null,
  };

  it("says why and how much, can be taken off the list, and goes into the pantry like a recipe row", async () => {
    const user = userEvent.setup();
    let deleted = false;
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [{ id: "88888888-8888-4888-8888-888888888888", name: "Casa", owner: { kind: "me" }, canDelete: true, version: 0, createdAt: NOW, updatedAt: NOW }] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json({ ...list, items: deleted ? [item(BREAD, "pane")] : [{ ...restockRow, checked: true }, item(BREAD, "pane")] }),
      [`DELETE /shopping-lists/${LIST}/items/${OIL}`]: () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    });
    renderRoutes(routes, `/liste/${LIST}`);
    const row = (await screen.findByText("Olio", undefined, { timeout: 8000 })).closest("li")!;
    // All in the cart when the page opened, its aisle starts closed.
    await user.click(screen.getByRole("button", { name: /^Spezie/, expanded: false }));
    // How much is in the row; why, in its details.
    expect(within(row).getByText("da comprare: 1 l")).toBeVisible();
    expect(within(row).queryByText(/^da ricomprare ·/)).toBeNull();
    await user.click(within(row).getByRole("button", { name: "Dettagli di olio" }));
    expect(within(row).getByText("da ricomprare · ne risultavano 300 ml, soglia 1 l")).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Dettagli di olio" }));

    // Ticked, it is a purchase to add to the pantry, with its amount.
    await user.click(screen.getByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }));
    expect(await screen.findByText("da ricomprare: 1 l")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Aggiungi gli acquisti alla dispensa" }));

    await user.click(within(row).getByRole("button", { name: "Dettagli di olio" }));
    await user.click(within(row).getByRole("button", { name: "Togli dalla lista" }));
    await waitFor(() => expect(screen.queryByText("Olio")).toBeNull());
  });
});

describe("what the pantry may have", { timeout: 20_000 }, () => {
  const need = { value: "300", unit: "g" };
  const spaghetti = {
    ...item(MILK, "spaghetti"),
    origin: "recipe",
    department: "dispensa",
    content: {
      key: "k",
      requirementIds: ["k"],
      ingredientId: BREAD,
      name: "spaghetti",
      department: "dispensa",
      required: need,
      missing: null,
      hasUnknownPart: false,
      product: null,
      uncertainty: "pantry_quantity_unknown",
      recipes: [],
      pantryCheck: { reason: "unknown_quantity", ifBought: { missing: need, product: null, uncertainty: "no_store" } },
    },
  };
  /** The page with the server's side of the answers. */
  function open(patch?: () => Response) {
    let now = { ...list, items: [spaghetti, item(BREAD, "pane")] as unknown[] };
    const sent: Array<{ pantryAnswer: "have" | "buy"; expectedVersion: number }> = [];
    stubApi({
      "GET /meta": () => json(meta),
      "GET /me": () => json(me),
      "GET /pantries": () => json({ items: [] }),
      "GET /houses": () => json({ items: [], maxHouses: 5 }),
      "GET /sales-contexts": () => json({ items: [] }),
      [`GET /shopping-lists/${LIST}`]: () => json(now),
      [`PATCH /shopping-lists/${LIST}/items/${MILK}`]: (init) => {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        if (patch) return patch();
        const have = body.pantryAnswer === "have";
        const row = {
          ...spaghetti,
          version: sent.length,
          state: have ? "not_needed" : "needed",
          content: { ...spaghetti.content, ...(have ? {} : spaghetti.content.pantryCheck.ifBought), pantryCheck: { ...spaghetti.content.pantryCheck, answer: body.pantryAnswer, answeredFor: need } },
        };
        now = { ...now, items: [row, now.items[1]!] };
        return json(row);
      },
    });
    renderRoutes(routes, `/liste/${LIST}`);
    return sent;
  }

  it("«C'è» takes the row among what is at home, «Da comprare» brings it back; the focus goes with it", async () => {
    const user = userEvent.setup();
    const sent = open();
    const question = await screen.findByRole("group", { name: "Da controllare: spaghetti" }, { timeout: 8000 });
    expect(question).toHaveTextContent("In dispensa c'è, ma non sappiamo se basta.");
    await user.click(within(question).getByRole("button", { name: "C'è: spaghetti" }));

    const home = await screen.findByRole("region", { name: "Ci sono già" });
    expect(screen.queryByRole("group", { name: /Da controllare/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Spaghetti/ })).toBeNull();
    const back = within(home).getByRole("button", { name: "Da comprare: spaghetti" });
    await waitFor(() => expect(back).toHaveFocus());

    await user.click(back);
    const box = await screen.findByRole("checkbox", { name: /Spaghetti/ });
    expect(screen.queryByRole("region", { name: "Ci sono già" })).toBeNull();
    expect(screen.queryByRole("group", { name: /Da controllare/ })).toBeNull();
    await waitFor(() => expect(box).toHaveFocus());
    expect(sent).toEqual([
      { pantryAnswer: "have", expectedVersion: 0 },
      { pantryAnswer: "buy", expectedVersion: 1 },
    ]);
  });

  it("in a room it says somebody has it", () => {
    renderUi(<PantryQuestion item={spaghetti as unknown as ShoppingItem} shared busy={false} onPatch={() => Promise.resolve()} />);
    expect(screen.getByRole("group", { name: "Da controllare: spaghetti" })).toHaveTextContent("Qualcuno ce l'ha, ma non sappiamo se basta.");
  });

  it("an answer that doesn't get through is said beside the buttons, and the question stays", async () => {
    const user = userEvent.setup();
    open(() => apiError(500, "INTERNAL", "Qualcosa è andato storto."));
    await user.click(await screen.findByRole("button", { name: "Da comprare: spaghetti" }, { timeout: 8000 }));
    const question = screen.getByRole("group", { name: "Da controllare: spaghetti" });
    expect(await within(question).findByRole("alert")).toHaveTextContent("Qualcosa è andato storto.");
    expect(within(question).getByRole("button", { name: "C'è: spaghetti" })).toBeInTheDocument();
  });
});
