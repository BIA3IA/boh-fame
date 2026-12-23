import { CATEGORY_LABELS, type CalendarRule, type RuleFood } from "@boh/contracts";
import { cap } from "../../lib/text.ts";
import { SLOT_IN_SENTENCE, WEEKDAYS } from "./data.ts";

/** «Regole dei pasti» in words (docs/algoritmi/calendario.md §14 step 10). */

type RulePlace = Pick<CalendarRule, "slot" | "weekday">;

export const FOOD_LABEL: Record<RuleFood, string> = { ...CATEGORY_LABELS, pesce: "Pesce" };

/** «Ogni giorno», «Venerdì» */
export const ruleDay = (weekday: number | null): string => (weekday === null ? "Ogni giorno" : cap(WEEKDAYS[weekday]!));

/** «Venerdì a cena» */
export const rulePlace = (r: RulePlace): string => `${ruleDay(r.weekday)} ${SLOT_IN_SENTENCE[r.slot]}`;

/** «Venerdì a cena: pesce», «Ogni giorno a colazione: dolci o colazioni e merende» */
export const ruleSentence = (r: RulePlace & Pick<CalendarRule, "foods">): string =>
  `${rulePlace(r)}: ${new Intl.ListFormat("it", { type: "disjunction" }).format(r.foods.map((x) => FOOD_LABEL[x].toLowerCase()))}`;

export const sameRulePlace = (a: RulePlace, b: RulePlace): boolean => a.slot === b.slot && a.weekday === b.weekday;
