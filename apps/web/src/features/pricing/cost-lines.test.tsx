import type { PurchaseLine, Quote, Requirement, SufficiencyConfirmation, UnresolvedRequirement } from "@boh/contracts";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderUi } from "../../test-utils.tsx";
import { type Answers, CostLines } from "./CostPanel.tsx";

const requirement = (name: string, over: Partial<Requirement>): Requirement =>
  ({ requirementId: name, name, ingredient: { id: name }, dimension: "mass", baseUnit: "g", lineIds: [name], required: null, hasUnknownPart: true, scale: "1", allocated: "0", missing: null, allocations: [], presenceUnknownLotIds: [], confirmation: null, status: "to_confirm", ...over }) as unknown as Requirement;

const bought = (name: string, productName: string, cents: number, over: Partial<PurchaseLine> = {}): PurchaseLine =>
  ({ metric: "missing_purchase", productId: productName, productName, packageLabel: "230 g", variableWeight: false, requirementIds: [name], packages: 1, basePriceCents: cents, appliedPriceCents: cents, estimatedCostCents: cents, promotion: null, availability: "available", observedAt: "2026-12-22T10:00:00.000Z", observedAtPrecision: "date", sourceType: "provider", fresh: true, attribution: null, ...over }) as unknown as PurchaseLine;

const quote = ({ unresolved = [], ...over }: Partial<Quote> & { unresolved?: UnresolvedRequirement[] }): Quote =>
  ({ requirements: [], purchaseLines: [], costs: { missingPurchase: { unresolved }, fullPurchase: { unresolved: [] } }, ...over }) as unknown as Quote;
const show = (q: Quote, answers: Answers = {}, onAnswer = vi.fn()) => ({ onAnswer, ...renderUi(<CostLines quote={q} optionalLineIds={new Set()} answers={answers} onAnswer={onAnswer} />) });
const row = (name: string) => screen.getByText(name).closest("li")!;
const choices = (name: string) => [...row(name).querySelectorAll("button")].map((b) => b.textContent);
const qb = (over: Partial<Requirement> = {}) => requirement("Semi di sesamo", { unmeasured: { amounts: [], toTaste: true }, ...over } as Partial<Requirement>);
const sesame = bought("Semi di sesamo", "Sesamo finto", 199);
const qbUnresolved: UnresolvedRequirement[] = [{ requirementId: "Semi di sesamo", metric: "missing_purchase", reason: "quantity_unknown" }];

