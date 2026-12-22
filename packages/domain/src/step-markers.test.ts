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

  // Found by the review of PR #142: real quantities that happen to continue the numbering.
  it.each([
    ["Sbucciate 4 patate", ["Pelate 1 . Sbucciate 4 patate e tagliatele a cubetti 2 . Coprite 3 ."]],
    ["2 patate, 1 carota", ["Affettate 1 . Unite 2 patate, 1 carota e il sedano 2 . Coprite 3 ."]],
    ["Usate 4 patate.", ["Tritate 1 . Coprite 2 .", "Usate 4 patate."]],
    ["1 alla volta", ["Aggiungete le uova 1 alla volta 2 ."]],
    ["1 per volta", ["Aggiungete le uova 1 per volta 2 ."]],
    ["Friggete 2-3 alla volta", ["Impanate 1 . Friggete 2-3 alla volta 4 ."]],
    ["Friggetene 3 alla volta", ["Scaldate 2 . Friggetene 3 alla volta 4 ."]],
    ["uova (3) e", ["Pesate 1 . Unite le uova (3) e mescolate 5 ."]],
    ["zucchine (2) a rondelle", ["Lavate 1 . Tagliate le zucchine (2) a rondelle 4 ."]],
    ["dalle 8 alle 12 ore", ["Impastate 7 . Fate riposare dalle 8 alle 12 ore 9 ."]],
    ["riposare 8, meglio 12 ore", ["Impastate 11 . Fate riposare 8, meglio 12 ore 13 ."]],
    ["24 o ancora meglio 48 ore", ["Impastate 23 . Fate riposare 24 o ancora meglio 48 ore 25 ."]],
    ["poi 10 con il grill", ["Coprite 9 . Cuocete 20 minuti e poi 10 con il grill 11 ."]],
    ["Ricavatene 12 e", ["Stendete 11 . Ricavatene 12 e metteteli in teglia 13 ."]],
    ["Mettetene 2 da parte", ["Tagliate 1 . Mettetene 2 da parte 3 ."]],
    ["Ne otterrete 20 in tutto", ["Tagliate 19 . Ne otterrete 20 in tutto 21 ."]],
    ["Ne verranno 20.", ["Tagliate 19 . Ne verranno 20. Servite 21 ."]],
    ["in tutto 24 pizzette", ["Tagliate 23 . Otterrete in tutto 24 pizzette 25 ."]],
    ["così 14 crespelle", ["Cuocete 13 . Dovreste ottenere così 14 crespelle 15 ."]],
    ["30 per 40 cm", ["Stendete 29 . Usate una teglia 30 per 40 cm 31 ."]],
    ["largo 30 e lungo 40 cm", ["Stendete 29 . Fate un rettangolo largo 30 e lungo 40 cm 31 ."]],
    ["stampo cm 24 e", ["Stendete 23 . Ungete uno stampo cm 24 e versate 25 ."]],
    ["minuti 6 e", ["Coprite 5 . Cuocete minuti 6 e servite 7 ."]],
    ["3 o più volte", ["Piegate 2 . Ripetete 3 o più volte 4 ."]],
    ["2 a testa", ["Tagliate 1 . Servite 2 a testa 3 ."]],
    ["i restanti 3 e", ["Farcite 1 . Unite i restanti 3 e coprite 2 ."]],
    ["bocchetta 8 e", ["Montate 1 . Usate la bocchetta 8 e riempite 2 ."]],
    ["in 2 e poi", ["Stendete l'impasto 1 . Dividetelo in 2 e poi stendete 3 ."]],
    ["velocità 2 e", ["Tritate 1 . Mescolate velocità 2 e unite 3 ."]],
    ["Dopo 2 giri", ["Tritate 1 . Dopo 2 giri unite l'olio 2 e mescolate 3 ."]],
    ["anche 2 patate", ["Lavate 1 . Aggiungete anche 2 patate, coprite la teglia 2 e infornate 3 ."]],
    ["a metà 2 limoni", ["Lavate 1 . Tagliate a metà 2 limoni, spremete il succo 2 e filtratelo 3 ."]],
    ["serviranno 2 ciotole", ["Setacciate la farina 1 . Vi serviranno 2 ciotole: nella prima versate il latte 2 e mescolate 3 ."]],
    ["altri 5 e", ["Impastate 4 . Proseguite per altri 5 e coprite con la pellicola 5 e fate riposare 6 ."]],
    ["le uova (2) e", ["Tagliate 1 . Unite le uova (2) e il latte 2 e mescolate 3 ."]],
    ["quindi 5 a fuoco basso", ["Friggete 4 . Cuocete 2 minuti a fuoco vivo, quindi 5 a fuoco basso 5 . Servite 6 ."]],
    ["i biscotti 2 a 2", ["Stendete 1 . Accoppiate i biscotti 2 a 2 e spolverateli 2 . Servite 3 ."]],
    ["3 per spiedino", ["Tritate 1 . Infilzate i gamberi 3 per spiedino 2 . Grigliate 3 ."]],
    ["4 per teglia", ["Formate le polpette 3 . Sistemate 4 per teglia 4 . Infornate 5 ."]],
    ["20 x 20 e", ["Stendete 18 . Ritagliate un quadrato 20 x 20 e farcitelo 19 . Chiudete 20 ."]],
    ["le uova 1 dopo l'altra", ["Montate 1 . Aggiungete le uova 1 dopo l'altra 2 . Coprite 3 ."]],
    ["5 da un lato e 3 dall'altro", ["Girate 4 . Cuocete 5 da un lato e 3 dall'altro 5 . Servite 6 ."]],
    ["le teglie 12 e", ["Impastate 5 . Imburrate le teglie 12 e infornate 6 ."]],
    ["sono per 2. Mescolate", ["Tritate 1 . Le dosi sono per 2. Mescolate 3 ."]],
  ])("keeps «%s»", (kept, steps) => {
    const out = stripStepPhotoMarkers(steps).join("|");
    expect(out).toContain(kept);
    expect(out).not.toMatch(/\d \./);
  });

  it.each([
    ["after a word that looks like a verb", "Pesate 1 . Unite la carne 2 e mescolate 3 .", "Pesate. Unite la carne e mescolate."],
    ["after a measure that has its number", "Fate i filoncini spessi 1 cm 5 e tagliateli 6 .", "Fate i filoncini spessi 1 cm e tagliateli."],
    ["after a word that can mean either, in a gap of one", "Coprite 1 . Riprendete l'impasto 2 e stendetelo 3 .", "Coprite. Riprendete l'impasto e stendetelo."],
    ["before a verb with its pronoun", "Friggete 8 . Quando saranno dorate 9 rimuovetele dalla padella 10 .", "Friggete. Quando saranno dorate rimuovetele dalla padella."],
    ["repeated", "Salate 21 . Coprite 21 e aspettate 23 .", "Salate. Coprite e aspettate."],
    ["before «fino», after a verb and at the start", "Lavorate impastando 5 fino ad ottenere una palla 7 .", "Lavorate impastando fino ad ottenere una palla."],
    ["after «altra parte»", "Girate le fette dall'altra parte 5 e rosolatele 7 .", "Girate le fette dall'altra parte e rosolatele."],
    ["in a gap that only opens once the ones around are placed", "Coprite 1 . Unite il sale 2 e l'impasto 3 e poi l'olio 4 con le olive 5 .", "Coprite. Unite il sale e l'impasto e poi l'olio con le olive."],
    ["restarted from one", "Setacciate 9 . Unite il sale 1 e impastate con le mani 2 per amalgamare 3 .", "Setacciate. Unite il sale e impastate con le mani per amalgamare."],
    ["two joined by «e»", "Unite olio e sale 2 e 3 . Coprite 4 .", "Unite olio e sale. Coprite."],
    ["with double spaces", "Unite il sale  2  . Coprite 3 .", "Unite il sale. Coprite."],
  ])("takes out a marker %s", (_name, text, clean) => {
    expect(stripStepPhotoMarkers([text])).toEqual([clean]);
  });

  // A page of a few MB reaches this before anything is clipped: the time must follow its length.
  it.each([" 1 2 3", " 3 1", " 1 e 2", " x 5 e", " (1) ", "   "])("stays fast on a page full of «%s»", (unit) => {
    const text = `a${unit.repeat(80_000)} 4 .`;
    const start = Date.now();
    stripStepPhotoMarkers([text]);
    // About 0.3 s; the first version of this rule took minutes.
    expect(Date.now() - start).toBeLessThan(5_000);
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
