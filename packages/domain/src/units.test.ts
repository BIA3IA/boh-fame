import { describe, expect, it } from "vitest";
import { findUnit, INDEFINITE_RE, UNITS, unitByKey, unitLabel, UNITS_NOT_YET_READ } from "./units.ts";
import { parseIngredientLine } from "./ingredient-line.ts";

describe("unit catalogue", () => {
  it("has every unit of §5.1, each of the right kind", () => {
    const kinds: Record<string, string[]> = {
      misura: ["mg", "g", "kg", "ml", "cl", "dl", "l"],
      pezzo: ["pezzo", "spicchio", "testa", "foglia", "costa", "rametto", "fetta", "filetto", "gambo", "cespo"],
      cucina: ["cucchiaio", "cucchiaino", "tazza", "tazzina", "bicchiere", "mestolo", "pizzico", "noce", "goccio", "filo", "manciata"],
      confezione: ["bustina", "busta", "barattolo", "lattina", "scatola", "vasetto", "panetto", "dado", "rotolo", "confezione"],
      indefinita: ["qb"],
    };
    for (const [kind, keys] of Object.entries(kinds)) {
      for (const key of keys) expect(unitByKey(key)?.kind, key).toBe(kind);
    }
  });

  it("gives every unit a key, a singular and a plural, and no word to two units", () => {
    const keys = new Set<string>();
    for (const u of UNITS) {
      expect(u.singular && u.plural, u.key).toBeTruthy();
      expect(keys.has(u.key), u.key).toBe(false);
      keys.add(u.key);
    }
  });

  it("measures carry an exact factor towards a database unit", () => {
    for (const u of UNITS.filter((x) => x.kind === "misura")) {
      expect(u.dbUnit, u.key).toBeTruthy();
      expect(u.factor, u.key).toMatch(/^\d+$/);
    }
    expect(findUnit("dl")).toMatchObject({ dbUnit: "ml", factor: "100" });
    expect(findUnit("etti")).toMatchObject({ dbUnit: "g", factor: "100" });
  });

  it("only cucchiaio and cucchiaino have a general estimate (decision 12)", () => {
    expect(UNITS.filter((u) => u.generalMl).map((u) => [u.key, u.generalMl])).toEqual([
      ["cucchiaio", "15"],
      ["cucchiaino", "5"],
    ]);
  });

  it("finds a unit by singular, plural or abbreviation, in any case", () => {
    expect(findUnit("Spicchi")?.key).toBe("spicchio");
    expect(findUnit("teste")?.key).toBe("testa");
    expect(findUnit("cucch")?.key).toBe("cucchiaio");
    expect(findUnit("GR")?.key).toBe("g");
    expect(findUnit("pz")?.key).toBe("pezzo");
    expect(findUnit("conf")?.key).toBe("confezione");
    expect(findUnit("cipolla")).toBeNull();
    expect(findUnit("q.b.")).toBeNull(); // a phrase, read by INDEFINITE_RE
  });

  it("marks the words that are also foods", () => {
    expect(UNITS.filter((u) => u.alsoFood).map((u) => u.key)).toEqual(["noce", "dado"]);
  });

  it("labels text units in the plural only above one, and leaves the rest as written", () => {
    expect(unitLabel("spicchio", true)).toBe("spicchi");
    expect(unitLabel("spicchio", false)).toBe("spicchio");
    expect(unitLabel("g", true)).toBe("g");
    expect(unitLabel("manciatina", true)).toBe("manciatina");
  });

  it("reads every indefinite form, and never as a number", () => {
    for (const line of ["Sale q.b.", "sale q. b.", "pepe qb", "olio quanto basta", "grana a piacere"]) {
      expect(INDEFINITE_RE.test(line), line).toBe(true);
    }
    for (const line of ["Sale q.b.", "grana a piacere", "un po' di prezzemolo", "un pò di sale", "un po di pepe", "Prezzemolo, un po'"]) {
      const p = parseIngredientLine(line);
      expect([p.quantityKind, p.quantityMin, p.quantityMax], line).toEqual(["to_taste", null, null]);
    }
  });
});

describe("parseIngredientLine with the catalogue", () => {
  it("reads every word of every unit the reader knows", () => {
    for (const u of UNITS) {
      if (u.kind === "indefinita" || UNITS_NOT_YET_READ.has(u.key)) continue;
      for (const w of [u.singular, u.plural, ...u.abbreviations]) {
        const p = parseIngredientLine(`2 ${w} di farina`);
        expect(p.name, w).toBe("farina");
        if (u.kind === "misura") expect(p.unit, w).toBe(u.dbUnit);
        else expect([p.unit, p.unitText], w).toEqual([null, u.key]);
      }
    }
  });

  it("does not read «filetto» yet, so the aliases «filetti di …» still match (step 7)", () => {
    expect(parseIngredientLine("2 filetti di acciuga")).toMatchObject({ unit: "piece", unitText: null, name: "filetti di acciuga" });
  });

  it.each([
    ["1 kg e mezzo di patate", "1.5", "kg", null, "patate", null],
    ["2 cucchiai rasi e mezzo di zucchero", "2.5", null, "cucchiaio", "zucchero", "rasi"],
    ["1 cucchiaio da tavola di olio", "1", null, "cucchiaio", "olio", "da tavola"],
    ["100 g abbondanti di farina", "100", "g", null, "farina", "abbondanti"],
    ["2 barattoli da 400 g di ceci", "800", "g", null, "ceci", null],
    ["2 bustine di zafferano (0,1 g)", "0.2", "g", null, "zafferano", null],
    ["1 fetta di pane (40 g)", "40", "g", null, "pane", null],
    ["3 fette di pane (40 g), tostate", "3", null, "fetta", "pane", "40 g, tostate"],
    ["2 dadi da brodo", "2", "piece", null, "dadi da brodo", null],
  ])("%s", (raw, qty, unit, unitText, name, note) => {
    const p = parseIngredientLine(raw);
    expect([p.quantityMin, p.unit, p.unitText, p.name, p.preparationNote]).toEqual([qty, unit, unitText, name, note]);
  });

  it("keeps a range with «e mezzo» as written, with its unit, rather than guessing", () => {
    const p = parseIngredientLine("2-3 cucchiai e mezzo di olio");
    expect([p.quantityMin, p.quantityMax, p.unitText, p.name, p.preparationNote]).toEqual(["2", "3", "cucchiaio", "olio", "e mezzo"]);
  });

  it.each([
    ["500 g di farina (più un po' per spolverare)", "exact", "500", "g", null, "farina", "più un po' per spolverare"],
    ["2 fette di pane un po' raffermo", "exact", "2", null, "fetta", "pane un po' raffermo", null],
    ["3 pomodori un po' maturi", "exact", "3", "piece", null, "pomodori un po' maturi", null],
    ["un pomodoro", "exact", "1", "piece", null, "pomodoro", null],
    ["1 confezione da 6 uova", "exact", "1", null, "confezione", "da 6 uova", null],
    ["1 tazza da colazione di latte", "exact", "1", null, "tazza", "latte", "da colazione"],
    ["1 cucchiaio da tavola raso di farina", "exact", "1", null, "cucchiaio", "farina", "da tavola, raso"],
    ["1 cucchiaino da the di sale", "exact", "1", null, "cucchiaino", "sale", "da the"],
  ])("keeps the quantity and the unit: %s", (raw, kind, qty, unit, unitText, name, note) => {
    const p = parseIngredientLine(raw);
    expect([p.quantityKind, p.quantityMin, p.unit, p.unitText, p.name, p.preparationNote]).toEqual([kind, qty, unit, unitText, name, note]);
  });
});
