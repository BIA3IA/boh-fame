import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { json, renderUi, stubApi } from "../../test-utils.tsx";
import { tagHintsOf } from "./DraftReviewPage.tsx";
import { EMPTY } from "./formState.ts";
import { RecipeForm } from "./RecipeFormPage.tsx";
import { type RecipeTags, TagPicker } from "./TagPicker.tsx";

afterEach(() => vi.unstubAllGlobals());

function Harness({ initial }: { initial: RecipeTags }) {
  const [value, setValue] = useState(initial);
  return <TagPicker value={value} onChange={setValue} />;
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

  it("marks the category «obbligatoria» and keeps it open only where it is required (imports)", () => {
    const { unmount } = render(<Harness initial={none} />);
    expect(section("Categoria")).not.toHaveAttribute("open");
    expect(screen.queryByText("obbligatoria")).toBeNull();
    unmount();
    render(<TagPicker value={none} onChange={() => {}} category={{ required: true, error: null, attention: 0 }} />);
    expect(section("Categoria")).toHaveAttribute("open");
    expect(section("Categoria").querySelector("summary")).toHaveTextContent("Categoriaobbligatoria");
    expect(screen.getByText("Serve per salvarla: scegline una.")).toBeInTheDocument();
    // Read with the chips too, not only in the summary.
    expect(screen.getByRole("group", { name: "Categoria, obbligatoria" })).toBeInTheDocument();
  });

  it("says plainly what is missing, and opens the section again when asked", async () => {
    const { rerender } = render(<TagPicker value={none} onChange={() => {}} category={{ required: true, error: null, attention: 0 }} />);
    await userEvent.click(screen.getByText("Categoria", { selector: "summary span" }));
    expect(section("Categoria")).not.toHaveAttribute("open");
    rerender(<TagPicker value={none} onChange={() => {}} category={{ required: true, error: "Scegli una categoria.", attention: 1 }} />);
    expect(section("Categoria")).toHaveAttribute("open");
    expect(screen.getByRole("alert")).toHaveTextContent("Scegli una categoria.");
    expect(screen.getByRole("group", { name: "Categoria, obbligatoria" })).toHaveAccessibleDescription("Scegli una categoria.");
  });

  it("says that pressing the chosen difficulty again leaves it «Non indicata»", async () => {
    render(<Harness initial={{ ...none, difficulty: "easy" }} />);
    expect(screen.getByText("Premi di nuovo quella scelta per tornare a «Non indicata».")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Facile" }));
    expect(screen.getByRole("button", { name: "Facile" })).toHaveAttribute("aria-pressed", "false");
  });

  it("the form shows what the import guessed only while the guess is still the value", async () => {
    const hints = tagHintsOf({
      resolutions: {
        categories: { original: "Torta di mele", method: "category-from-title", status: "inferred" },
        difficulty: { original: null, method: "difficulty-from-time-and-steps", status: "inferred" },
      },
      recipe: { categories: ["dolci"], difficulty: "easy" },
    });
    stubApi({ "POST /ingredients/resolve": () => json({ items: [] }) });
    renderUi(<RecipeForm initial={{ ...EMPTY, categories: ["dolci"], difficulty: "easy" }} tagHints={hints} submitLabel="Salva" onSave={async () => ({ id: "x", slug: "x" })} />);
    // Closed, the details still say that the difficulty is a guess.
    expect(screen.getByText("Facile (stimata)")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Altri dettagli"));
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
