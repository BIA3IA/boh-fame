import type { IngredientLineInput } from "@boh/contracts";
import { formatQuantityIt, parseItalianNumber } from "@boh/domain";

const NUMBER = /\d+\s*\/\s*\d+|\d+(?:[.,]\d+)*(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔]/g;

const writtenNumbers = (text: string): number[] =>
  (text.match(NUMBER) ?? [])
    // «farina 00», «farina 0»: the name of a flour, not an amount.
    .filter((n) => !/^0+$/.test(n))
    .flatMap((n) => parseItalianNumber(n)?.toNumber() ?? []);

/** cl → ml, hg → g, kg → g and l → ml: the same amount in the app's units. */
const FACTORS = [1, 10, 100, 1000];

/** Words that change the amount and that the reader takes as part of the food: «5 dag di burro» is read as 5 pieces. */
const UNREAD_MEASURE =
  /^(?:dag|decagramm[oi]|lbs?|libbr[ae]|pounds?|oz|onci?[ae]|ounces?|tbsps?|tablespoons?|tsps?|teaspoons?|cups?|fl|pt|pints?|pint[ae]|quarts?|gallons?|quintal[ei]|dozzin[ae]|dozens?|(?:dec|quindic|vent|trent|quarant|cinquant)in[ae]|centinai[oa]|pai[oa]|coppi[ae]|pugn[oi])\.?(?=\s|$)/iu;

/**
 * The amount as it was read, only when it is not plainly the written one: «2 scatole di pelati
 * (400 g)» is read as 800 g, «2/3 uova» as 2–3, «una dozzina di uova» as one piece, and «farina
 * 200» as no amount at all. A line read as it is written says nothing, so a wrong reading stands out.
 */
export function readingToNotice(l: Pick<IngredientLineInput, "rawText" | "name" | "quantityKind" | "quantityMin" | "quantityMax" | "unit" | "unitText">): string | null {
  // «al 70%» says how the food is, not how much.
  const numbers = writtenNumbers(l.rawText.replace(/\d+(?:[.,]\d+)?\s*%/g, ""));
  const known = l.quantityMin !== null && l.quantityMax !== null;
  const wrongUnit = known && l.unit === "piece" && UNREAD_MEASURE.test(l.name);
  if (!numbers.length && !wrongUnit) return null;
  if (l.quantityKind === "to_taste") return "letto q.b.";
  if (l.quantityMin === null || l.quantityMax === null) return "quantità non letta";
  const [min, max] = [Number(l.quantityMin), Number(l.quantityMax)];
  const isWritten = (v: number) => numbers.some((n) => FACTORS.some((k) => Math.abs(n * k - v) < 0.005));
  // One number read out of a line that has more («2 confezioni da 125 g») can be the wrong one.
  if (!wrongUnit && isWritten(min) && isWritten(max) && (numbers.length === 1 || min !== max)) return null;
  const amount = formatQuantityIt(l.quantityMin, l.quantityMax, l.unit, l.unitText);
  return `letto ${amount}${l.unit === "piece" ? (max > 1 ? " pezzi" : " pezzo") : ""}`;
}

/** Whether the food found is plainly the one written («2 uova», «uovo»): then a tick is enough. */
export const saysTheSame = (text: string, name: string) =>
  (name.toLowerCase().match(/\p{L}{3,}/gu) ?? [name.toLowerCase()]).every((w) => text.toLowerCase().includes(w.slice(0, Math.max(3, w.length - 1))));
