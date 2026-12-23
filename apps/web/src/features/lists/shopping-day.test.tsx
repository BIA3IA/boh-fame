import type { ShoppingList } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { RecipesEditor } from "./RecipesEditor.tsx";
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

  it("the row says the end of an offer that is over by then, or its start", () => {
    expect(offerText({ offerDay: { kind: "until", date: "2026-12-24" } })).toBe("In offerta solo fino a giovedì 24");
    expect(offerText({ offerDay: { kind: "from", date: "2026-12-26" } })).toBe("In offerta da sabato 26");
    expect(offerText({})).toBeNull();
  });
});
