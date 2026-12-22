import { describe, expect, it } from "vitest";
import { stripStepPhotoMarkers } from "./step-markers.ts";

// The risotto the owner saw on 19/12/2026, as it was imported.
const risotto = [
  "Per preparare il risotto al pomodoro come prima cosa realizzate il brodo vegetale e tenetelo in caldo. Sbucciate e tritate finemente la cipolla 1 . Trasferitela in una pentola capiente con un filo d'olio 2 e lasciatela appassire per circa 5 minuti a fiamma moderata. Aggiungete un mestolino di brodo caldo per evitare che si bruci 3 .",
  "Quando la cipolla sarà ammorbidita, versate il riso 4 e alzate leggermente il fuoco. Tostate il riso per circa 3 minuti mescolando spesso, poi aggiungete la passata di pomodoro 5 . Mescolate ancora e versate tutto il brodo caldo 6 .",
  "Unite le foglie di basilico 7 e mescolate 8 . Regolate di sale 9 e cuocete fino a portare il riso a cottura, mescolando di tanto in tanto per non farlo attaccare; ci vorranno circa 15 minuti. Se dovesse essere necessario potete aggiungere altro brodo al bisogno, o dell'acqua calda.",
  "Quando il riso è cotto, spegnete il fuoco. Aggiungete il burro a pezzetti freddo di frigo 10 e il Grana Padano grattugiato 11 . Mescolate bene per amalgamare 12 .",
  "Una volta che il risotto sarà ben mantecato 13 , impiattate e guarnite con foglioline di basilico 14 . Il vostro risotto al pomodoro è pronto per essere servito 15 !",
];

