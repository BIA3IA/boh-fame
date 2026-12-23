import type { ShoppingList, StoreTotal } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { storeAmount, StoreComparison, storeNote } from "./StoreComparison.tsx";

const LIST = "33333333-3333-4333-8333-333333333333";
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const store = (n: number, storeName: string, over: Partial<StoreTotal> = {}, channel = "physical") =>
  ({
    context: { id: id(n), storeName, retailerName: null, address: null, city: null, channel, dataMode: "manual" },
    current: false, rows: 3, unpricedRows: 0, estimatedCents: 1752, exact: true, freshness: "fresh", oldestObservedAt: "2026-12-12T10:00:00.000Z", credits: [],
    ...over,
  }) as unknown as StoreTotal;
const list = { id: LIST, version: 4, owner: { kind: "me" }, selections: [], items: [], context: { salesContextId: id(1), pantryId: null, shoppingDate: null } } as unknown as ShoppingList;

function show(stores: StoreTotal[], toCheck = 0) {
  const calls = { stores: 0, sent: [] as Array<{ salesContextId: string }> };
  stubApi({
    [`GET /shopping-lists/${LIST}/stores`]: () => {
      calls.stores++;
      return json({ stores, toCheck });
    },
    [`POST /shopping-lists/${LIST}/recalculate`]: (init) => {
      calls.sent.push(JSON.parse(String(init?.body)));
      return json({ recalculationId: LIST, listId: LIST, baseListVersion: 4, expiresAt: "2026-12-24T12:00:00.000Z", quoteId: null, manualKept: 0, selections: [], changes: [] }, 201);
    },
  });
  renderUi(<StoreComparison list={list} />);
  return calls;
}
const open = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByText("Altri negozi"));
afterEach(() => vi.unstubAllGlobals());

describe("«Altri negozi» (spesa.md §7.1)", () => {
  it("asks only once opened; choosing one shows what changes first, and going back keeps the focus here", async () => {
    const user = userEvent.setup();
    const calls = show([store(1, "Bottega", { current: true }), store(2, "Mercato", { unpricedRows: 1, estimatedCents: 1409 })], 1);
    expect(calls.stores).toBe(0);
    await open(user);
    expect(await screen.findByText("Bottega")).toBeTruthy();
    expect(screen.getByText(/1 riga da controllare in dispensa non è contata/)).toBeTruthy();
    // The store of the list can't be chosen again.
    expect(screen.getAllByRole("button", { name: /^Scegli/ })).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: /^Scegli\s?Mercato$/ }));
    await waitFor(() => expect(calls.sent).toHaveLength(1));
    expect(calls.sent[0]!.salesContextId).toBe(id(2));
    await user.click(await screen.findByRole("button", { name: "Annulla" }));
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Altri negozi" }));
    expect(screen.getByRole("button", { name: /^Scegli\s?Mercato$/ })).toBeTruthy();
  });

  it("online stores are apart, with what is not in the sum", async () => {
    const user = userEvent.setup();
    show([store(1, "Bottega", { current: true }), store(2, "Spesa a casa", {}, "online")]);
    await open(user);
    const title = await screen.findByRole("heading", { name: "Online" });
    expect(screen.getByText("Consegna e minimo d'ordine non sono nel conto.")).toBeTruthy();
    const [physical, online] = screen.getAllByRole("list");
    expect(within(physical!).queryByRole("button")).toBeNull();
    expect(within(online!).getByRole("button", { name: /Spesa a casa/ })).toBeTruthy();
    expect(title.compareDocumentPosition(online!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("says when there is nothing to compare, and why", async () => {
    const user = userEvent.setup();
    show([], 2);
    await open(user);
    expect(await screen.findByText(/Prima rispondi alle domande sulla dispensa/)).toBeTruthy();
  });

  it("never a figure where there is no price", () => {
    const text = (over: Partial<StoreTotal>) => storeAmount(store(1, "x", over)).replace(/\s/g, " ");
    const note = (x: StoreTotal) => storeNote(x).replace(/\s/g, " ");
    expect(text({})).toBe("17,52 €");
    expect(text({ exact: false, unpricedRows: 1 })).toBe("circa 17,52 € + ?");
    expect(text({ estimatedCents: null, unpricedRows: 3 })).toBe("Nessun prezzo");
    expect(note(store(1, "x"))).toMatch(/^Tutte le 3 righe con un prezzo · prezzi dal 12 dic/);
    expect(note(store(1, "x", { unpricedRows: 1, freshness: "stale" }))).toMatch(/^2 righe su 3 con un prezzo · prezzi vecchi, dal/);
    expect(note(store(1, "x", { unpricedRows: 3, oldestObservedAt: null }))).toBe("0 righe su 3 con un prezzo");
  });
});
