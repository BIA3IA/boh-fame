import { describe, expect, it } from "vitest";
import { speakableText, speechSentences } from "./speech.ts";

describe("speakableText", () => {
  it.each([
    // Units
    ["Unite 200 g di farina e 1 kg di patate.", "Unite 200 grammi di farina e un chilo di patate."],
    ["Versate 250ml di latte, 5 cl di vino e 1,5 l di brodo", "Versate 250 millilitri di latte, 5 centilitri di vino e 1,5 litri di brodo"],
    ["1 g di sale, 1 l d'acqua, 1 min", "un grammo di sale, un litro d'acqua, un minuto"],
    ["0.5 kg di zucca, 1.500 g di acqua", "0,5 chili di zucca, 1500 grammi di acqua"],
    ["Aggiungete 80 gr. di burro", "Aggiungete 80 grammi di burro"],
    // Temperatures
    ["Infornate a 180°C.", "Infornate a 180 gradi."],
    ["Forno a 180 ° C, poi 200°.", "Forno a 180 gradi, poi 200 gradi."],
    ["In frigo a 4 °C", "In frigo a 4 gradi"],
    ["Forno a 200° per 20 min, a 180-200° ventilato", "Forno a 200 gradi per 20 minuti, a 180, fino a 200 gradi ventilato"],
    // Times
    ["Cuocete 10 min. a fuoco basso.", "Cuocete 10 minuti a fuoco basso."],
    ["Cuocete 10 min. Poi scolate.", "Cuocete 10 minuti. Poi scolate."],
    ["Lasciate riposare 1 h, poi altre 2 h.", "Lasciate riposare un'ora, poi altre 2 ore."],
    ["Cuocete 1 h 30 min", "Cuocete un'ora e 30 minuti"],
    ["Cuocete 2h30.", "Cuocete 2 ore e 30 minuti."],
    // To taste
    ["Sale q.b. e pepe", "Sale quanto basta e pepe"],
    ["Olio q.b. Mescolate.", "Olio quanto basta. Mescolate."],
    ["Sale q.b.", "Sale quanto basta."],
    ["sale qb, pepe q. b.", "sale quanto basta, pepe quanto basta."],
    // Fractions
    ["1/2 l di latte", "mezzo litro di latte"],
    ["½ cipolla e ½ limone", "mezza cipolla e mezzo limone"],
    ["1/2 dose di impasto", "mezza dose di impasto"],
    ["1 ½ l di acqua", "un litro e mezzo di acqua"],
    ["2½ cucchiai di olio", "2 cucchiai e mezzo di olio"],
    ["1 1/2 tazza di riso", "una tazza e mezza di riso"],
    ["1/2 h, poi 1/4 h", "mezz'ora, poi un quarto d'ora"],
    ["3/4 di tazza, 1/3 l", "tre quarti di tazza, un terzo di litro"],
    ["Riempite gli stampi per 3/4 con l'impasto", "Riempite gli stampi per tre quarti con l'impasto"],
    ["3/4 l, poi 3/4 tazza, 2/3 d'ora", "tre quarti di litro, poi tre quarti di tazza, 2/3 d'ora"],
    ["½ cucchiai, ½ min, ¾ cucchiai", "mezzo cucchiaio, mezzo minuto, tre quarti di cucchiaio"],
    ["½ min. a fuoco basso", "mezzo minuto a fuoco basso"],
    ["1/2 cucchiaio, 1/2 ora, 1/4 della farina", "mezzo cucchiaio, mezz'ora, un quarto della farina"],
    // Ranges
    ["Unite 3-4 cucchiai di latte", "Unite 3 o 4 cucchiai di latte"],
    ["Servono 10–15 min", "Servono da 10 a 15 minuti"],
    ["Cuocete per 10-15 minuti", "Cuocete per 10, fino a 15 minuti"],
    ["Forno a 180°-200°C", "Forno a 180, fino a 200 gradi"],
    ["Cuocete per 20-40 min", "Cuocete per 20, fino a 40 minuti"],
    ["Cuocete per 3-4 min", "Cuocete per 3 o 4 minuti"],
    ["Cuocete da 10-15 min", "Cuocete da 10 a 15 minuti"],
    ["Riposa tra 10-15 min, fra 2-3 h, tra i 20-30 min", "Riposa tra 10 e 15 minuti, fra 2 e 3 ore, tra i 20 e i 30 minuti"],
    ["0,5-1,5 kg di zucca", "da 0,5 a 1,5 chili di zucca"],
    ["1.000-2.000 ml di brodo, 500-1.000 g di sale", "da 1000 a 2000 millilitri di brodo, da 500 a 1000 grammi di sale"],
    ["Unite 200 g - 250 g di farina", "Unite da 200 a 250 grammi di farina"],
    ["0,5-1 l di brodo", "da 0,5 a un litro di brodo"],
    // Leftovers of a web page
    ["Tritate\nla  cipolla\u00a0fine.\r\n", "Tritate la cipolla fine."],
  ])("«%s»", (text, spoken) => {
    expect(speakableText(text)).toBe(spoken);
  });

  it.each([
    "Tritate la cipolla e il prezzemolo.",
    "Farina W280 tipo 00, uova bio.",
    "Unite 3/4 cucchiai di latte e 2/3 uova, per 3/4 minuti",
    "Unite 1/2 cucchiai di latte e 1/2 uova, per 1/2 minuti o 1/2 ore",
    "Cuocete 1/2 min",
    "Parte 1/2: impasto",
    "Parte 1/3: impasto",
    "1/2 alla volta, 1/2 noce, ½ noce",
    "1½ cipolla, 1 ½ cipolla, ¼ cipolla",
    "Da ½-1 cipolla",
    "1° impasto: unite il lievito.",
    "Al 25° minuto girate",
    "Tra il 25° e il 30° minuto, al 25°-30° minuto",
    "Cuocete fino a 10-15 minuti",
    "Aggiungete 1.500 kg di patate",
    "Forno a 350°F",
    "Ricetta del 12-12-2026, foto 1-2-3",
    "Unite le uova 7-7 e mescolate",
    "Passo 2 - 3 uova",
    "Servite 24/12 a tavola",
    "Il rapporto è 100 g/l",
    "Le 2 l'una dopo l'altra",
    "Un gambo di sedano, h, min, g",
  ])("leaves «%s» as it is", (text) => {
    expect(speakableText(text)).toBe(text);
  });

  it("changes nothing the second time", () => {
    const once = speakableText("Cuocete 1 h 30 min a 180-200°C con 1/2 l d'acqua e sale q.b.");
    expect(speakableText(once)).toBe(once);
  });
});

describe("speechSentences", () => {
  it("splits at the end of a sentence, not at a decimal or an abbreviation", () => {
    expect(speechSentences("Unite 1,5 litri. Mescolate! Pronto? Sì, ca. 3 minuti")).toEqual(["Unite 1,5 litri.", "Mescolate!", "Pronto?", "Sì, ca. 3 minuti"]);
  });

  it("keeps every piece short without losing a word", () => {
    const long = `${"mescolate piano, ".repeat(20)}${"parola ".repeat(60)}`.trim();
    const pieces = speechSentences(long);
    expect(Math.max(...pieces.map((p) => p.length))).toBeLessThanOrEqual(160);
    expect(pieces.join(" ")).toBe(long);
    expect(pieces[0]).toMatch(/,$/);
  });

  it("has nothing to say for an empty text", () => {
    expect(speechSentences("")).toEqual([]);
  });
});
