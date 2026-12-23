import type { ShoppingList } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../lib/queries.ts";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { ListChanged } from "./PantryChanged.tsx";

const LIST = "33333333-3333-4333-8333-333333333333";
const list = (over: object = {}) =>
  ({
    id: LIST, version: 4, status: "active", owner: { kind: "me" }, calendar: null, selections: [],
    context: { salesContextId: "s1", storeUsable: true, pantryId: "p1", shoppingDate: null },
    items: [{ id: "i1", origin: "recipe", state: "needed", checked: false }],
    ...over,
  }) as unknown as ShoppingList;
const preview = {
  recalculationId: "r1", listId: LIST, baseListVersion: 4, expiresAt: "2030-01-01T00:00:00Z", quoteId: null, manualKept: 0, selections: [],
  changes: [{ kind: "update", itemId: "i1", name: "farina", before: { value: "500", unit: "g" }, after: { value: "300", unit: "g" } }],
};

function show(l = list(), { rows = 1, applied = 200 } = {}) {
  const asked = { pantry: 0, prices: 0, sent: [] as unknown[] };
  let version = l.version;
  stubApi({
    [`GET /shopping-lists/${LIST}/pantry-change`]: () => {
      asked.pantry++;
      return json({ version, rows: version === l.version ? rows : 0 });
    },
    [`GET /shopping-lists/${LIST}/prices`]: () => {
      asked.prices++;
      return json({ version, changes: [{ itemId: "i1", name: "farina", beforeCents: 100, afterCents: 120 }] });
    },
    "GET /sales-contexts": () => json({ items: [] }),
    [`POST /shopping-lists/${LIST}/recalculate`]: (init) => {
      asked.sent.push(JSON.parse(String(init?.body)));
      return json(preview, 201);
    },
    [`POST /shopping-lists/${LIST}/apply-recalculation`]: () =>
      applied === 200 ? json({ ...l, version: (version = 5) }) : json({ error: { code: "VERSION_CONFLICT", message: "La dispensa è cambiata dopo l'anteprima." } }, applied),
  });
  function Page() {
    const { data } = useQuery({ queryKey: queryKeys.list(LIST), queryFn: () => Promise.resolve(l), initialData: l, staleTime: Infinity });
    return <ListChanged list={data} isChecked={(i) => i.checked} saving={false} />;
  }
  renderUi(<Page />);
  return asked;
}
afterEach(() => vi.unstubAllGlobals());

describe("«La dispensa è cambiata» (spesa.md §8)", () => {
  it("shows the preview, applies it, says so and takes the focus; the prices wait their turn", async () => {
    const user = userEvent.setup();
    const asked = show();
    await screen.findByText("Una riga della lista non torna più.");
    expect(screen.queryByText(/I prezzi sono cambiati/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Vedi cosa cambia" }));
    await screen.findByText(/^Farina: da 500\sg a 300\sg$/);
    expect(asked.sent).toMatchObject([{ pantryId: "p1", salesContextId: "s1", recipes: [] }]);
    await user.click(screen.getByRole("button", { name: "Aggiorna la lista" }));
    const said = await screen.findByText("Fatto: la lista conta la dispensa di adesso.");
    await waitFor(() => expect(document.activeElement).toBe(said));
  });

  it("«Annulla» goes back to the button", async () => {
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole("button", { name: "Vedi cosa cambia" }));
    await user.click(await screen.findByRole("button", { name: "Annulla" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Vedi cosa cambia" })));
  });

  it("says why it could not, and offers a new preview", async () => {
    const user = userEvent.setup();
    show(list(), { applied: 409 });
    await user.click(await screen.findByRole("button", { name: "Vedi cosa cambia" }));
    await user.click(await screen.findByRole("button", { name: "Aggiorna la lista" }));
    expect((await screen.findByRole("alert")).textContent).toContain("dopo l'anteprima");
    expect(screen.getByRole("button", { name: "Rifai l'anteprima" })).toBeTruthy();
  });

  it("with the pantry as it was, the prices are told", async () => {
    show(list(), { rows: 0 });
    await screen.findByText(/I prezzi sono cambiati/);
    expect(screen.queryByText("La dispensa è cambiata")).toBeNull();
  });

  it("does not ask with no pantry, the shopping done, the calendar's notice open, or archived", () => {
    const base = list();
    for (const over of [{ context: { ...base.context, pantryId: null } }, { items: base.items.map((i) => ({ ...i, checked: true })) }, { calendar: { changes: [{}] } }, { status: "archived" }]) {
      expect(show(list(over)).pantry).toBe(0);
    }
  });
});
