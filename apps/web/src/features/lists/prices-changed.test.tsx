import type { ListPriceChange, ShoppingList } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "../../lib/queries.ts";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { priceLine, PricesChanged, pricesTitle } from "./PricesChanged.tsx";

const LIST = "33333333-3333-4333-8333-333333333333";
const change = (n: number, beforeCents: number | null, afterCents: number | null): ListPriceChange => ({ itemId: `i${n}`, name: `cosa ${n}`, beforeCents, afterCents });
const list = (n: number, over: object = {}) =>
  ({
    id: LIST, version: 4, status: "active", owner: { kind: "me" }, calendar: null, context: { salesContextId: "s1", storeUsable: true },
    items: Array.from({ length: n }, (_, k) => ({ id: `i${k + 1}`, origin: "recipe", state: "needed", checked: false })),
    ...over,
  }) as unknown as ShoppingList;

function show(changes: ListPriceChange[], l = list(changes.length), status = 200) {
  const calls = { asked: 0, sent: [] as unknown[] };
  stubApi({
    [`GET /shopping-lists/${LIST}/prices`]: () => {
      calls.asked++;
      return json({ version: 4, changes });
    },
    [`POST /shopping-lists/${LIST}/prices`]: (init) => {
      calls.sent.push(JSON.parse(String(init?.body)));
      return status === 200 ? json({ ...l, version: 5 }) : json({ error: { code: "VERSION_CONFLICT", message: "È cambiata nel frattempo." } }, status);
    },
  });
  renderUi(<PricesChanged list={l} isChecked={(i) => i.checked} saving={false} />);
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

describe("«I prezzi sono cambiati» (spesa.md §8)", () => {
  it("the title sums what is known, and never takes a missing price for zero", () => {
    expect(pricesTitle([change(1, 87, 109), change(2, 300, 250)])).toMatch(/^I prezzi sono cambiati: −0,28\s€$/);
    expect(pricesTitle([{ ...change(1, 87, 109), indicative: true }])).toMatch(/: circa \+0,22\s€$/);
    expect(pricesTitle([change(1, 87, null), change(2, 300, 250)])).toBe("I prezzi sono cambiati");
    expect(pricesTitle([change(1, 100, 90), change(2, 90, 100)])).toBe("I prezzi sono cambiati, ma il totale è lo stesso");
  });

  it("another product is said, also at the same price", () => {
    expect(priceLine({ ...change(1, 87, 109), product: "Spaghetti Prova, 1 kg" })).toMatch(/^Cosa 1: da 0,87\s€ a 1,09\s€, con un altro prodotto: Spaghetti Prova, 1 kg$/);
    expect(priceLine({ ...change(1, 87, 87), product: "Spaghetti Prova, 1 kg" })).toBe("Cosa 1, stesso prezzo con un altro prodotto: Spaghetti Prova, 1 kg");
  });

  it("the biggest changes first, without the ticked rows; the button sends the version seen", async () => {
    const user = userEvent.setup();
    const changes = [change(1, 100, 110), change(2, 100, 200), change(3, 100, 130), change(4, 100, 120), change(5, 100, 105), change(6, 100, 900)];
    const l = list(6);
    l.items[5]!.checked = true;
    const calls = show(changes, l);
    await screen.findByText(/\+1,65/);
    expect(screen.getAllByRole("listitem").map((x) => x.textContent!.slice(0, 6))).toEqual(["Cosa 2", "Cosa 3", "Cosa 4", "Cosa 1", "Cosa 5"]);
    await user.click(screen.getByRole("button", { name: "Aggiorna i prezzi" }));
    await waitFor(() => expect(calls.sent).toEqual([{ expectedVersion: 4 }]));
  });

  it("once the list has the new version, says so and takes the focus", async () => {
    const user = userEvent.setup();
    const l = list(1);
    let version = 4;
    stubApi({
      [`GET /shopping-lists/${LIST}/prices`]: () => json({ version, changes: version === 4 ? [change(1, 87, 109)] : [] }),
      [`POST /shopping-lists/${LIST}/prices`]: () => json({ ...l, version: (version = 5) }),
    });
    function Page() {
      const { data } = useQuery({ queryKey: queryKeys.list(LIST), queryFn: () => Promise.resolve(l), initialData: l, staleTime: Infinity });
      return <PricesChanged list={data} isChecked={(i) => i.checked} saving={false} />;
    }
    renderUi(<Page />);
    await user.click(await screen.findByRole("button", { name: "Aggiorna i prezzi" }));
    const said = await screen.findByRole("status");
    expect(said.textContent).toBe("Fatto: i prezzi sono aggiornati.");
    await waitFor(() => expect(document.activeElement).toBe(said));
  });

  it("says why it could not", async () => {
    const user = userEvent.setup();
    show([change(1, 87, 109)], undefined, 409);
    await user.click(await screen.findByRole("button", { name: "Aggiorna i prezzi" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("does not ask with no store, everything ticked, or the calendar's notice open", () => {
    for (const over of [{ context: { salesContextId: null, storeUsable: false } }, { items: [] }, { calendar: { changes: [{}] } }, { status: "archived" }]) {
      expect(show([change(1, 87, 109)], list(1, over)).asked).toBe(0);
    }
  });
});
