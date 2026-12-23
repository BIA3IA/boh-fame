import type { ShoppingList } from "@boh/contracts";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { RecipesEditor } from "./RecipesEditor.tsx";

const LIST = "33333333-3333-4333-8333-333333333333";
const meal = (id: string, date: string, released: boolean) => ({ id, date, slot: "dinner", title: "Carbonara", released });
const list = (reserved: unknown) =>
  ({
    id: LIST, version: 4, status: "active", owner: { kind: "me" }, selections: [], items: [],
    calendar: { id: "c1", days: ["2030-01-05"], changes: [], ...(reserved ? { reserved } : {}) },
    context: { salesContextId: null, storeUsable: true, pantryId: "p1", shoppingDate: null },
  }) as unknown as ShoppingList;

function show(l: ShoppingList) {
  const sent: Array<Record<string, unknown>> = [];
  stubApi({
    "GET /sales-contexts": () => json({ items: [] }),
    "GET /pantries": () => json({ items: [{ id: "p1", name: "Casa", house: null }] }),
    [`POST /shopping-lists/${LIST}/recalculate`]: (init) => {
      sent.push(JSON.parse(String(init?.body)));
      return json({ recalculationId: "r1", listId: LIST, baseListVersion: 4, expiresAt: "2030-01-01T00:00:00Z", quoteId: null, manualKept: 0, selections: [], changes: [] }, 201);
    },
  });
  renderUi(<RecipesEditor list={l} pendingAdd={null} onAddConsumed={() => undefined} />);
  return sent;
}
afterEach(() => vi.unstubAllGlobals());

describe("«Tenuto da parte per i pasti prima della spesa» (spesa.md §4.4)", () => {
  it("a tick taken off goes through the preview, with those already off", async () => {
    const user = userEvent.setup();
    const sent = show(list([meal("m1", "2030-01-02", false), meal("m2", "2030-01-03", true)]));
    const first = screen.getByRole("checkbox", { name: "Mercoledì 2, a cena: Carbonara" });
    expect((first as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Giovedì 3, a cena: Carbonara" }) as HTMLInputElement).checked).toBe(false);
    await user.click(first);
    await user.click(screen.getByRole("button", { name: "Vedi cosa cambia" }));
    await screen.findByRole("heading", { name: "Ecco cosa cambia" });
    expect(sent[0]!.releasedMealIds).toEqual(["m2", "m1"]);
  });

  it("put back as it was, there is nothing to look at; without such meals nothing shows", async () => {
    const user = userEvent.setup();
    show(list([meal("m1", "2030-01-02", false)]));
    const box = screen.getByRole("checkbox");
    await user.click(box);
    await user.click(box);
    expect(screen.queryByRole("button", { name: "Vedi cosa cambia" })).toBeNull();
  });

  it("nothing from an older server", () => {
    show(list(null));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
