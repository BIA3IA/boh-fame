import { parseYield } from "@boh/domain";

/** The four ways to say how much a recipe makes. The recipe keeps one text: «4 persone», «12 biscotti», «1,5 kg», «una teglia». */
export type Kind = "people" | "pieces" | "weight" | "words";
export type WeightUnit = "g" | "kg";

/** What is written under each choice. `text` is what the recipe keeps for it: as it came, until it is touched. */
export interface Parts {
  people: { number: string; text: string };
  pieces: { number: string; name: string; text: string };
  weight: { number: string; unit: WeightUnit; text: string };
  words: { text: string };
}

export const NOTHING: Parts = {
  people: { number: "", text: "" },
  pieces: { number: "", name: "", text: "" },
  weight: { number: "", unit: "g", text: "" },
  words: { text: "" },
};

export const MAX = 999;
/** A weight while it is being written: «1», «1,», «1,5». */
export const WEIGHT_DRAFT = /^(?:\d{1,6}(?:[.,]\d{0,3})?)?$/;

const count = (n: string) => (Number(n) >= 1 && Number(n) <= MAX ? String(Number(n)) : null);

/**
 * Which choice a text belongs to, and its pieces there. Only what the boxes can show whole is
 * taken apart: «1 kg di pane», «4-6 persone» and «una teglia» stay words, exactly as written.
 */
export function readYield(text: string): { kind: Kind; parts: Parts } {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return { kind: "people", parts: NOTHING };
  const y = parseYield(clean);
  const n = y.value === null ? null : count(y.value);
  if (y.kind === "servings" && n) return { kind: "people", parts: { ...NOTHING, people: { number: n, text } } };
  const pieces = /^\d+ (.+)$/.exec(clean);
  if (y.kind === "pieces" && n && pieces) return { kind: "pieces", parts: { ...NOTHING, pieces: { number: n, name: pieces[1]!, text } } };
  const weight = /^(\d{1,6}(?:[.,]\d{1,3})?) ?(g|gr|grammi|kg)$/i.exec(clean);
  if (weight) return { kind: "weight", parts: { ...NOTHING, weight: { number: weight[1]!, unit: weight[2]!.toLowerCase() === "kg" ? "kg" : "g", text } } };
  return { kind: "words", parts: { ...NOTHING, words: { text } } };
}

export function peopleText(number: string): string {
  return number && `${number} ${number === "1" ? "persona" : "persone"}`;
}

/** Without a name they are «pezzi»: a bare «12» would be read as twelve people. */
export function piecesText(number: string, name: string): string {
  const what = name.trim();
  return number ? `${number} ${what || (number === "1" ? "pezzo" : "pezzi")}` : what;
}

export function weightText(number: string, unit: WeightUnit): string {
  return number && `${number.replace(/[.,]$/, "")} ${unit}`;
}
