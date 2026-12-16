import { describe, expect, it } from "vitest";
import { parseRecipeCaption, quantityFirst } from "./caption.ts";
import { parseIngredientsText } from "./recipe-text.ts";

// Every caption below is synthetic, written for these tests.

describe("parseRecipeCaption", () => {
  it("reads a tidy multi-line caption with emoji bullets, servings, numbered steps and hashtags", () => {
    const caption = `Pasta cremosa alle zucchine 🍝✨
Pronta in 20 minuti!

🛒 Ingredienti per 2 persone:
🍝 180 g di spaghetti
🥒 2 zucchine
🧀 40 g di pecorino
🌿 menta q.b.

👩‍🍳 Procedimento:
1. Tagliate le zucchine a rondelle.
2. Saltatele in padella con un filo d'olio.
3. Mantecate la pasta con le zucchine e il pecorino.

#pasta #ricettefacili #zucchine @amica_cuoca`;
    const r = parseRecipeCaption(caption);
    expect(r.title).toBe("Pasta cremosa alle zucchine");
    expect(r.yieldRaw).toBe("2 persone");
    expect(r.totalMinutes).toBe(20);
    expect(r.ingredientLines).toEqual(["180 g di spaghetti", "2 zucchine", "40 g di pecorino", "menta q.b."]);
    expect(r.steps.map((s) => s.text)).toEqual([
      "Tagliate le zucchine a rondelle.",
      "Saltatele in padella con un filo d'olio.",
      "Mantecate la pasta con le zucchine e il pecorino.",
    ]);
    expect(r.hashtags).toEqual(["pasta", "ricettefacili", "zucchine"]);
    expect(r.hasIngredientHeading && r.hasStepHeading).toBe(true);
    expect(r.recipeInVideo).toBe(false);
  });

  it("splits a caption written on a single line", () => {
    const r = parseRecipeCaption(
      "Spaghetti aglio olio e peperoncino 🌶️ Ingredienti per 4 persone: 320g spaghetti, 2 spicchi d'aglio, olio evo q.b., 1 peperoncino. Procedimento: 1. Cuocete la pasta 2. Scaldate l'olio con aglio e peperoncino 3. Saltate la pasta in padella #pasta #fyp",
    );
    expect(r.title).toBe("Spaghetti aglio olio e peperoncino");
    expect(r.yieldRaw).toBe("4 persone");
    expect(r.ingredientLines).toEqual(["320g spaghetti", "2 spicchi d'aglio", "olio evo q.b.", "1 peperoncino"]);
    expect(r.steps.map((s) => s.text)).toEqual(["Cuocete la pasta", "Scaldate l'olio con aglio e peperoncino", "Saltate la pasta in padella"]);
  });

  it("handles keycap step numbers and emojis used as separators on one line", () => {
    const r = parseRecipeCaption(`CARBONARA VELOCE
Ingredienti: 🥚 3 uova 🧀 50g pecorino 🥓 100g guanciale 🍝 200 g rigatoni
1️⃣ Rosolate il guanciale 2️⃣ Sbattete le uova con il pecorino 3️⃣ Unite tutto fuori dal fuoco`);
    expect(r.title).toBe("Carbonara veloce");
    expect(r.ingredientLines).toEqual(["3 uova", "50g pecorino", "100g guanciale", "200 g rigatoni"]);
    expect(r.steps.map((s) => s.text)).toEqual(["Rosolate il guanciale", "Sbattete le uova con il pecorino", "Unite tutto fuori dal fuoco"]);
  });

  it("says when the recipe is only in the video and finds no ingredients", () => {
    const r = parseRecipeCaption("Ricetta completa nel video! 😍 Seguimi per altre idee #food #fyp #perte");
    expect(r.recipeInVideo).toBe(true);
    expect(r.ingredientLines).toEqual([]);
    expect(r.steps).toEqual([]);
    // A call to action is not a title: the draft falls back to "Ricetta di @autore".
    expect(r.title).toBeNull();
  });

  it("returns nothing from an empty caption or one made only of hashtags", () => {
    for (const c of ["", "   ", null, "#cucina #ricette @qualcuno", "🍝🍝🍝"]) {
      const r = parseRecipeCaption(c);
      expect(r.title).toBeNull();
      expect(r.ingredientLines).toEqual([]);
      expect(r.steps).toEqual([]);
    }
  });

  it("puts quantities written after the name first, and keeps subsections", () => {
    const r = parseRecipeCaption(`Crostata morbida
Ingredienti
Per la frolla:
- Farina 00: 250 g
- Zucchero 100g
- Burro 120 gr
- Uova: 2
Per la farcitura:
- Marmellata di albicocche 300 g
- scorza di limone q.b.
Preparazione
Impastate farina, zucchero e burro. Aggiungete le uova e fate riposare.
Stendete, farcite e cuocete a 180° per 35 minuti.`);
    expect(r.ingredientLines).toEqual([
      "Per la frolla:",
      "250 g farina 00",
      "100 g zucchero",
      "120 gr burro",
      "2 uova",
      "Per la farcitura:",
      "300 g marmellata di albicocche",
      "scorza di limone q.b.",
    ]);
    expect(r.steps.map((s) => s.text)).toEqual([
      "Impastate farina, zucchero e burro. Aggiungete le uova e fate riposare.",
      "Stendete, farcite e cuocete a 180° per 35 minuti.",
    ]);
    // The lines go straight into the form's reader.
    const parsed = parseIngredientsText(r.ingredientLines);
    expect(parsed.map((l) => [l.section, l.name, l.quantityMin, l.unit])).toEqual([
      ["Per la frolla", "farina 00", "250", "g"],
      ["Per la frolla", "zucchero", "100", "g"],
      ["Per la frolla", "burro", "120", "g"],
      ["Per la frolla", "uova", "2", "piece"],
      ["Per la farcitura", "marmellata di albicocche", "300", "g"],
      ["Per la farcitura", "scorza di limone", null, null],
    ]);
  });

  it("takes 'in N minuti' in the title as the total time, but not in the method", () => {
    expect(parseRecipeCaption("Pasta al limone in 15 minuti\nIngredienti: 160 g di spaghetti, 1 limone").totalMinutes).toBe(15);
    expect(parseRecipeCaption("Risotto\nProcedimento: tostate il riso e cuocetelo in 18 minuti.").totalMinutes).toBeNull();
  });

  it("reads preparation and cooking times without taking them as ingredients", () => {
    const r = parseRecipeCaption(`Frittata al forno
⏱ 25 min
Preparazione: 10 minuti
Cottura: 15 min
Ingredienti: 6 uova, 1 zucchina, sale q.b.`);
    expect(r.totalMinutes).toBe(25);
    expect(r.prepMinutes).toBe(10);
    expect(r.cookMinutes).toBe(15);
    expect(r.ingredientLines).toEqual(["6 uova", "1 zucchina", "sale q.b."]);
  });

  it("without headings, keeps only a list that clearly looks like one", () => {
    const list = parseRecipeCaption(`Insalata estiva veloce
200 g di ceci
1 cetriolo
10 pomodorini
olio q.b.
Mescolate tutto e servite fresco.`);
    expect(list.title).toBe("Insalata estiva veloce");
    expect(list.ingredientLines).toEqual(["200 g di ceci", "1 cetriolo", "10 pomodorini", "olio q.b."]);

    const prose = parseRecipeCaption("Oggi la mia nonna mi ha insegnato 2 trucchi per una pasta perfetta, provateli!");
    expect(prose.ingredientLines).toEqual([]);
    expect(prose.steps).toEqual([]);
  });

  it("drops trailing mentions and keeps inline hashtag words", () => {
    const r = parseRecipeCaption("La mia #carbonara della domenica, idea di @mamma_in_cucina, buonissima #pasta #roma @amica");
    expect(r.title).toBe("La mia carbonara della domenica, idea di @mamma_in_cucina, buonissima");
    expect(r.hashtags).toEqual(["carbonara", "pasta", "roma"]);
  });

  it("does not mistake 'la preparazione è semplice' for a heading", () => {
    const r = parseRecipeCaption(`Torta di mele
La preparazione è semplicissima e veloce
Ingredienti: 3 mele, 200 g farina, 2 uova`);
    expect(r.hasStepHeading).toBe(false);
    expect(r.ingredientLines).toEqual(["3 mele", "200 g farina", "2 uova"]);
  });

  it("splits a long unnumbered method paragraph into sentences", () => {
    const r = parseRecipeCaption(`Procedimento: Lessate le patate in acqua salata per circa venti minuti finché sono morbide. Schiacciatele ancora calde e lasciatele intiepidire bene. Aggiungete farina e uovo e impastate velocemente senza lavorare troppo. Formate i gnocchi e cuoceteli in acqua bollente finché salgono a galla.`);
    expect(r.steps).toHaveLength(4);
    expect(r.steps[0]!.text).toMatch(/^Lessate le patate/);
  });
});

describe("quantityFirst", () => {
  it.each([
    ["Farina 00: 250 g", "250 g farina 00"],
    ["Latte 200ml", "200 ml latte"],
    ["Uova - 3", "3 uova"],
    ["Zucchero 80-100 g", "80-100 g zucchero"],
    ["200 g di farina", "200 g di farina"],
    ["sale q.b.", "sale q.b."],
  ])("%s → %s", (input, expected) => {
    expect(quantityFirst(input)).toBe(expected);
  });
});
