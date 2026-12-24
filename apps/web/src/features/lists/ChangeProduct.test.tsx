import type { ItemProducts, ProductChoice, ShoppingItem, ShoppingList } from "@boh/contracts";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { ItemRow } from "./ItemRow.tsx";
import { choiceText } from "./text.ts";

const LIST = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-12-19T10:00:00.000Z";
const uuid = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, "0")}`;

const product = (n: number, name: string, cents: number, choice?: ProductChoice) => ({
  productId: uuid(n), name, brand: null, packageLabel: "150 g", packages: 2, purchased: { value: "300", unit: "g" as const }, leftover: { value: "100", unit: "g" as const },
  costCents: cents, estimatedCostCents: cents, observedAt: NOW, sourceType: "demo" as const, fresh: true, ...(choice ? { choice } : {}),
});
const row = (over: Partial<ShoppingItem> = {}, choice?: ProductChoice): ShoppingItem => ({
  id: ITEM, origin: "recipe", name: "guanciale", quantityText: null, department: "salumi", note: null, checked: false, checkedAt: null, checkVersion: 0, checkedBy: null, addedBy: null,
  state: "needed", topUp: null, paidCents: null, addedToPantry: null, restock: null, version: 0, createdAt: NOW, updatedAt: NOW,
  content: {
    key: "k", requirementIds: ["k"], ingredientId: uuid(99), name: "guanciale", department: "salumi", required: { value: "200", unit: "g" }, missing: { value: "200", unit: "g" }, hasUnknownPart: false,
    product: product(1, "Guanciale base", 600, choice), uncertainty: null, recipes: [],
  },
  ...over,
} as ShoppingItem);
const offer = (n: number, name: string, cents: number) => ({ ...product(n, name, cents), unitPrice: { cents: cents * 2, per: "kg" as const } });

function show(item: ShoppingItem, props: Partial<Parameters<typeof ItemRow>[0]> = {}) {
  return renderUi(<ItemRow item={item} checked={false} pending={false} showRecipes={false} onCheck={() => {}} onPatch={async () => {}} onDelete={null} busy={false} productsOf={LIST} {...props} />);
}
afterEach(() => vi.unstubAllGlobals());

describe("a product that stands in for what the shop doesn't have", () => {
  const instead = { substitutes: [{ ingredientId: uuid(98), name: "pancetta" }] };
  const said = /non lo troviamo qui: al suo posto pancetta, controlla l'etichetta/;
  const withProduct = (over: object) => ({ ...row(), content: { ...row().content!, product: { ...row().content!.product!, ...over } } }) as ShoppingItem;

  it("the row says it, not once it is off the list", () => {
    const { unmount } = show(withProduct(instead));
    expect(screen.getByText(said)).toBeVisible();
    unmount();
    show({ ...withProduct(instead), state: "not_needed" });
    expect(screen.queryByText(said)).toBeNull();
  });

  it("a row with its own food says nothing", () => {
    show(row());
    expect(screen.queryByText(/al suo posto/)).toBeNull();
  });

  it("the choice says that these are others", async () => {
    const user = userEvent.setup();
    stubApi({ [`GET /shopping-lists/${LIST}/items/${ITEM}/products`]: () => json({ options: [{ ...offer(1, "Pancetta finta", 400), ...instead }], chosen: null }) });
    show(withProduct(instead));
    await user.click(screen.getByRole("button", { name: "Modifica guanciale" }));
    await user.click(screen.getByRole("button", { name: /Cambia prodotto/ }));
    expect(await screen.findByText(/questi possono prenderne il posto/)).toBeVisible();
  });
});

describe("«Cambia prodotto»", () => {
  it("shows what the row could be, saves the one tapped, and gives the focus back", async () => {
    const user = userEvent.setup();
    const answer: ItemProducts = { options: Array.from({ length: 8 }, (_, i) => offer(i + 1, `Guanciale ${i + 1}`, 600 + i * 50)), chosen: null };
    const sent: unknown[] = [];
    stubApi({
      [`GET /shopping-lists/${LIST}/items/${ITEM}/products`]: () => json(answer),
      [`PUT /shopping-lists/${LIST}/items/${ITEM}/product`]: (init) => {
        sent.push(JSON.parse(String(init?.body)));
        return json({ id: LIST, items: [] } as unknown as ShoppingList);
      },
    });
    show(row());
    expect(screen.queryByRole("button", { name: /Cambia prodotto/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Modifica guanciale" }));
    await user.click(screen.getByRole("button", { name: /Cambia prodotto/ }));
    const first = await screen.findByRole("button", { name: /Guanciale 1/ });
    expect(first.getAttribute("aria-pressed")).toBe("true");
    expect(first.textContent).toMatch(/2 × 150\u00a0g.*avanzano 100\u00a0g.*6,00.*12,00.*al kg/);
    expect(within(screen.getByRole("list")).getAllByRole("button")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Torna al più economico" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Mostra tutti (8)" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Guanciale 6/ }));
    await user.click(screen.getByRole("button", { name: /Guanciale 7/ }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /Cambia prodotto/ })));
    expect(sent).toEqual([{ productId: uuid(7) }]);
  });

  it("in a house says who chose, and goes back to the cheapest", async () => {
    const user = userEvent.setup();
    const back = vi.fn(() => json({ code: "VALIDATION_FAILED", message: "Questo prodotto qui non c'è più." }, 422));
    stubApi({
      [`GET /shopping-lists/${LIST}/items/${ITEM}/products`]: () => json({ options: [offer(1, "Guanciale base", 600)], chosen: { productId: uuid(1), by: { name: "Giulia", inHouse: true } } } satisfies ItemProducts),
      [`DELETE /shopping-lists/${LIST}/items/${ITEM}/product`]: back,
    });
    show(row({}, { outcome: "product", extraCents: 40 }), { house: true });
    expect(screen.getByText(/La scelta della casa: \+0,40/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Modifica guanciale" }));
    await user.click(screen.getByRole("button", { name: /Cambia prodotto/ }));
    await screen.findByText(/L'ultima l'ha fatta Giulia\./);
    await user.click(screen.getByRole("button", { name: "Torna al più economico" }));
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    // What went wrong is said here, with the products still open.
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Torna al più economico" })).toBeTruthy();
  });

  it("is not there for a row that can't change", async () => {
    const user = userEvent.setup();
    const cases: Array<[ShoppingItem, Partial<Parameters<typeof ItemRow>[0]>]> = [
      [row(), { productsOf: null }],
      [row(), { checked: true }],
      [row({ origin: "manual", content: null }), {}],
      [row({ topUp: { value: "50", unit: "g" } }), {}],
      [row({ state: "not_needed" }), {}],
    ];
    for (const [item, props] of cases) {
      const { unmount } = show(item, props);
      await user.click(screen.getByRole("button", { name: "Modifica guanciale" }));
      expect(screen.queryByRole("button", { name: /Cambia prodotto/ })).toBeNull();
      unmount();
    }
  });
});

describe("what the row says of a choice", () => {
  const said = (choice: ProductChoice | undefined, house = false) => choiceText(row({}, choice), house)?.replaceAll("\u00a0", " ") ?? null;
  it("whose it is, and what it costs more", () => {
    expect(said(undefined)).toBeNull();
    expect(said({ outcome: "product", extraCents: 40 })).toBe("La tua scelta: +0,40 € rispetto al più economico");
    expect(said({ outcome: "product", extraCents: 0 })).toBe("La tua scelta");
    // Not known is not zero, but there is no number to say.
    expect(said({ outcome: "brand", extraCents: null }, true)).toBe("La marca della casa");
    expect(said({ outcome: "brand_missing", extraCents: 0 })).toBe("La tua marca qui non c'è, o non ha un prezzo");
    expect(said({ outcome: "product_missing", extraCents: 0 }, true)).toBe("Il prodotto scelto dalla casa qui non c'è, o non ha un prezzo");
  });
});
