import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { draftFromProfile, draftOf, sameDraft, toConstraints } from "../../features/rooms/ConstraintsEditor.tsx";
import { AllergenChips, DietaryBadge, DietaryNotice } from "./Dietary.tsx";

describe("DietaryBadge", () => {
  it("names what the recipe contains, says «da controllare» when unknown, nothing otherwise", () => {
    const { rerender, container } = render(<DietaryBadge check={{ status: "incompatible", contains: ["latte e derivati", "coriandolo"], notes: [] }} />);
    expect(container).toHaveTextContent("Contiene: latte e derivati, coriandolo");
    rerender(<DietaryBadge check={{ status: "unverified", contains: [], notes: ["Un ingrediente non è riconosciuto: «boh»."] }} />);
    expect(container).toHaveTextContent("Da controllare");
    rerender(<DietaryBadge check={{ status: "compatible", contains: [], notes: [] }} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DietaryBadge check={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("DietaryNotice", () => {
  it("never claims more than the data: compatible reads «in base ai dati che abbiamo»", () => {
    render(<DietaryNotice check={{ status: "compatible", contains: [], notes: [] }} />);
    expect(screen.getByRole("region", { name: "Allergie e cibi che non mangi" })).toHaveTextContent("in base ai dati che abbiamo");
  });

  it("lists the reasons", () => {
    render(<DietaryNotice check={{ status: "incompatible", contains: ["glutine"], notes: ["Contiene «spaghetti» (glutine)."] }} />);
    expect(screen.getByText("Contiene: glutine")).toBeInTheDocument();
    expect(screen.getByText("Contiene «spaghetti» (glutine).")).toBeInTheDocument();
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
