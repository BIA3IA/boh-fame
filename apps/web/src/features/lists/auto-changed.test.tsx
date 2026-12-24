import { describe, expect, it } from "vitest";
import { autoChangeText } from "./PantryChanged.tsx";

/** «La lista si ricalcola da sola» (docs/decisions.md): what it did, in one line. */
describe("autoChangeText", () => {
  const at = "2026-12-24T17:40:00Z";
  it("counts what moved, with the time of Rome", () => {
    expect(autoChangeText({ added: 2, changed: 1, removed: 0, more: 1, recipes: false }, at)).toBe(
      "Lista aggiornata da sola alle 18:40: 2 righe nuove, 1 cambiata, 1 già presa va integrata.",
    );
  });
  it("says the recipes moved when no row did", () => {
    expect(autoChangeText({ added: 0, changed: 0, removed: 0, more: 0, recipes: true }, at)).toBe("Lista aggiornata da sola alle 18:40: ricette alla versione di adesso.");
  });
});