describe("stripStepPhotoMarkers", () => {
  it("takes the photo numbers out of the risotto and keeps the real ones", () => {
    expect(stripStepPhotoMarkers(risotto)).toEqual([
      "Per preparare il risotto al pomodoro come prima cosa realizzate il brodo vegetale e tenetelo in caldo. Sbucciate e tritate finemente la cipolla. Trasferitela in una pentola capiente con un filo d'olio e lasciatela appassire per circa 5 minuti a fiamma moderata. Aggiungete un mestolino di brodo caldo per evitare che si bruci.",
      "Quando la cipolla sarà ammorbidita, versate il riso e alzate leggermente il fuoco. Tostate il riso per circa 3 minuti mescolando spesso, poi aggiungete la passata di pomodoro. Mescolate ancora e versate tutto il brodo caldo.",
      "Unite le foglie di basilico e mescolate. Regolate di sale e cuocete fino a portare il riso a cottura, mescolando di tanto in tanto per non farlo attaccare; ci vorranno circa 15 minuti. Se dovesse essere necessario potete aggiungere altro brodo al bisogno, o dell'acqua calda.",
      "Quando il riso è cotto, spegnete il fuoco. Aggiungete il burro a pezzetti freddo di frigo e il Grana Padano grattugiato. Mescolate bene per amalgamare.",
      "Una volta che il risotto sarà ben mantecato, impiattate e guarnite con foglioline di basilico. Il vostro risotto al pomodoro è pronto per essere servito!",
    ]);
  });

  it("is idempotent", () => {
    const once = stripStepPhotoMarkers(risotto);
    expect(stripStepPhotoMarkers(once)).toEqual(once);
  });

  it("leaves quantities alone", () => {
    const steps = [
      "Sbattete 2 uova con 100 g di zucchero.",
      "Cuocete in forno a 180 gradi per 25 minuti, poi lasciate riposare 1 ora.",
      "Tagliate la torta in 8 fette e servite.",
    ];
    expect(stripStepPhotoMarkers(steps)).toEqual(steps);
  });

  // The shapes the first rule (19/12/2026) left in the recipes, one invented sentence each.
  it.each([
    ["a single one", ["Tritate la cipolla 6 ."], ["Tritate la cipolla."]],
    ["a numbering that starts late", ["Unite il riso 13 . Mescolate 14 ."], ["Unite il riso. Mescolate."]],
    ["two in a row", ["Unite il prezzemolo 7 8 . Servite 9 ."], ["Unite il prezzemolo. Servite."]],
    ["a range in brackets", ["Fate dei tocchetti di circa 1 cm (7-8). Impastate 9 ."], ["Fate dei tocchetti di circa 1 cm. Impastate."]],
    ["one number in brackets", ["Lavate il riso 2 . Livellate la superficie ( 3) . Coprite 4 ."], ["Lavate il riso. Livellate la superficie. Coprite."]],
    ["after a measure", ["Stendete la pasta a 1 cm 9 . Cuocete per 10 minuti 10 ."], ["Stendete la pasta a 1 cm. Cuocete per 10 minuti."]],
    ["before a preposition", ["Lasciate raffreddare 7 in frigorifero. Affettate il pane 8 ."], ["Lasciate raffreddare in frigorifero. Affettate il pane."]],
    ["before a verb", ["Dopo il riposo 19 stendete la pasta 20 ."], ["Dopo il riposo stendete la pasta."]],
    ["before a bracket", ["Versate la farina nella ciotola 4 (anche di vetro) e il latte 5 ."], ["Versate la farina nella ciotola (anche di vetro) e il latte."]],
    ["at the end of the step", ["Unite le patate 11 .", "Aggiungete le olive 12", "Servite 13 ."], ["Unite le patate.", "Aggiungete le olive", "Servite."]],
    ["gaps, repeats and one out of order", ["Unite l'olio 9 . Poi il sale 11 . Coprite 11 e aspettate 15 . Girate per pochi minuti 14 , poi servite 16 ."], ["Unite l'olio. Poi il sale. Coprite e aspettate. Girate per pochi minuti, poi servite."]],
    ["a missing one in the middle", ["Tritate la cipolla 1 . Mettetela in pentola 2 con l'olio.", "Aggiungete il riso 3 . Poi il brodo 5 . Mescolate 6 ."], ["Tritate la cipolla. Mettetela in pentola con l'olio.", "Aggiungete il riso. Poi il brodo. Mescolate."]],
    ["after a full stop", ["Coprite il fondo (tutto). 2 . Lasciate rosolare 3 ."], ["Coprite il fondo (tutto). Lasciate rosolare."]],
    ["after «altre», inside the numbering", ["Impanate le fette 16 . Fate così per le altre 17 e friggete 18 ."], ["Impanate le fette. Fate così per le altre e friggete."]],
  ])("takes out %s", (_name, steps, clean) => {
    expect(stripStepPhotoMarkers(steps)).toEqual(clean);
    expect(stripStepPhotoMarkers(clean)).toEqual(clean);
  });

  it.each([
    ["Unite 3 uova", "Tritate la cipolla 2 . Unite 3 uova e mescolate 4 ."],
    ["i 2 tuorli", "Tritate la cipolla 1 . Unite i 2 tuorli 3 ."],
    ["4 stampini", "Mescolate 3 . Riempite 4 stampini e infornate 5 ."],
    ["2 forchette", "Infarinatele 1 . Giratele utilizzando 2 forchette 3 ."],
    ["6 cornetti", "Tagliate la pasta 5 . Arrotolate così da ottenere 6 cornetti 7 ."],
    ["2 o 3 volte", "Mescolate 1 . Versate il latte in 2 o 3 volte 4 ."],
    ["in 4 porzioni", "Impastate 3 . Dividete in 4 porzioni 5 ."],
    ["7 minuti", "Coprite 6 . Lasciate cuocere 7 minuti 8 ."],
    ["5 - 6 minuti", "Coprite 4 . Cuocete a fuoco dolce per 5 - 6 minuti 7 ."],
    ["1 h", "Impastate 2 . Lasciate riposare almeno 1 h, poi stendete 3 ."],
    ["circa 1 litro", "Tostate il riso 13 . Versate circa 1 litro di brodo 14 15 ."],
    ["160°-170°", "Scaldate l'olio a 160°-170° 4 . Friggete 5 ."],
    ["spicchi d'aglio, 2 foglie", "Lavate il timo 1 . Tritate finemente 2 spicchi d'aglio, 2 foglie di salvia e il timo 3 ."],
    ["7,5 cm", "Stendete la pasta 6 . Ritagliate con un coppapasta da 7,5 cm 8 ."],
    ["10X14 cm", "Stendete la pasta 9 . Ricavate dei rettangoli 10X14 cm 11 ."],
    ["2/3 della pasta", "Stendete 1 . Usate 2/3 della pasta 3 ."],
    ["farina 00", "Setacciate la farina 00 e il lievito 1 ."],
    ["minuti 20 ,", "Impastate 1 . Coprite 2 . Tempo di cottura: minuti 20 , a fuoco dolce."],
  ])("keeps «%s» in a numbered procedure", (kept, text) => {
    const [out] = stripStepPhotoMarkers([text]);
    expect(out).toContain(kept);
    expect(out).not.toMatch(/\d [.!]/);
  });

  it("takes a marker after a bracket or before «o»", () => {
    expect(stripStepPhotoMarkers(["Lavate le zucchine 1 .", "Tagliatele a rondelle 2 o a cubetti (piccoli) 3 , come preferite."])).toEqual([
      "Lavate le zucchine.",
      "Tagliatele a rondelle o a cubetti (piccoli), come preferite.",
    ]);
  });

  // Found by the review of PR #76: real numbers that look like markers.
  it.each([
    ["Bimby speeds", ["Tritate la cipolla: 5 sec vel 5.", "Unite il riso: 3 min 100° vel 1.", "Mescolate antiorario vel 1.", "Aggiungete il vino vel 1.", "Cuocete: 13 min 100° antiorario vel 2.", "Mantecate: 1 min antiorario vel 3."]],
    ["headings", ["Fase 1: preparate il lievitino.", "Fase 2: impastate.", "Fase 3: lasciate lievitare."]],
    ["days", ["Giorno 1: rinfrescate il lievito.", "Giorno 2: impastate.", "Giorno 3: cuocete."]],
    ["folds", ["Fate le pieghe: giro 1, giro 2, giro 3."]],
    ["doughs", ["Unite l'impasto 1 e l'impasto 2.", "Stendete l'impasto 3 e coprite."]],
    ["captions", ["Cuocete per 1 o 2 minuti.", "Tagliate le zucchine in 2 e conditele.", "Dividete l'impasto in 3, stendetelo e farcite."]],
    ["decimals", ["Tritate la cipolla 1 . Unite il riso 2 .", "Versate l'acqua 1,5 litri e mescolate 3 ."]],
  ])("leaves %s alone", (_name, steps) => {
    const out = stripStepPhotoMarkers(steps);
    if (_name === "decimals") expect(out[1]).toContain("1,5 litri");
    else expect(out).toEqual(steps);
  });

  it("does not eat a second run on a second pass", () => {
    const steps = ["Tritate la cipolla 1 . Aggiungete il riso 2 . Mescolate 3 .", "Ripetete il passaggio 1 e il passaggio 2 e poi il passaggio 3."];
    const once = stripStepPhotoMarkers(steps);
    expect(once).toEqual(["Tritate la cipolla. Aggiungete il riso. Mescolate.", steps[1]]);
    expect(stripStepPhotoMarkers(once)).toEqual(once);
  });

  it("returns a new array without touching the input", () => {
    const input = ["Nessun numero qui."];
    const out = stripStepPhotoMarkers(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });
});
