import type { ShoppingList } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { Preview, RecipesEditor } from "./RecipesEditor.tsx";
import { offerText } from "./text.ts";

const LIST = "33333333-3333-4333-8333-333333333333";
const STORE = "22222222-2222-4222-8222-222222222222";
const list = (shoppingDate: string | null, salesContextId: string | null = STORE) =>
  ({ id: LIST, owner: { kind: "me" }, selections: [], items: [], context: { salesContextId, pantryId: null, shoppingDate } }) as unknown as ShoppingList;

function show(l: ShoppingList) {
  const sent: Array<{ shoppingDate: string | null }> = [];
  stubApi({
    "GET /me": () => json({ kind: "guest" }),
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [] }),
    [`POST /shopping-lists/${LIST}/recalculate`]: (init) => {
      sent.push(JSON.parse(String(init?.body)));
      return json({ code: "X", message: "Basta così." }, 422);
    },
  });
  renderUi(<RecipesEditor list={l} pendingAdd={null} onAddConsumed={() => {}} />);
  return sent;
}
afterEach(() => vi.unstubAllGlobals());

describe("the day of the shopping (spesa.md §6.5)", () => {
  it("is changed like the store, with a preview first; a day gone by is refused", async () => {
    const user = userEvent.setup();
    const day = addDays(zonedDate(new Date()), 3);
    const sent = show(list(day));
    const field = screen.getByRole("group", { name: /Giorno della spesa/ });
    const year = within(field).getByRole("spinbutton", { name: /anno/i });
    expect(screen.queryByRole("button", { name: "Vedi cosa cambia" })).toBeNull();

    await user.click(year);
    await user.keyboard("2020");
    expect(await screen.findByText("È un giorno già passato.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Vedi cosa cambia" }).disabled).toBe(true);

    const next = String(Number(day.slice(0, 4)) + 1);
    await user.click(year);
    await user.keyboard(next);
    await user.click(screen.getByRole("button", { name: "Vedi cosa cambia" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.shoppingDate).toBe(`${next}${day.slice(4)}`);
  });

  it("is not asked without a store: there are no offers", () => {
    show(list(null, null));
    expect(screen.queryByRole("group", { name: /Giorno della spesa/ })).toBeNull();
  });

  it("a day that has gone by meanwhile stops nothing: the shopping is today", () => {
    show(list("2020-01-01"));
    expect(screen.queryByText("È un giorno già passato.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Togli la data" })).toBeNull();
  });

  it("the focus is never lost: on the calendar once the date is cleared, on the panel once it is put back", async () => {
    const user = userEvent.setup();
    show(list(addDays(zonedDate(new Date()), 3)));
    await user.click(screen.getByRole("button", { name: "Togli la data" }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Apri il calendario");
    await user.click(screen.getByRole("button", { name: "Lascia com'era" }));
    expect(document.activeElement).toBe(screen.getByRole("region", { name: "Ricette, negozio e dispensa" }));
    expect(screen.getByRole("button", { name: "Togli la data" })).toBeTruthy();
  });

  it("the preview says the price when the quantity stays the same", () => {
    const g = (value: string) => ({ value, unit: "g" as const });
    const change = { kind: "update" as const, itemId: LIST, before: g("200"), after: g("200") };
    const preview = {
      recalculationId: LIST, listId: LIST, baseListVersion: 1, expiresAt: "2026-12-24T12:00:00.000Z", quoteId: null, manualKept: 0, selections: [],
      changes: [{ ...change, name: "spaghetti", cost: { beforeCents: 87, afterCents: 109 } }, { ...change, name: "zafferano", cost: { beforeCents: null, afterCents: 299 } }, { ...change, name: "burro", cost: { beforeCents: 165, afterCents: null } }, { ...change, name: "riso", after: g("300") }],
    };
    renderUi(<Preview preview={preview} onApply={() => {}} onCancel={() => {}} applying={false} />);
    expect(screen.getByText("Prezzi o prodotti cambiati").nextSibling?.textContent).toMatch(/^Spaghetti: da 0,87.€ a 1,09.€Zafferano: 2,99.€, prima senza prezzoBurro: senza prezzo$/);
    expect(screen.getByText("Quantità cambiate").nextSibling?.textContent).toMatch(/^Riso: da 200.g a 300.g$/);
  });

  it("the row says the end of an offer that is over by then, or its start", () => {
    expect(offerText({ offerDay: { kind: "until", date: "2026-12-24" } }, "2026-12-24")).toBe("In offerta solo fino a giovedì 24 dicembre");
    expect(offerText({ offerDay: { kind: "from", date: "2026-12-26" } }, "2026-12-24")).toBe("In offerta da sabato 26 dicembre");
    // Opened later: over, or already on.
    expect(offerText({ offerDay: { kind: "until", date: "2026-12-24" } }, "2026-12-25")).toBeNull();
    expect(offerText({ offerDay: { kind: "from", date: "2026-12-26" } }, "2026-12-26")).toBeNull();
    expect(offerText({})).toBeNull();
  });
});
