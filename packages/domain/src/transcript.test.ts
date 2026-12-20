import type { DraftRecipeInput } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { parseIngredientsText } from "./recipe-text.ts";
import { cleanTranscript, mergeTranscript, parseTranscript, transcriptPreview } from "./transcript.ts";

// Every transcript below is synthetic, written for these tests: the shape of what
// whisper.cpp `small` writes for a recipe said in a short video (docs/algoritmi/import.md §8).

const SPOKEN = `Ciao a tutti, oggi facciamo una pasta con zucchine e limone per due persone, pronta in 20 minuti.
Per questa ricetta vi servono 180 grammi di spaghetti, 2 zucchine medie, uno spicchio d'aglio, la scorza di mezzo limone, 40 grammi di parmigiano grattugiato, olio extravergine, sale e pepe quanto basta.
Tagliate le zucchine a rondelle sottili.
Fatele saltare in padella con l'olio e l'aglio per 8-10 minuti.
Togliete l'aglio e aggiungete la scorza di limone.
Un consiglio: se non avete il parmigiano va bene anche il pecorino.
Scolate la pasta al dente e mantecate con il parmigiano.
Se vi è piaciuta seguitemi per altre ricette.`;

const EMPTY: DraftRecipeInput = {
  title: "Ricetta di @cuoca",
  description: null,
  yield: { raw: null, kind: "unknown", value: null },
  times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
  difficulty: "unknown",
  categories: [],
  occasions: [],
  attributes: [],
  ingredients: [],
  steps: [],
};

const lines = (...l: string[]) => parseIngredientsText(l).map((x) => ({ ...x, ingredientId: null }));

describe("cleanTranscript", () => {
  it("drops bracketed noise and the made-up subtitle credits", () => {
    const raw = "[Musica]\n Oggi facciamo i biscotti. \n(musica)\n♪ ♪\nSottotitoli creati dalla comunità Amara.org\nSottotitoli e revisione a cura di QTSS\n";
    expect(cleanTranscript(raw)).toBe("Oggi facciamo i biscotti.");
  });

  it("is empty for a video with only music", () => {
    expect(cleanTranscript("[Musica]\n[Musica]\n")).toBe("");
  });

  it("caps very long text", () => {
    expect(cleanTranscript("parola ".repeat(10_000)).length).toBeLessThanOrEqual(20_000);
  });
});

describe("transcriptPreview", () => {
  it("cuts at a word with an ellipsis", () => {
    const p = transcriptPreview(SPOKEN.replace(/\n/g, " "), 60);
    expect(p.endsWith("…")).toBe(true);
    expect(p.length).toBeLessThanOrEqual(61);
    expect(p).toMatch(/^Ciao a tutti, oggi facciamo/);
  });
});

describe("parseTranscript", () => {
  it("reads list, servings, total time, steps and tips", () => {
    const r = parseTranscript(cleanTranscript(SPOKEN));
    expect(r.yieldRaw).toBe("2 persone");
    expect(r.totalMinutes).toBe(20);
    expect(r.ingredientLines).toEqual([
      "180 grammi di spaghetti",
      "2 zucchine medie",
      "uno spicchio d'aglio",
      "la scorza di mezzo limone",
      "40 grammi di parmigiano grattugiato",
      "olio extravergine",
      "sale q.b.",
      "pepe quanto basta",
    ]);
    expect(r.steps).toEqual([
      "Tagliate le zucchine a rondelle sottili.",
      "Fatele saltare in padella con l'olio e l'aglio per 8-10 minuti.",
      "Togliete l'aglio e aggiungete la scorza di limone.",
      "Scolate la pasta al dente e mantecate con il parmigiano.",
    ]);
    expect(r.tips).toEqual(["Un consiglio: se non avete il parmigiano va bene anche il pecorino."]);
  });

  it("reads every ingredient line with the right amount, and invents none", () => {
    const parsed = parseIngredientsText(parseTranscript(SPOKEN).ingredientLines);
    const amounts = parsed.map((l) => [l.name, l.quantityKind, l.quantityMin, l.unit ?? l.unitText]);
    expect(amounts).toEqual([
      ["spaghetti", "exact", "180", "g"],
      ["zucchine medie", "exact", "2", "piece"],
      ["aglio", "exact", "1", "spicchio"],
      ["limone", "exact", "0.5", "piece"],
      ["parmigiano grattugiato", "exact", "40", "g"],
      ["olio extravergine", "unspecified", null, null],
      ["sale", "to_taste", null, null],
      ["pepe", "to_taste", null, null],
    ]);
  });

  it("takes the total time only from a sentence about the whole recipe", () => {
    expect(parseTranscript("Vi servono 2 uova. Cuocete per 20 minuti.").totalMinutes).toBeNull();
    expect(parseTranscript("Si prepara in mezz'ora. Vi servono 2 uova.").totalMinutes).toBe(30);
    expect(parseTranscript("Pronti in dieci minuti! Ci servono 2 uova.").totalMinutes).toBe(10);
  });

  it("does not repeat «pronta in 20 minuti» as a step", () => {
    const p = parseTranscript("Vi servono 160 g di spaghetti e 1 limone. Cuocete gli spaghetti. Ed è pronta in 20 minuti. Servite per 2 persone con il limone grattugiato.");
    expect(p.totalMinutes).toBe(20);
    expect(p.steps).toEqual(["Cuocete gli spaghetti.", "Servite per 2 persone con il limone grattugiato."]);
  });

  it("finds the list in the next sentence after «ecco cosa vi serve»", () => {
    const r = parseTranscript("Ecco cosa vi serve. 3 uova, 100 grammi di zucchero e un pizzico di sale. Montate le uova con lo zucchero.");
    expect(r.ingredientLines).toEqual(["3 uova", "100 grammi di zucchero", "sale q.b."]);
    expect(r.steps).toEqual(["Montate le uova con lo zucchero."]);
  });

  it("writes number words in front of a unit as digits, never other numbers", () => {
    const r = parseTranscript("Ci servono duecento grammi di farina, un po' di parmigiano e due uova.");
    expect(r.ingredientLines).toEqual(["200 grammi di farina", "parmigiano q.b.", "due uova"]);
    const parsed = parseIngredientsText(r.ingredientLines);
    expect(parsed[1]).toMatchObject({ quantityKind: "to_taste", quantityMin: null });
  });

  it("keeps «e mezzo» inside one item", () => {
    expect(parseTranscript("Vi servono 1 chilo e mezzo di patate e 2 uova.").ingredientLines).toEqual(["1 chilo e mezzo di patate", "2 uova"]);
  });

  it("has no ingredients and no steps when nobody lists them", () => {
    const r = parseTranscript("Oggi vi faccio vedere la mia cucina. Bellissima vero? Seguitemi.");
    expect(r.ingredientLines).toEqual([]);
    expect(r.steps).toEqual([]);
    expect(r.yieldRaw).toBeNull();
  });

  it("drops greetings and closers, also at the end", () => {
    const r = parseTranscript("Vi servono 2 uova. Sbattetele. Alla prossima! Iscrivetevi al canale. Buon appetito.");
    expect(r.steps).toEqual(["Sbattetele."]);
  });
});

