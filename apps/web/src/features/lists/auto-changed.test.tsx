import type { AutoChange, ShoppingList } from "@boh/contracts";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AutoChanged, autoChangeLines } from "./PantryChanged.tsx";

/** «La lista si ricalcola da sola» (docs/decisions.md): one quiet line, and what it did for who asks. */
const at = "2026-12-24T17:40:00Z";
const change = (over: Partial<AutoChange> = {}): AutoChange => ({ added: 0, changed: 0, removed: 0, more: 0, recipes: false, ...over });
const list = (c: AutoChange) => ({ status: "active", autoChange: { at, change: c } }) as unknown as ShoppingList;

describe("autoChangeLines", () => {
  it("counts what moved, with the names when the server says them", () => {
    expect(autoChangeLines(change({ added: 2, changed: 1, more: 1, names: { added: ["zucca", "ceci"], changed: ["riso"], removed: [], more: ["latte"] } }))).toEqual([
      "2 righe nuove: Zucca, Ceci",
      "1 riga cambiata: Riso",
      "1 riga già presa va integrata: Latte",
    ]);
    expect(autoChangeLines(change({ removed: 3 }))).toEqual(["3 righe tolte"]);
  });
  it("says the recipes moved when no row did", () => {
    expect(autoChangeLines(change({ recipes: true }))).toEqual(["Le ricette sono alla versione di adesso: nessuna riga è cambiata."]);
  });
});

describe("AutoChanged", () => {
  it("is one line with the time of Rome; pressed, it says what changed", async () => {
    const user = userEvent.setup();
    render(<AutoChanged list={list(change({ added: 1, names: { added: ["zucca"], changed: [], removed: [], more: [] } }))} now={Date.parse(at) + 60_000} />);
    const line = screen.getByRole("button", { name: "Aggiornata da sola alle 18:40" });
    expect(screen.queryByRole("list")).toBeNull();
    await user.click(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listitem")).toHaveTextContent("1 riga nuova: Zucca");
  });
  it("half a day later the list is simply the list", () => {
    render(<AutoChanged list={list(change({ added: 1 }))} now={Date.parse(at) + 13 * 3_600_000} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
