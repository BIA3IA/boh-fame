import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProviderMappingFile, SEED_DATA_DIR } from "@boh/db";
import { dimensionOf, parseBarcode } from "@boh/domain";
import { describe, expect, it } from "vitest";

/** The real reviewed files, read as they are: a row that cannot work must not wait for a quote to show it. */
const DIR = join(SEED_DATA_DIR, "provider-mappings");
const json = (path: string) => JSON.parse(readFileSync(path, "utf8")) as unknown;
const ingredients = new Map((json(join(SEED_DATA_DIR, "ingredients.json")) as { key: string; dimension: string }[]).map((i) => [i.key, i.dimension]));
const conversions = json(join(SEED_DATA_DIR, "unit-conversions.json")) as { ingredient: string; from: string; to: string }[];
const UNITS = new Set(["mg", "g", "kg", "ml", "cl", "l", "piece"]);
const unitDimension = (unit: string) => (UNITS.has(unit) ? dimensionOf(unit as Parameters<typeof dimensionOf>[0]) : null);

/** The measures a food can be counted in, starting from its own and following its conversions. */
function reachable(key: string): Set<string> {
  const out = new Set([ingredients.get(key)!]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of conversions.filter((x) => x.ingredient === key)) {
      const [from, to] = [unitDimension(c.from), unitDimension(c.to)];
      if (!from || !to || out.has(from) === out.has(to)) continue;
      out.add(from).add(to);
      grew = true;
    }
  }
  return out;
}

describe.each(readdirSync(DIR).filter((f) => f.endsWith(".json")))("reviewed products: %s", (file) => {
  const data = ProviderMappingFile.parse(json(join(DIR, file)));
  const approved = data.mappings.filter((m) => m.status === "approved");

  it("every approved package converts to the measure of its food", () => {
    expect(approved.length).toBeGreaterThan(0);
    const broken = approved.filter((m) => !ingredients.has(m.ingredient) || !reachable(m.ingredient).has(dimensionOf(m.usable.unit)));
    expect(broken.map((m) => `${m.gtin} ${m.ingredient} ${m.usable.value} ${m.usable.unit}`)).toEqual([]);
  });

  it("every barcode is valid and every code appears once", () => {
    expect(data.mappings.filter((m) => !parseBarcode(m.gtin).ok).map((m) => m.gtin)).toEqual([]);
    for (const codes of [data.mappings.map((m) => m.gtin), data.mappings.flatMap((m) => m.externalCode ?? [])]) expect(new Set(codes).size).toBe(codes.length);
  });
});

it("cream and tomato purée go both ways: recipes write them in ml and in grams", () => {
  for (const key of ["panna-fresca", "passata-pomodoro"]) expect([...reachable(key)].sort()).toEqual(["mass", "volume"]);
});
