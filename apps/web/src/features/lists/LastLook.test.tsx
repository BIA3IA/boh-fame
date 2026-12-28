import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routes } from "../../app/router.tsx";
import { json, renderRoutes, stubApi } from "../../test-utils.tsx";
import { agoText, lastArrivalText } from "./text.ts";

/** «Dai un'occhiata prima di uscire» (docs/decisions.md): the staples still at home, on the list's page. */
const LIST = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-24T10:00:00.000Z";
const id = (n: number) => `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const TITLE = "Dai un'occhiata prima di uscire";

const row = (n: number, name: string, over: Record<string, unknown> = {}) => ({
  id: id(n), origin: "recipe", name, quantityText: null, department: "dispensa", note: null, checked: false, checkedAt: null, checkVersion: 0, checkedBy: null,
  addedBy: null, state: "needed", topUp: null, paidCents: null, addedToPantry: null, version: 0, createdAt: NOW, updatedAt: NOW, restock: null,
  content: {
    key: `k${n}`, requirementIds: [`k${n}`], ingredientId: id(100 + n), name, department: "dispensa", required: { value: "300", unit: "g" }, missing: { value: "300", unit: "g" },
    hasUnknownPart: false, uncertainty: "no_product", recipes: [{ recipeId: id(200), title: "Torta salata" }], product: null,
  },
  ...over,
});
const list = (over: Record<string, unknown> = {}) => ({
  id: LIST, name: "Spesa", owner: { kind: "me" }, canDelete: true, status: "active", recipeTitles: ["Torta salata"], recipes: [],
  itemCount: 1, checkedCount: 0, version: 1, createdAt: NOW, updatedAt: NOW, selections: [], notice: null, coveredByPantry: [],
  items: [row(1, "zucca")],
  context: { salesContextId: null, storeName: null, pantryId: id(500), pantryName: "Casa", quoteId: null, computedAt: NOW, dataMode: null, storeUsable: true },
  totals: { knownCents: null, undeterminedRows: 1, estimatedCents: null, unpricedRows: 1, complete: false },
  ...over,
});
const LOOK = [
  { ingredient: { id: id(11), name: "riso" }, last: { on: "2026-01-02", as: "bought" } },
  { ingredient: { id: id(12), name: "olio" }, last: { on: "2025-01-02", as: "added" } },
  { ingredient: { id: id(13), name: "miele" }, last: null },
  { ingredient: { id: id(14), name: "tè" }, last: null },
];

function open(first: ReturnType<typeof list>, look: unknown[] = LOOK) {
  let now = first;
  const seen = { looks: 0, puts: [] as string[] };
  stubApi({
    "GET /meta": () => json({ name: "Boh, fame.", demoMode: false, engineVersion: "0", apiVersion: "v1", auth: { enabled: true, name: "PocketID" } }),
    "GET /me": () => json({ principalId: "99999999-9999-4999-8999-999999999999", kind: "account", expiresAt: NOW, account: { email: null }, preferences: {} }),
    "GET /pantries": () => json({ items: [] }),
    "GET /houses": () => json({ items: [], maxHouses: 5 }),
    "GET /sales-contexts": () => json({ items: [] }),
    [`GET /shopping-lists/${LIST}`]: () => json(now),
    [`GET /shopping-lists/${LIST}/last-look`]: () => {
      seen.looks++;
      const inList = new Set(now.items.map((i) => i.content.ingredientId));
      return json({ items: (look as typeof LOOK).filter((i) => !inList.has(i.ingredient.id)) });
    },
    ...Object.fromEntries(
      LOOK.map(({ ingredient }, i) => [
        `PUT /shopping-lists/${LIST}/last-look/${ingredient.id}`,
        () => {
          seen.puts.push(ingredient.name);
          const added = row(20 + i, ingredient.name, { origin: "restock", restock: { reason: "looked", threshold: null, recorded: null } });
          added.content = { ...added.content, ingredientId: ingredient.id, recipes: [] };
          now = { ...now, version: now.version + 1, items: [...now.items, added] };
          return json(now);
        },
      ]),
    ),
  });
  renderRoutes(routes, `/liste/${LIST}`);
  return seen;
}
const box = async () => (await screen.findByText(TITLE, {}, { timeout: 8000 })).closest("h2")!.parentElement!;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the look before going out", { timeout: 20_000 }, () => {
  it("closed, it names the first ones; open, each says when it came in, or that nobody knows", async () => {
    open(list());
    const look = await box();
    expect(within(look).queryAllByRole("listitem")).toEqual([]);
    expect(within(look).getByText("Riso, olio, miele e un'altra cosa")).toBeInTheDocument();
    await userEvent.click(within(look).getByText(TITLE));
    // Open, a sentence that doesn't change with the rows takes the place of the names.
    expect(within(look).queryByText("Riso, olio, miele e un'altra cosa")).not.toBeInTheDocument();
    expect(within(look).getByText(/^Le cose da tenere sempre/)).toBeInTheDocument();
    const rows = within(look).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(/^Risocomprato /);
    expect(rows[1]).toMatch(/^Oliomesso in dispensa /);
    expect(rows[2]).toMatch(/^Mielenon sappiamo quando l'hai comprato/);
  });

  it("the second tap of a double one doesn't add the row that took its place, and the words stay under the rows", async () => {
    const seen = open(list());
    const look = await box();
    await userEvent.click(within(look).getByText(TITLE));
    fireEvent.click(within(look).getByRole("button", { name: "Aggiungi riso alla lista" }), { detail: 1 });
    const said = await within(look).findByText("Riso: aggiunto alla lista.");
    fireEvent.click(within(look).getByRole("button", { name: "Aggiungi olio alla lista" }), { detail: 2 });
    fireEvent.click(within(look).getByRole("button", { name: "Aggiungi miele alla lista" }), { detail: 1 });
    await within(look).findByText("Miele: aggiunto alla lista.");
    expect(seen.puts).toEqual(["riso", "miele"]);
    expect(within(look).getByRole("list").compareDocumentPosition(said) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a tap puts one in the list and the next has the focus; after the last one, what was said", async () => {
    const user = userEvent.setup();
    const seen = open(list(), LOOK.slice(0, 2));
    const look = await box();
    await user.click(within(look).getByText(TITLE));
    await user.click(within(look).getByRole("button", { name: "Aggiungi riso alla lista" }));
    expect(await within(look).findByText("Riso: aggiunto alla lista.")).toBeInTheDocument();
    await waitFor(() => expect(within(look).getByRole("button", { name: "Aggiungi olio alla lista" })).toHaveFocus());
    expect(within(look).queryByRole("button", { name: "Aggiungi riso alla lista" })).toBeNull();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(within(look).getByText("Olio: aggiunto alla lista.")).toHaveFocus());
    expect(seen.puts).toEqual(["riso", "olio"]);
    expect(screen.getByRole("checkbox", { name: /^Riso/ })).not.toBeChecked();
  });

  it.each([
    ["something is ticked already", { items: [row(1, "zucca", { checked: true, checkedAt: NOW })], checkedCount: 1 }],
    ["it is archived", { status: "archived" }],
    ["it has no pantry", { context: { ...list().context, pantryId: null, pantryName: null } }],
  ])("isn't there when %s", async (_why, over) => {
    const seen = open(list(over));
    expect(await screen.findByRole("heading", { level: 1, name: "Spesa" }, { timeout: 8000 })).toBeInTheDocument();
    await screen.findAllByText(/zucca/i);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(seen.looks).toBe(0);
  });

  it("isn't there with nothing to look at", async () => {
    const seen = open(list(), []);
    await waitFor(() => expect(seen.looks).toBe(1), { timeout: 8000 });
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});

describe("how long ago", () => {
  const now = new Date("2026-12-26T23:30:00+01:00");
  it.each([
    ["2026-12-26", "oggi"],
    ["2026-12-25", "ieri"],
    ["2026-12-13", "13 giorni fa"],
    ["2026-12-12", "2 settimane fa"],
    ["2026-12-01", "3 settimane fa"],
    ["2026-10-27", "2 mesi fa"],
    ["2026-01-01", "11 mesi fa"],
    ["2025-12-26", "più di un anno fa"],
  ])("%s is «%s»", (day, text) => expect(agoText(day, now)).toBe(text));

  it("says bought only of what was bought", () => {
    expect(lastArrivalText({ on: "2026-12-05", as: "bought" }, now)).toBe("comprato 3 settimane fa");
    expect(lastArrivalText({ on: "2026-12-25", as: "added" }, now)).toBe("messo in dispensa ieri");
    expect(lastArrivalText(null, now)).toBe("non sappiamo quando l'hai comprato");
  });
});
