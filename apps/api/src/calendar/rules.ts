import type { z } from "zod";
import { CalendarRule, MEAL_SLOTS, RuleFood, type CalendarRulePut } from "@boh/contracts";
import { effectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { isFishDish } from "@boh/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";

/**
 * «Regole dei pasti» (docs/algoritmi/calendario.md §14 step 10): what may be proposed in a place,
 * every day or one day of the week. The domain applies them (`ruleFor`, `matchesFoods`); whoever
 * can change the calendar can change its rules.
 */

type Db = Database | Tx;

/** By place in the order of the day, the every-day rule first. A food this version doesn't know is left out. */
export async function loadRules(db: Db, calendarId: string): Promise<CalendarRule[]> {
  const rows = await db.select().from(s.calendarRules).where(eq(s.calendarRules.calendarId, calendarId));
  return rows
    .flatMap((r) => CalendarRule.safeParse({ ...r, foods: r.foods.filter((f) => RuleFood.safeParse(f).success) }).data ?? [])
    .sort((a, b) => MEAL_SLOTS.indexOf(a.slot) - MEAL_SLOTS.indexOf(b.slot) || (a.weekday ?? -1) - (b.weekday ?? -1));
}

/** With the calendar locked. The place and the day are the rule's identity: a second one replaces the first. */
export async function putRule(tx: Tx, calendarId: string, { slot, weekday, foods }: z.output<typeof CalendarRulePut>): Promise<void> {
  await tx
    .insert(s.calendarRules)
    .values({ calendarId, slot, weekday, foods })
    .onConflictDoUpdate({ target: [s.calendarRules.calendarId, s.calendarRules.slot, s.calendarRules.weekday], set: { foods, updatedAt: new Date() } });
}

/** False when this calendar has no such rule. */
export async function deleteRule(tx: Tx, calendarId: string, ruleId: string): Promise<boolean> {
  const gone = await tx
    .delete(s.calendarRules)
    .where(and(eq(s.calendarRules.id, ruleId), eq(s.calendarRules.calendarId, calendarId)))
    .returning({ id: s.calendarRules.id });
  return gone.length > 0;
}

/** The versions that are a fish dish, looked up only when a rule asks for «pesce». */
export async function fishVersions(db: Db, principalId: string, rules: readonly CalendarRule[], versionIds: string[]): Promise<Set<string>> {
  if (versionIds.length === 0 || !rules.some((r) => r.foods.includes("pesce"))) return new Set();
  const eff = effectiveIngredients(principalId);
  const lines = await db
    .select({ versionId: s.recipeIngredients.recipeVersionId, key: eff.key, department: eff.department, allergens: eff.allergens })
    .from(s.recipeIngredients)
    // The lines without an ingredient too: `isFishDish` has to know there is something unknown.
    .leftJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
    .where(and(inArray(s.recipeIngredients.recipeVersionId, versionIds), eq(s.recipeIngredients.optional, false), isNull(s.recipeIngredients.alternativeGroup)));
  const byVersion = new Map<string, typeof lines>();
  for (const line of lines) byVersion.set(line.versionId, [...(byVersion.get(line.versionId) ?? []), line]);
  return new Set([...byVersion].filter(([, ingredients]) => isFishDish(ingredients)).map(([versionId]) => versionId));
}