describe("the rows of «Costo»", () => {
  it("«1 rotolo» has its product and its price, and says how it was counted", () => {
    show(
      quote({
        requirements: [requirement("Pasta sfoglia", { status: "to_buy", unmeasured: { amounts: [{ unit: "rotolo", value: "1" }], toTaste: false } })],
        purchaseLines: [bought("Pasta sfoglia", "Sfoglia finta", 129, { packagesAssumed: true })],
      }),
    );
    const r = row("Pasta sfoglia");
    expect(r).toHaveTextContent("1 rotolo");
    expect(r).toHaveTextContent("Sfoglia finta");
    expect(r).toHaveTextContent("circa 1,29");
    expect(r).toHaveTextContent("una confezione per ogni rotolo: controlla il formato");
  });

  it("says when the product stands in for what the shop doesn't have, only by the need it replaces", () => {
    show(
      quote({
        requirements: [requirement("Lamponi", { status: "to_buy" }), requirement("Frutti di bosco", { status: "to_buy" })],
        purchaseLines: [bought("Lamponi", "Misto finto", 388, { requirementIds: ["Lamponi", "Frutti di bosco"], substitutes: [{ requirementId: "Lamponi", ingredientId: "b", name: "frutti di bosco" }] })],
      }),
    );
    expect(row("Lamponi")).toHaveTextContent("non lo troviamo qui: al suo posto frutti di bosco, controlla l'etichetta");
    expect(row("Frutti di bosco")).not.toHaveTextContent("al suo posto");
  });

  it("q.b. sits in the list with the price of one package, not counted, and «Ce l'ho» / «Lo compro»", () => {
    show(quote({ requirements: [qb()], possibleLines: [sesame], unresolved: qbUnresolved }));
    const r = row("Semi di sesamo");
    expect(r).toHaveTextContent("Sesamo finto");
    expect(r).toHaveTextContent("circa 1,99");
    expect(r).toHaveTextContent("prezzo stimato di una confezione");
    expect(r).toHaveTextContent("se lo compri");
    expect(screen.getByRole("group", { name: "Semi di sesamo: ce l'hai o lo compri?" })).toBeInTheDocument();
    expect(choices("Semi di sesamo")).toEqual(["Ce l'ho", "Lo compro"]);
    expect(r).not.toHaveTextContent("+ ?");
  });

  it("«Lo compro» is one package for q.b., «non basta» for a pantry lot of unknown amount", async () => {
    const user = userEvent.setup();
    const { onAnswer, unmount } = show(quote({ requirements: [qb()], possibleLines: [sesame], unresolved: qbUnresolved }));
    await user.click(screen.getByRole("button", { name: "Lo compro" }));
    expect(onAnswer).toHaveBeenCalledWith(expect.objectContaining({ requirementId: "Semi di sesamo" }), "buy", "one_package");
    await user.click(screen.getByRole("button", { name: "Ce l'ho" }));
    expect(onAnswer).toHaveBeenLastCalledWith(expect.anything(), "have", "one_package");
    unmount();
    const lot = show(
      quote({
        requirements: [requirement("Burro", { status: "to_confirm", required: "50", hasUnknownPart: false, presenceUnknownLotIds: ["l"] })],
        possibleLines: [bought("Burro", "Burro finto", 249)],
        unresolved: [{ requirementId: "Burro", metric: "missing_purchase", reason: "pantry_quantity_unknown" }],
      }),
    );
    expect(row("Burro")).toHaveTextContent("in dispensa c'è, ma non sappiamo se basta");
    await user.click(screen.getByRole("button", { name: "Lo compro" }));
    expect(lot.onAnswer).toHaveBeenCalledWith(expect.anything(), "buy", "not_enough");
  });

  it("an answer stays on the row, can be taken back, and «ce l'hai» takes the place of the price", () => {
    const answers: Answers = { "Semi di sesamo": { requirementId: "Semi di sesamo", kind: "sufficient" } as SufficiencyConfirmation };
    show(quote({ requirements: [qb({ status: "available", confirmation: { kind: "sufficient", valid: true } } as Partial<Requirement>)] }), answers);
    expect(row("Semi di sesamo")).toHaveTextContent("ce l'hai");
    expect(screen.getByRole("button", { name: "Ce l'ho" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/Già in dispensa/)).toBeNull();
  });

  it("an answer for other doses asks again", () => {
    show(quote({ requirements: [qb({ confirmation: { kind: "sufficient", valid: false } } as Partial<Requirement>)], possibleLines: [sesame], unresolved: qbUnresolved }));
    expect(row("Semi di sesamo")).toHaveTextContent("le dosi sono cambiate: scegli di nuovo");
    expect(screen.getByRole("button", { name: "Ce l'ho" })).toHaveAttribute("aria-pressed", "false");
  });

  it("a known count of what is sold by weight: only «Ce l'ho», and why", () => {
    show(
      quote({
        requirements: [requirement("Seitan", { status: "to_buy", required: "3", missing: "3", hasUnknownPart: false, dimension: "count", baseUnit: "piece" } as Partial<Requirement>)],
        possibleLines: [bought("Seitan", "Seitan finto", 250)],
        unresolved: [{ requirementId: "Seitan", metric: "missing_purchase", reason: "unit_not_convertible" }],
      }),
    );
    expect(choices("Seitan")).toEqual(["Ce l'ho"]);
    expect(row("Seitan")).toHaveTextContent("2,50");
    expect(row("Seitan")).toHaveTextContent("non sappiamo a quanto corrisponde");
  });

  it("what is simply to buy asks nothing; what the pantry covers is one line", () => {
    show(quote({ requirements: [requirement("Farina", { status: "to_buy", required: "300", hasUnknownPart: false }), requirement("Sale", { status: "available", hasUnknownPart: false })], purchaseLines: [bought("Farina", "Farina finta", 85)] }));
    expect(choices("Farina")).toEqual([]);
    expect(screen.queryByText("Sale")).toBeNull();
    expect(screen.getByText("Già in dispensa: sale.")).toBeInTheDocument();
  });

  it("a need with no product says why", () => {
    show(quote({ requirements: [requirement("Olio", { status: "to_buy", required: "30", hasUnknownPart: false })], unresolved: [{ requirementId: "Olio", metric: "missing_purchase", reason: "no_product" }] }));
    expect(row("Olio")).toHaveTextContent("nessun prodotto in questo negozio");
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

  it("several packages, the pantry part, and an offer", () => {
    show(
      quote({
        requirements: [requirement("Latte", { status: "partial", required: "2000", missing: "1500" })],
        purchaseLines: [bought("Latte", "Latte finto", 99, { packages: 2, basePriceCents: 129, estimatedCostCents: 198 })],
      }),
    );
    expect(row("Latte")).toHaveTextContent("1,98");
    expect(row("Latte")).toHaveTextContent(/2\s×\s0,99/);
    expect(row("Latte")).toHaveTextContent(/in offerta, prima 1,29\s€ l'una/);
    expect(row("Latte")).toHaveTextContent(/una parte ce l'hai in dispensa: da comprare 1,5\skg/);
  });

  it("a package for two rows has its price once", () => {
    show(
      quote({
        requirements: [requirement("Tuorlo", { status: "to_buy", required: "4", hasUnknownPart: false }), requirement("Uovo", { status: "to_buy", required: "1", hasUnknownPart: false })],
        purchaseLines: [bought("Tuorlo", "Uova finte", 259, { requirementIds: ["Tuorlo", "Uovo"] })],
      }),
    );
    expect(row("Tuorlo")).toHaveTextContent("2,59");
    expect(row("Tuorlo")).toHaveTextContent("la stessa confezione serve anche per uovo: la paghi una volta");
    expect(row("Uovo")).not.toHaveTextContent("2,59");
    expect(row("Uovo")).toHaveTextContent("già contata");
    expect(row("Uovo")).toHaveTextContent("è nella stessa confezione di tuorlo");
  });

  it("a shared package is priced on the row that buys it, not on one answered «Ce l'ho»", () => {
    const answers: Answers = { Tuorlo: { requirementId: "Tuorlo", kind: "sufficient", requiredQuantity: "4", scale: "1" } };
    show(
      quote({
        requirements: [requirement("Tuorlo", { required: "4" }), requirement("Uovo", { status: "to_buy", required: "1", hasUnknownPart: false })],
        purchaseLines: [bought("Tuorlo", "Uova finte", 259, { requirementIds: ["Tuorlo", "Uovo"] })],
      }),
      answers,
    );
    expect(row("Tuorlo")).toHaveTextContent("ce l'hai");
    expect(row("Uovo")).toHaveTextContent("2,59");
    expect(row("Uovo")).not.toHaveTextContent("già contata");
  });

  it("«Lo compro», once said, stays pressed even when the row can no longer offer it", () => {
    const answers: Answers = { "Semi di sesamo": { requirementId: "Semi di sesamo", kind: "one_package", requiredQuantity: null, scale: "1" } };
    show(quote({ requirements: [qb({ status: "to_buy", hasUnknownPart: false })], possibleLines: [sesame] }), answers);
    expect(choices("Semi di sesamo")).toEqual(["Ce l'ho", "Lo compro"]);
    expect(screen.getByRole("button", { name: "Lo compro" })).toHaveAttribute("aria-pressed", "true");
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
