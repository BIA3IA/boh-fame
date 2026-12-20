import { describe, expect, it } from "vitest";
import { captionLines, parseRecipeCaption, quantityFirst } from "./caption.ts";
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
      ["Per la farcitura", "limone", null, null],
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

// Synthetic captions in the shapes the owner reported (20/12/2026): line breaks lost,
// emojis or bullets as separators, English and Romanian recipes.
describe("parseRecipeCaption in other languages and shapes", () => {
  it.each([
    {
      name: "it, one line, emoji right after the headings instead of a colon",
      caption:
        "Pasta al pesto 🌿 Ingredienti 🛒 200 g pasta 🌿 50 g basilico 🧀 30 g parmigiano Procedimento 👩‍🍳 Frullate il basilico con il parmigiano. Condite la pasta. #pesto #fyp",
      language: "it",
      title: "Pasta al pesto",
      ingredients: ["200 g pasta", "50 g basilico", "30 g parmigiano"],
      steps: ["Frullate il basilico con il parmigiano. Condite la pasta."],
    },
    {
      name: "it, one line, the list lost its line breaks",
      caption: "Pasta al pesto Ingredienti: 200 g pasta 50 g basilico 2 spicchi d'aglio 30 g parmigiano Procedimento: frullate e condite",
      language: "it",
      title: "Pasta al pesto",
      ingredients: ["200 g pasta", "50 g basilico", "2 spicchi d'aglio", "30 g parmigiano"],
      steps: ["frullate e condite"],
    },
    {
      name: "it, one line, bullets between items and steps",
      caption: "Torta veloce • Ingredienti: • 3 uova • 200 g farina • 100 g zucchero • Procedimento: • Montate le uova • Unite la farina",
      language: "it",
      title: "Torta veloce",
      ingredients: ["3 uova", "200 g farina", "100 g zucchero"],
      steps: ["Montate le uova", "Unite la farina"],
    },
    {
      name: "en, multi-line, units read into the app's words",
      caption: `Easy garlic pasta 🍝
Serves 2
Ingredients:
- 200g spaghetti
- 2 tbsp olive oil
- 3 cloves garlic
- a pinch of chili flakes
- 4 oz parmesan
- 1/2 cup pasta water
- salt to taste
Method:
1. Boil the pasta
2. Fry the garlic
3. Toss together
#pasta #easyrecipe`,
      language: "en",
      title: "Easy garlic pasta",
      yieldRaw: "2 persone",
      ingredients: [
        "200g spaghetti",
        "2 cucchiai di olive oil",
        "3 spicchi di garlic",
        "1 pizzico di chili flakes",
        "113 g parmesan (4 oz)",
        "1/2 tazza di pasta water",
        "salt q.b.",
      ],
      steps: ["Boil the pasta", "Fry the garlic", "Toss together"],
    },
    {
      name: "en, one line with «Directions» and the total time",
      caption:
        "Easy garlic pasta 🍝 Ready in 15 minutes! Ingredients: 200g spaghetti, 2 tbsp olive oil, 3 cloves garlic, salt to taste. Directions: 1. Boil the pasta 2. Fry the garlic 3. Toss together #pasta #fyp",
      language: "en",
      title: "Easy garlic pasta",
      totalMinutes: 15,
      ingredients: ["200g spaghetti", "2 cucchiai di olive oil", "3 spicchi di garlic", "salt q.b."],
      steps: ["Boil the pasta", "Fry the garlic", "Toss together"],
    },
    {
      name: "en, servings in brackets, emojis between steps",
      caption: "Lemon chicken\nIngredients (for 2):\n2 chicken breasts\n1 cup rice\n1 lemon\nSteps:\n👉 Season the chicken 👉 Cook the rice 👉 Squeeze the lemon on top",
      language: "en",
      title: "Lemon chicken",
      yieldRaw: "2 persone",
      ingredients: ["2 chicken breasts", "1 tazza di rice", "1 lemon"],
      steps: ["Season the chicken", "Cook the rice", "Squeeze the lemon on top"],
    },
    {
      name: "ro, multi-line with «Mod de preparare»",
      caption: `Paste cu usturoi
Ingrediente pentru 2 persoane:
200 g paste
2 linguri ulei de măsline
3 căței de usturoi
o linguriță de sare
sare după gust
Mod de preparare:
1. Fierbeți pastele
2. Prăjiți usturoiul`,
      language: "ro",
      title: "Paste cu usturoi",
      yieldRaw: "2 persone",
      ingredients: ["200 g paste", "2 cucchiai di ulei de măsline", "3 spicchi di usturoi", "1 cucchiaino di sare", "sare q.b."],
      steps: ["Fierbeți pastele", "Prăjiți usturoiul"],
    },
    {
      name: "ro, one line",
      caption: "Clătite rapide 🥞 Ingrediente: 2 ouă, 250 ml lapte, 1 cană făină, un praf de sare. Mod de preparare: Amestecați totul. Coaceți în tigaie. #reteta",
      language: "ro",
      title: "Clătite rapide",
      ingredients: ["2 ouă", "250 ml lapte", "1 tazza di făină", "1 pizzico di sare"],
      steps: ["Amestecați totul. Coaceți în tigaie."],
    },
  ])("$name", ({ caption, language, title, ingredients, steps, yieldRaw, totalMinutes }) => {
    const r = parseRecipeCaption(caption);
    expect(r.language).toBe(language);
    expect(r.title).toBe(title);
    expect(r.ingredientLines).toEqual(ingredients);
    expect(r.steps.map((s) => s.text)).toEqual(steps);
    if (yieldRaw) expect(r.yieldRaw).toBe(yieldRaw);
    if (totalMinutes) expect(r.totalMinutes).toBe(totalMinutes);
    expect(r.recipeInVideo).toBe(false);
  });

  it.each([
    ["Full recipe in the video! 😍 #food #fyp", "en"],
    ["Ingredients in the comments 👇 #dinner #easyrecipe", "en"],
    ["Rețeta completă în video 😍 #mancare #reteta", "ro"],
    ["Ricetta completa nel video! 😍 Seguimi per altre idee #food #fyp", "it"],
  ])("«recipe in the video» in any language: %s", (caption, language) => {
    const r = parseRecipeCaption(caption);
    expect(r.recipeInVideo).toBe(true);
    expect(r.title).toBeNull();
    expect(r.ingredientLines).toEqual([]);
    expect(r.language).toBe(language);
  });

  it("does not take a lowercase word before an emoji, or «Serve …», for a heading", () => {
    const r = parseRecipeCaption("My favourite method 🔥 for crispy potatoes\nServe 🍽️ with yogurt");
    expect(r.hasIngredientHeading || r.hasStepHeading).toBe(false);
    expect(r.title).toBe("My favourite method for crispy potatoes");
    expect(r.ingredientLines).toEqual([]);
  });

  // Ordinary Italian captions that worked before the other languages came in (review of PR #97).
  it.each([
    ["Pasta fredda facile da preparare: ecco come la faccio io.\nIngredienti: 200 g pasta, 1 zucchina", "Pasta fredda facile da preparare: ecco come la faccio io", ["200 g pasta", "1 zucchina"]],
    ["Tre passaggi – e la cena è pronta", "Tre passaggi – e la cena è pronta", []],
    ["Il mio ingrediente: amore", "Il mio ingrediente: amore", []],
    ["Torta 🍫 Cioccolato e pere", "Torta Cioccolato e pere", []],
  ])("keeps an Italian caption whole: %s", (caption, title, ingredients) => {
    const r = parseRecipeCaption(caption);
    expect(r.title).toBe(title);
    expect(r.ingredientLines).toEqual(ingredients);
    if (!ingredients.length) expect(r.steps).toEqual([]);
  });

  it("splits steps written after a heading and an emoji on the same line", () => {
    const r = parseRecipeCaption("Gnocchi\nPreparazione 👇 Lessate le patate 🔥 Schiacciatele 🥄 Impastate con la farina");
    expect(r.steps.map((s) => s.text)).toEqual(["Lessate le patate", "Schiacciatele", "Impastate con la farina"]);
  });

  it("an Italian caption with a little English stays Italian", () => {
    expect(parseRecipeCaption("Pasta cremosa 🍝 the best comfort food for you! Ingredienti: 200 g pasta, 2 uova, sale q.b.").language).not.toBe("en");
  });

  it.each([
    ["1 teglia 24 cm", ["1 teglia 24 cm"]],
    ["1 lattina 400 g pomodori", ["1 lattina 400 g pomodori"]],
    ["2 uova sbattute con 3 cucchiai di latte", ["2 uova sbattute con 3 cucchiai di latte"]],
  ])("does not split one item in two: %s", (line, expected) => {
    expect(parseRecipeCaption(`Torta\nIngredienti:\n${line}`).ingredientLines).toEqual(expected);
  });

  it("does not split a list on numbers that belong to the name", () => {
    const r = parseRecipeCaption("Pane\nIngredienti:\n500 g farina tipo 00 e 1 bustina di lievito\n300 ml acqua a 30 gradi");
    expect(r.ingredientLines).toEqual(["500 g farina tipo 00 e 1 bustina di lievito", "300 ml acqua a 30 gradi"]);
  });
});

describe("captionLines", () => {
  it("cuts a one-line caption into lines and drops emojis, headings and hashtag runs", () => {
    expect(
      captionLines("Pasta al pesto 🌿 Ingredienti 🛒 200 g pasta 🌿 50 g basilico Procedimento 👩‍🍳 Frullate il basilico. Condite la pasta. #pesto #fyp"),
    ).toEqual(["Pasta al pesto", "200 g pasta 50 g basilico", "Frullate il basilico. Condite la pasta."]);
  });

  it("keeps every line of a caption it cannot read, in order and untranslated", () => {
    expect(captionLines("Easy pasta\nServes 2\nIngredients (for 2):\n- 2 tbsp olive oil\n1. Boil the pasta\n#pasta")).toEqual([
      "Easy pasta",
      "Serves 2",
      "2 tbsp olive oil",
      "1. Boil the pasta",
    ]);
    expect(captionLines(null)).toEqual([]);
    expect(captionLines("#solo #hashtag")).toEqual([]);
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
