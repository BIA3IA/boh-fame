import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Phrase } from "./Logo.tsx";

describe("Phrase (the owner's phrases, issue #35)", () => {
  it("keeps the whole text as the accessible name, in one piece inside a flex button", () => {
    render(
      <button type="button">
        <Phrase text="Non lo so, sorprendimi" />
      </button>,
    );
    const button = screen.getByRole("button", { name: "Non lo so, sorprendimi" });
    // One child: a flex gap would otherwise split «so» from its comma.
    expect(button.children).toHaveLength(1);
    expect(screen.getByText("Non lo so")).not.toHaveAttribute("lang");
  });

  it("marks the English phrases so screen readers say them in English", () => {
    render(<Phrase text="I mean, dicci tu." />);
    expect(screen.getByText("I mean")).toHaveAttribute("lang", "en");
  });

  it("leaves any other text alone", () => {
    const { container } = render(<Phrase text="Sorprendimi" />);
    expect(container.innerHTML).toBe("Sorprendimi");
  });
});
