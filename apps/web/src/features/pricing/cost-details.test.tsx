import type { PurchaseLine, Quote, Requirement, UnresolvedRequirement } from "@boh/contracts";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderUi } from "../../test-utils.tsx";
import { Details, ToConfirm } from "./CostPanel.tsx";

const requirement = (name: string, over: Partial<Requirement>): Requirement =>
  ({ requirementId: name, name, ingredient: null, dimension: "mass", baseUnit: "g", lineIds: [name], required: null, hasUnknownPart: true, scale: "1", allocated: "0", missing: null, allocations: [], presenceUnknownLotIds: [], confirmation: null, status: "to_confirm", ...over }) as unknown as Requirement;

const bought = (name: string, productName: string, cents: number, over: Partial<PurchaseLine> = {}): PurchaseLine =>
  ({ metric: "missing_purchase", productId: productName, productName, packageLabel: "230 g", variableWeight: false, requirementIds: [name], packages: 1, basePriceCents: cents, appliedPriceCents: cents, estimatedCostCents: cents, promotion: null, availability: "available", observedAt: "2026-12-22T10:00:00.000Z", observedAtPrecision: "date", sourceType: "provider", fresh: true, attribution: null, ...over }) as unknown as PurchaseLine;

const quote = ({ unresolved = [], ...over }: Partial<Quote> & { unresolved?: UnresolvedRequirement[] }): Quote =>
  ({ requirements: [], purchaseLines: [], costs: { missingPurchase: { unresolved }, fullPurchase: { unresolved: [] } }, ...over }) as unknown as Quote;
const show = (q: Quote) => renderUi(<Details quote={q} optionalLineIds={new Set()} onUndo={() => {}} />);
const row = (name: string) => screen.getByText(name).closest("li")!;
const group = (name: string) => screen.getByRole("region", { name });

