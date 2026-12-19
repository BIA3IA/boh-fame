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

  it("needs a run of at least three markers counting from 1", () => {
    const two = ["Tritate la cipolla 1 . Unite il riso 2 ."];
    expect(stripStepPhotoMarkers(two)).toEqual(two);
    const notFromOne = ["Tritate la cipolla 2 . Unite il riso 3 . Mescolate 4 ."];
    expect(stripStepPhotoMarkers(notFromOne)).toEqual(notFromOne);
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

  it("leaves the procedure alone when a printed marker falls outside the run", () => {
    // «(carnaroli) 4 .» is read, but «pentola 2 con» is not: 3 would follow 1, then 4, 5, 6
    // stay out of the run. Half a cleanup is worse than none.
    const steps = ["Tritate la cipolla 1 . Mettetela in pentola 2 con l'olio.", "Aggiungete il riso 3 . Poi il brodo 5 . Mescolate 6 ."];
    expect(stripStepPhotoMarkers(steps)).toEqual(steps);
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
