import { describe, expect, it } from "vitest";
import { formatClock, minutesFromSteps, remainingSeconds, stepDurations, stepTimers } from "./timers.ts";

describe("explicit durations in steps (spec §16.1)", () => {
  it("reads minutes, ranges, hours, half hours and words", () => {
    expect(stepDurations("Cuocete a fuoco basso per circa 25 minuti.")).toEqual([{ seconds: 1500, label: "25 min" }]);
    expect(stepDurations("cuocete 25-30 minuti")).toEqual([{ seconds: 1500, label: "25–30 min" }]);
    expect(stepDurations("per almeno 2 ore e mezza")).toEqual([{ seconds: 9000, label: "2 h 30 min" }]);
    expect(stepDurations("Cuocete per circa un'ora")).toEqual([{ seconds: 3600, label: "1 h" }]);
    expect(stepDurations("lasciate riposare mezz'ora")).toEqual([{ seconds: 1800, label: "30 min" }]);
    expect(stepDurations("lasciate in frigorifero per 12-16 ore")).toEqual([{ seconds: 43200, label: "12 h–16 h" }]);
    expect(stepDurations("Tostate per 2 minuti, poi dopo 15 minuti unite il sale")).toHaveLength(2);
  });

  it("does not invent a duration from a verb, a temperature or a size", () => {
    expect(stepDurations("Cuocete finché è dorato.")).toEqual([]);
    expect(stepDurations("in forno a 180 °C in una tortiera da 24 cm")).toEqual([]);
    expect(stepDurations("negli ultimi minuti unite la fontina")).toEqual([]);
    expect(stepDurations("a fuoco minimo, h di cottura, l'acqua")).toEqual([]);
    expect(stepDurations("cuocete 10-15 min")).toEqual([{ seconds: 600, label: "10–15 min" }]);
  });

  it("offers a timer only for a wait, not for an action or a time that is not a wait", () => {
    const minutes = (text: string) => stepTimers(text).map((d) => d.seconds / 60);
    // The risotto the owner cooked (imported from a recipe site, 19/12/2026).
    expect(
      minutes(
        "Per preparare il risotto al pomodoro come prima cosa realizzate il brodo vegetale e tenetelo in caldo. Sbucciate e tritate finemente la cipolla. Trasferitela in una pentola capiente con un filo d'olio e lasciatela appassire per circa 5 minuti a fiamma moderata. Aggiungete un mestolino di brodo caldo per evitare che si bruci.",
      ),
    ).toEqual([5]);
    expect(minutes("Quando la cipolla sarà ammorbidita, versate il riso e alzate leggermente il fuoco. Tostate il riso per circa 3 minuti mescolando spesso, poi aggiungete la passata di pomodoro.")).toEqual([3]);
    expect(
      minutes(
        "Unite le foglie di basilico e mescolate. Regolate di sale e cuocete fino a portare il riso a cottura, mescolando di tanto in tanto per non farlo attaccare; ci vorranno circa 15 minuti. Se dovesse essere necessario potete aggiungere altro brodo al bisogno, o dell'acqua calda.",
      ),
    ).toEqual([15]);
    expect(minutes("Quando il riso è cotto, spegnete il fuoco. Aggiungete il burro a pezzetti freddo di frigo e il Grana Padano grattugiato. Mescolate bene per amalgamare.")).toEqual([]);
    // Cooking, resting, rising, baking, chilling: waits.
    expect(minutes("Cuocete la pasta in abbondante acqua salata per 10 minuti.")).toEqual([10]);
    expect(minutes("Coprite e lasciate riposare 1 ora a temperatura ambiente.")).toEqual([60]);
    expect(minutes("Lasciate lievitare l'impasto per 2 ore e mezza, finché raddoppia.")).toEqual([150]);
    expect(minutes("Infornate a 180 °C per 35-40 minuti.")).toEqual([35]);
    expect(minutes("Avvolgete nella pellicola e mettete in frigorifero per 30 minuti.")).toEqual([30]);
    expect(minutes("Portate a cottura aggiungendo il brodo un mestolo alla volta, per circa 17 minuti.")).toEqual([17]);
    expect(minutes("Scaldate il latte con la vaniglia per 5 minuti senza farlo bollire.")).toEqual([5]);
    expect(minutes("Rosolate la pancetta a fuoco medio per 4 minuti, finché è croccante.")).toEqual([4]);
    expect(minutes("Tostate per 2 minuti, poi dopo 15 minuti unite il sale")).toEqual([2, 15]);
    expect(minutes("Mescolate e lasciate cuocere per 5 minuti.")).toEqual([5]);
    // Seen in the sample recipes and in the review of 19/12/2026.
    expect(minutes("Sbollentatele 5 minuti in acqua salata.")).toEqual([5]);
    expect(minutes("Fate insaporire cipolla, carota e sedano nell'olio per 5 minuti.")).toEqual([5]);
    expect(minutes("Fate soffriggere la cipolla per 5 minuti.")).toEqual([5]);
    expect(minutes("Fate saltare le verdure in padella per 5 minuti.")).toEqual([5]);
    expect(minutes("Mettete a bagno i ceci per 12 ore.")).toEqual([720]);
    expect(minutes("Unite i piselli e proseguite per 10 minuti.")).toEqual([10]);
    expect(minutes("Fate raffreddare. Ci vorrà circa 1 ora.")).toEqual([60]);
    expect(minutes("Infornate per 20 minuti e poi altri 10 minuti a 160 °C.")).toEqual([20, 10]);
    expect(minutes("Cuocete per ca. 10 minuti.")).toEqual([10]);
    // Short forms people write in their own recipes.
    expect(minutes("Cuocete per 10 min.")).toEqual([10]);
    expect(minutes("Infornate per 1 h.")).toEqual([60]);
    expect(minutes("Lessate 8' in acqua bollente.")).toEqual([8]);
    // Hands-on actions: the minutes are how long you work, not a wait (decided 19/12/2026).
    expect(minutes("Tritate i pistacchi in 2 minuti con il mixer.")).toEqual([]);
    expect(minutes("Impastate per 10 minuti finché l'impasto è liscio ed elastico.")).toEqual([]);
    expect(minutes("Montate gli albumi a neve ferma per 5 minuti.")).toEqual([]);
    expect(minutes("Sbattete le uova per la frittata per 2 minuti.")).toEqual([]);
    expect(minutes("Spegnete il fuoco e mescolate per 2 minuti.")).toEqual([]);
    expect(minutes("Lavorate il burro per 3 minuti, poi cuocete per 10 minuti.")).toEqual([10]);
    // Times that are not a wait of their own.
    expect(minutes("Negli ultimi 5 minuti unite la fontina.")).toEqual([]);
    expect(minutes("Mescolate ogni 10 minuti.")).toEqual([]);
    expect(minutes("A 5 minuti dalla fine aggiungete i piselli.")).toEqual([]);
    expect(minutes("Un piatto pronto in 20 minuti.")).toEqual([]);
    expect(minutes("Servite subito.")).toEqual([]);
  });

  it("rebuilds the remaining time from the end instant, never below zero", () => {
    const end = "2026-12-17T10:00:00.000Z";
    expect(remainingSeconds(end, Date.parse("2026-12-17T09:58:30.200Z"))).toBe(90);
    expect(remainingSeconds(end, Date.parse("2026-12-17T10:05:00.000Z"))).toBe(0);
    expect(formatClock(90)).toBe("1:30");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});

describe("minutesFromSteps: a proposal for the recipe form", () => {
  it("sums cooking and resting waits apart", () => {
    expect(
      minutesFromSteps([
        "Impastate per 10 minuti e lasciate riposare 1 ora.",
        "Rosolate la cipolla per 5 minuti.",
        "Infornate per 20 minuti e poi altri 10 minuti a 160 °C.",
        "Mettete in frigorifero per 30 minuti.",
      ]),
    ).toEqual({ cookMinutes: 35, restMinutes: 90 });
  });

  it("says null, never zero, when the steps do not tell", () => {
    expect(minutesFromSteps([])).toEqual({ cookMinutes: null, restMinutes: null });
    expect(minutesFromSteps(["Tritate in 2 minuti.", "Cuocete finché è dorato."])).toEqual({ cookMinutes: null, restMinutes: null });
    // A wait of unclear phase is left out rather than put in the wrong one.
    for (const step of [
      "Attendete 5 minuti.",
      "Spegnete il fuoco e attendete 5 minuti.",
      "Togliete dal forno e lasciate 10 minuti nello stampo.",
      "Cuocete la pasta, poi attendete 5 minuti.",
      "Coprite a fuoco spento per 5 minuti.",
    ]) {
      expect(minutesFromSteps([step]), step).toEqual({ cookMinutes: null, restMinutes: null });
      // Cook mode still offers its timer.
      expect(stepTimers(step), step).toHaveLength(1);
    }
    expect(minutesFromSteps(["Togliete dal fuoco e lasciate riposare 10 minuti.", "Cuocete in forno per 20 minuti."])).toEqual({ cookMinutes: 20, restMinutes: 10 });
  });
});