describe("mergeTranscript", () => {
  const heard = parseTranscript(SPOKEN);

  it("fills an empty draft from the words heard, and says numbers were used", () => {
    const m = mergeTranscript(EMPTY, heard);
    expect(m.filled).toEqual(["yield", "times", "ingredients", "steps", "description"]);
    expect(m.recipe.yield).toMatchObject({ kind: "servings", value: "2" });
    expect(m.recipe.times.totalMinutes).toBe(20);
    expect(m.recipe.ingredients.map((l) => l.rawText)).toContain("180 grammi di spaghetti");
    expect(m.recipe.ingredients.every((l) => l.ingredientId === null)).toBe(true);
    expect(m.recipe.steps).toHaveLength(4);
    expect(m.recipe.description).toMatch(/^Un consiglio/);
    expect(m.recipe.title).toBe(EMPTY.title);
    expect(m.numbersUsed).toBe(true);
    expect(m.missing).toEqual([]);
  });

  it("keeps every field the caption has; heard extras are proposals and different amounts are shown", () => {
    const caption: DraftRecipeInput = {
      ...EMPTY,
      title: "Pasta zucchine e limone",
      description: "La mia versione.",
      yield: { raw: "4 persone", kind: "servings", value: "4" },
      times: { ...EMPTY.times, totalMinutes: 25 },
      ingredients: lines("200 g di spaghetti", "2 zucchine", "40 g di parmigiano"),
      steps: [{ section: null, text: "Fai tutto.", timerSeconds: null }],
    };
    const m = mergeTranscript(caption, heard);
    expect(m.filled).toEqual([]);
    expect(m.recipe).toEqual(caption);
    expect(m.numbersUsed).toBe(false);
    expect(m.conflicts).toEqual([{ name: "spaghetti", caption: "200 g di spaghetti", heard: "180 grammi di spaghetti" }]);
    expect(m.missing).toEqual(["uno spicchio d'aglio", "la scorza di mezzo limone", "olio extravergine", "sale q.b.", "pepe quanto basta"]);
  });

  it("uses the heard list when the caption has fewer than 2 ingredients, keeping the one it has", () => {
    // Not the lemon: «la scorza di mezzo limone» is heard, and since step 6 its name is «limone» (a part, §5.4).
    const m = mergeTranscript({ ...EMPTY, ingredients: lines("1 mazzetto di menta") }, heard);
    expect(m.filled).toContain("ingredients");
    expect(m.recipe.ingredients[0]!.rawText).toBe("1 mazzetto di menta");
    expect(m.recipe.ingredients).toHaveLength(9);
  });

  it("does not duplicate the caption's single ingredient when it was also heard", () => {
    const m = mergeTranscript({ ...EMPTY, ingredients: lines("200 g di spaghetti") }, heard);
    expect(m.recipe.ingredients.map((l) => l.name)).toEqual(heard.ingredientLines.map((l) => parseIngredientsText([l])[0]!.name));
  });

  it("asks for a check when a heard number is only one tap away («Forse manca») or went into the tips", () => {
    const caption: DraftRecipeInput = { ...EMPTY, title: "Torta", ingredients: lines("2 uova", "100 g di zucchero"), steps: [{ section: null, text: "Mescola.", timerSeconds: null }] };
    const m = mergeTranscript(caption, parseTranscript("Vi servono 2 uova, 200 g di farina e 100 g di zucchero. Mescolate bene."));
    expect(m.missing).toEqual(["200 g di farina"]);
    expect(m.numbersUsed).toBe(true);
    const tip = mergeTranscript({ ...caption, ingredients: lines("2 uova", "200 g di farina", "100 g di zucchero") }, parseTranscript("Un consiglio: infornate a 180 gradi."));
    expect(tip.filled).toEqual(["description"]);
    expect(tip.numbersUsed).toBe(true);
  });

  it("changes nothing when nothing was understood", () => {
    const m = mergeTranscript(EMPTY, parseTranscript("Musica e basta."));
    expect(m.filled).toEqual([]);
    expect(m.recipe).toEqual(EMPTY);
    expect(m.numbersUsed).toBe(false);
  });
});
