import { describe, expect, it } from "vitest";
import { ingredientsToText, parseIngredientsText, parseStepsText, stepsToText } from "./recipe-text.ts";

const TEXT = `200 g di spaghetti
Per il condimento:
2 spicchi d'aglio
200 ml di latte
oppure 200 ml di bevanda di soia
sale q.b.
50 g di pinoli (facoltativo)`;

describe("parseIngredientsText", () => {
  it("reads sections, alternatives, q.b. and optional lines", () => {
    const lines = parseIngredientsText(TEXT);
    expect(lines.map((l) => [l.section, l.name, l.alternativeGroup, l.optional, l.scaling])).toEqual([
      [null, "spaghetti", null, false, "linear"],
      ["Per il condimento", "aglio", null, false, "linear"],
      ["Per il condimento", "latte", "a1", false, "linear"],
      ["Per il condimento", "bevanda di soia", "a1", false, "linear"],
      ["Per il condimento", "sale", null, false, "to_taste"],
      ["Per il condimento", "pinoli", null, true, "linear"],
    ]);
  });

  it("round-trips through the editable text", () => {
    const lines = parseIngredientsText(TEXT);
    expect(parseIngredientsText(ingredientsToText(lines))).toEqual(lines);
  });

  it("accepts per-line scaling overrides", () => {
    const [l] = parseIngredientsText([{ text: "1 foglia di alloro", scaling: "fixed" }]);
    expect(l?.scaling).toBe("fixed");
  });
});

describe("parseStepsText", () => {
  it("splits steps, keeps sections and drops numbering", () => {
    const steps = parseStepsText("Impasto:\n1. Mescolate.\n\n2) Fate riposare.\nCottura:\nInfornate a 180 °C.");
    expect(steps).toEqual([
      { section: "Impasto", text: "Mescolate.", timerSeconds: null },
      { section: "Impasto", text: "Fate riposare.", timerSeconds: null },
      { section: "Cottura", text: "Infornate a 180 °C.", timerSeconds: null },
    ]);
    expect(parseStepsText(stepsToText(steps))).toEqual(steps);
  });
});
