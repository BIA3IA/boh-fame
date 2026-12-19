import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { apiError, deferred, json, renderRoutes, stubApi } from "../../test-utils.tsx";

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
    await user.click(await screen.findByRole("button", { name: "Modifica latte" }, { timeout: 8000 }));
    await user.click(screen.getByRole("button", { name: "Modifica pane" }));
    const [milkSave, breadSave] = screen.getAllByRole("button", { name: /^Salv/ });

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
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});