describe("«Dettaglio per ingrediente»", () => {
  it("«1 rotolo» has its product and its price, and says how it was counted", () => {
    show(
      quote({
        requirements: [requirement("Pasta sfoglia", { status: "to_buy", unmeasured: { amounts: [{ unit: "rotolo", value: "1" }], toTaste: false } })],
        purchaseLines: [bought("Pasta sfoglia", "Sfoglia finta", 129, { packagesAssumed: true })],
      }),
    );
    const r = row("Pasta sfoglia");
    expect(group("Da comprare")).toContainElement(r);
    expect(r).toHaveTextContent("1 rotolo");
    expect(r).toHaveTextContent("Sfoglia finta");
    expect(r).toHaveTextContent("circa 1,29");
    expect(r).toHaveTextContent("una confezione per ogni rotolo: controlla il formato");
  });

  it("what is still to confirm shows what one would buy, and that it isn't counted", () => {
    show(
      quote({
        requirements: [requirement("Semi di sesamo", {})],
        possibleLines: [bought("Semi di sesamo", "Sesamo finto", 199)],
        unresolved: [{ requirementId: "Semi di sesamo", metric: "missing_purchase", reason: "quantity_unknown" }],
      }),
    );
    const r = row("Semi di sesamo");
    expect(r).toHaveTextContent("Sesamo finto");
    expect(r).toHaveTextContent("1,99");
    expect(r).toHaveTextContent("1 confezione");
    expect(group("Da confermare")).toContainElement(r);
    expect(group("Da confermare")).toHaveTextContent("Non sono in «Da spendere»");
  });

  it("a quote from before still says why there is no product", () => {
    show(
      quote({
        requirements: [requirement("Olio", {})],
        unresolved: [{ requirementId: "Olio", metric: "missing_purchase", reason: "unit_not_convertible" }],
      }),
    );
    expect(row("Olio")).toHaveTextContent("non sappiamo quanto pesa");
    expect(row("Olio")).toHaveTextContent("senza prezzo");
  });

  it("says the day once when it is the same for all, by the row when it isn't", () => {
    const requirements = [requirement("Uovo", { status: "to_buy", required: "1" }), requirement("Pesto", { status: "to_buy", required: "100" })];
    const { unmount } = show(quote({ requirements, purchaseLines: [bought("Uovo", "Uova finte", 139), bought("Pesto", "Pesto finto", 239)] }));
    expect(screen.getByText(/Prezzi visti il 22 dic 2026/)).toBeInTheDocument();
    expect(row("Uovo")).not.toHaveTextContent("visto il");
    unmount();
    show(quote({ requirements, purchaseLines: [bought("Uovo", "Uova finte", 139), bought("Pesto", "Pesto finto", 239, { observedAt: "2026-12-20T10:00:00.000Z" })] }));
    expect(screen.queryByText(/Prezzi visti il/)).toBeNull();
    expect(row("Uovo")).toHaveTextContent("visto il 22 dic 2026");
    expect(row("Pesto")).toHaveTextContent("visto il 20 dic 2026");
  });

  it("several packages: what one spends, and the price of each", () => {
    show(quote({ requirements: [requirement("Latte", { status: "partial", required: "2000", missing: "1500" })], purchaseLines: [bought("Latte", "Latte finto", 129, { packages: 2, estimatedCostCents: 258 })] }));
    expect(row("Latte")).toHaveTextContent("2,58");
    expect(row("Latte")).toHaveTextContent("2 confezioni da 1,29");
    expect(row("Latte")).toHaveTextContent(/una parte ce l'hai in dispensa: da comprare 1,5\skg/);
  });

  it("what can only be a possible purchase is never under «Da comprare», and says why", () => {
    show(
      quote({
        requirements: [requirement("Seitan", { status: "to_buy", unmeasured: { amounts: [{ unit: "pezzo", value: "3" }], toTaste: false } })],
        possibleLines: [bought("Seitan", "Seitan finto", 250)],
        unresolved: [{ requirementId: "Seitan", metric: "missing_purchase", reason: "unit_not_convertible" }],
      }),
    );
    expect(screen.queryByRole("region", { name: "Da comprare" })).toBeNull();
    expect(group("Da confermare")).toContainElement(row("Seitan"));
    expect(row("Seitan")).toHaveTextContent("2,50");
    expect(row("Seitan")).toHaveTextContent("non sappiamo quanto pesa");
  });

  it("says when a price is indicative, by weight, or old", () => {
    show(
      quote({
        requirements: [requirement("Zucchine", { status: "to_buy", required: "300" }), requirement("Farina", { status: "to_buy", required: "500" })],
        purchaseLines: [
          bought("Zucchine", "Zucchine finte", 90, { variableWeight: true, purchased: { value: "300", unit: "g" }, fresh: false }),
          bought("Farina", "Farina finta", 85, { indicativeSource: true, observedAt: "2026-12-20T10:00:00.000Z" }),
        ],
      }),
    );
    expect(row("Zucchine")).toHaveTextContent(/300\sg a peso/);
    expect(row("Zucchine")).toHaveTextContent("può essere cambiato");
    expect(row("Farina")).toHaveTextContent("prezzo indicativo");
    expect(row("Farina")).not.toHaveTextContent("può essere cambiato");
  });
});

describe("«Da confermare»", () => {
  const box = (over: Partial<Requirement>, unresolved: UnresolvedRequirement[] = []) => {
    renderUi(<ToConfirm quote={quote({ requirements: [requirement("Seitan", { ingredient: { id: "seitan" } as unknown as Requirement["ingredient"], ...over })], unresolved })} onConfirm={() => () => {}} />);
    return screen.queryAllByRole("button").map((b) => b.textContent);
  };
  const uncountable: UnresolvedRequirement[] = [{ requirementId: "Seitan", metric: "missing_purchase", reason: "unit_not_convertible" }];

  it("a known count of what is sold by weight can be answered, but not with «una confezione»", () => {
    expect(box({ status: "to_buy", required: "3", missing: "3", hasUnknownPart: false, dimension: "count", baseUnit: "piece" }, uncountable)).toEqual(["Ce l'ho, basta"]);
    expect(row("Seitan")).toHaveTextContent("Non sappiamo a quanto corrisponde");
  });

  it("the same with no known amount: also «una confezione»", () => {
    expect(box({ status: "to_buy" }, uncountable)).toEqual(["Ce l'ho, basta", "Compro una confezione"]);
  });

  it("what is simply to buy asks nothing", () => {
    expect(box({ status: "to_buy", required: "300", hasUnknownPart: false })).toEqual([]);
  });

  it("«Non basta», already said, is not asked again", () => {
    const confirmation = { kind: "not_enough", valid: true } as unknown as Requirement["confirmation"];
    expect(box({ status: "to_buy", presenceUnknownLotIds: ["l"], confirmation }, uncountable)).not.toContain("Non basta");
  });
});
