import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { draftFromProfile, draftOf, sameDraft, toConstraints } from "../../features/rooms/ConstraintsEditor.tsx";
import { AllergenChips, DietaryBadge, DietaryNotice } from "./Dietary.tsx";

describe("DietaryBadge", () => {
  it("names what the recipe contains, says «da controllare» when unknown, nothing otherwise", () => {
    const { rerender, container } = render(<DietaryBadge check={{ status: "incompatible", contains: ["latte e derivati", "coriandolo"], notes: [], unrecognised: [] }} />);
    expect(container).toHaveTextContent("Contiene: latte e derivati, coriandolo");
    rerender(<DietaryBadge check={{ status: "unverified", contains: [], notes: [], unrecognised: ["boh"] }} />);
    expect(container).toHaveTextContent("Da controllare");
    rerender(<DietaryBadge check={{ status: "compatible", contains: [], notes: [], unrecognised: [] }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DietaryBadge check={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("DietaryNotice", () => {
  it("never claims more than the data: compatible reads «in base ai dati che abbiamo»", () => {
    render(<DietaryNotice check={{ status: "compatible", contains: [], notes: [], unrecognised: [] }} />);
    expect(screen.getByRole("region", { name: "Allergie e cibi che non mangi" })).toHaveTextContent("in base ai dati che abbiamo");
  });

  it("lists the reasons", () => {
    render(<DietaryNotice check={{ status: "incompatible", contains: ["glutine"], notes: ["Contiene «spaghetti» (glutine)."], unrecognised: [] }} />);
    expect(screen.getByText("Contiene: glutine")).toBeInTheDocument();
    expect(screen.getByText("Contiene «spaghetti» (glutine).")).toBeInTheDocument();
  });
});

describe("the ingredients nobody can check", () => {
  const check = (unrecognised: string[], status: "unverified" | "incompatible" = "unverified") => ({ status, contains: status === "incompatible" ? ["glutine"] : [], notes: [], unrecognised });

  it("are always named, also next to a certain «contiene»", () => {
    const { container, rerender } = render(<DietaryNotice check={check(["shichimi"])} />);
    expect(container).toHaveTextContent("Non riconosciamo un ingrediente: «shichimi».");
    rerender(<DietaryNotice check={check(["a", "b", "c", "d"], "incompatible")} />);
    expect(container).toHaveTextContent("Contiene: glutine");
    expect(container).toHaveTextContent("Non riconosciamo 4 ingredienti: «a», «b», «c», «d».");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("a long list shows the first ones, and a button that opens the rest and keeps the focus", () => {
    const { container } = render(<DietaryNotice check={check(["a", "b", "c", "d", "e"])} />);
    expect(container).toHaveTextContent("Non riconosciamo 5 ingredienti: «a», «b», «c»…");
    const more = screen.getByRole("button", { name: "Mostra gli altri 2" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    more.focus();
    fireEvent.click(more);
    expect(container).toHaveTextContent("«a», «b», «c», «d», «e».");
    expect(screen.getByRole("button", { name: "Mostra meno" })).toHaveFocus();
  });
});

describe("AllergenChips", () => {
  it("toggles allergens and shows what a chosen one covers", () => {
    const onChange = vi.fn();
    const { rerender } = render(<AllergenChips legend="Allergie" value={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Latte e derivati" }));
    expect(onChange).toHaveBeenLastCalledWith(["latte"]);
    rerender(<AllergenChips legend="Allergie" value={["latte"]} onChange={onChange} />);
    expect(screen.getByRole("button", { name: /Latte e derivati/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("list", { name: "Cosa comprendono" })).toHaveTextContent("latte, burro, panna, formaggi, yogurt");
    fireEvent.click(screen.getByRole("button", { name: /Latte e derivati/ }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("room constraints drafts", () => {
  it("carry allergens to the request and from a profile", () => {
    const d = draftFromProfile({ allergens: ["sesamo"], avoidedIngredients: [{ id: "00000000-0000-4000-8000-000000000001", name: "coriandolo" }] });
    expect(toConstraints(d)).toEqual({ diet: null, excludedIngredientIds: ["00000000-0000-4000-8000-000000000001"], allergens: ["sesamo"] });
    expect(sameDraft(d, draftOf(toConstraints(d) as never, { "00000000-0000-4000-8000-000000000001": "coriandolo" }))).toBe(true);
    expect(sameDraft(d, { ...d, allergens: [] })).toBe(false);
    // Constraints saved before allergens existed read as none.
    expect(draftOf({ diet: null, excludedIngredientIds: [] }, {}).allergens).toEqual([]);
  });
});
