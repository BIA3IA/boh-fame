import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { tagHintsOf } from "./DraftReviewPage.tsx";
import { type RecipeTags, type TagHints, TagPicker } from "./TagPicker.tsx";

function Harness({ initial, hints }: { initial: RecipeTags; hints?: TagHints }) {
  const [value, setValue] = useState(initial);
  return <TagPicker value={value} onChange={setValue} hints={hints} />;
}

const none: RecipeTags = { difficulty: "unknown", categories: [], occasions: [], attributes: [] };
const section = (name: string) => screen.getByText(name, { selector: "summary span" }).closest("details")!;

describe("the tag picker", () => {
  it("groups the tags in sections that open and close; a section with a choice starts open, with its count", async () => {
    render(<Harness initial={{ ...none, categories: ["primi"], difficulty: "easy" }} />);
    expect(section("Categoria")).toHaveAttribute("open");
    expect(section("Categoria").querySelector("summary")).toHaveTextContent("1 scelto");
    expect(section("Difficoltà")).toHaveAttribute("open");
    expect(section("Occasione")).not.toHaveAttribute("open");
    expect(section("Caratteristiche")).not.toHaveAttribute("open");
    await userEvent.click(screen.getByText("Occasione", { selector: "summary span" }));
    expect(section("Occasione")).toHaveAttribute("open");
  });

  it("says that pressing the chosen difficulty again leaves it «Non indicata»", async () => {
    render(<Harness initial={{ ...none, difficulty: "easy" }} />);
    expect(screen.getByText("Premi di nuovo quella scelta per tornare a «Non indicata».")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Facile" }));
    expect(screen.getByRole("button", { name: "Facile" })).toHaveAttribute("aria-pressed", "false");
  });

  it("shows what the import guessed only while the guess is still the value", async () => {
    const hints = tagHintsOf({
      resolutions: {
        categories: { original: "Torta di mele", method: "category-from-title", status: "inferred" },
        difficulty: { original: null, method: "difficulty-from-time-and-steps", status: "inferred" },
      },
      recipe: { categories: ["dolci"], difficulty: "easy" },
    });
    render(<Harness initial={{ ...none, categories: ["dolci"], difficulty: "easy" }} hints={hints} />);
    expect(screen.getByText(/Dedotta dal titolo/)).toBeInTheDocument();
    expect(screen.getByText(/Stimata dai tempi/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Colazioni e merende" }));
    expect(screen.queryByText(/Dedotta dal titolo/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Media" }));
    expect(screen.queryByText(/Stimata dai tempi/)).toBeNull();
    // Back to the guess, the hint is back.
    await userEvent.click(screen.getByRole("button", { name: "Facile" }));
    expect(screen.getByText(/Stimata dai tempi/)).toBeInTheDocument();
  });
});
