import { CALENDAR_LIMITS, GuestNeeds, type MealGuest, type MealTable, type MealWarning, type TablePerson } from "@boh/contracts";
import { loadRedirects, schema as s, type Database, type Tx } from "@boh/db";
import { recipeCompatibility, splitTable, tableWarning, zonedDate, type Diner, type HouseTableMember, type RoomConstraintSet } from "@boh/domain";
import { asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { compatibilityData, dietaryConstraintsOf, type DietaryProfileData } from "../dietary/service.ts";
import { inTransaction } from "../transaction.ts";

/**
 * «A tavola» of the house meals (docs/algoritmi/calendario.md §3.3, §6, A.1; condivisione.md
 * §7.1, §7.3): the people of the meals that follow the table, and the table and its warning
 * as each reader sees them. The rules are in @boh/domain (`splitTable`, `followedServings`,
 * `tableWarning`); here are the rows.
 */

type Db = Database | Tx;

/**
 * The people of the meals that follow the table, counted again: members in the house that day
 * (joined by then, not gone before, days in Rome) minus «Non ci sono», plus the guests, at most
 * 50. Nobody at the table keeps the number (`followedServings`). With `mealIds`, the meals a
 * write just changed, whatever their day: a «Non ci sono» on yesterday's dinner (still in the
 * write window) changes its people too. With `calendarId`, for joining, leaving and the nightly
 * cleanup, only the open meals (from `today` on): a meal already eaten keeps its people when
 * someone joins or leaves later (§3.3). The caller holds the calendar's lock (A.4); the meal's
 * version doesn't move (§10). This is `splitTable` + `followedServings` in one statement, so a
 * join recounts a whole calendar at once; calendar-table.test.ts checks the two agree.
 */
export async function syncTableServings(db: Db, scope: { mealIds: string[] } | { calendarId: string; today: string }): Promise<number> {
  if ("mealIds" in scope && scope.mealIds.length === 0) return 0;
  const where: SQL =
    "mealIds" in scope
      ? sql`m2.id in (${sql.join(scope.mealIds.map((id) => sql`${id}::uuid`), sql`, `)})`
      : sql`m2.calendar_id = ${scope.calendarId}::uuid and m2.date >= ${scope.today}::date`;
  const rows = await db.execute(sql`
    update meals m set servings = least(${CALENDAR_LIMITS.servingsMax}, t.n)
    from (
      select m2.id, (
        (select count(*) from house_members hm
          where hm.house_id = c.house_id
            and (hm.joined_at at time zone 'Europe/Rome')::date <= m2.date
            and (hm.state = 'active'
              or ((case hm.state when 'left' then hm.left_at else hm.removed_at end) at time zone 'Europe/Rome')::date >= m2.date)
            and not exists (select 1 from meal_absences a where a.meal_id = m2.id and a.house_member_id = hm.id))
        + (select count(*) from meal_guests g where g.meal_id = m2.id)
      )::int as n
      from meals m2
      join calendars c on c.id = m2.calendar_id
      where c.house_id is not null and m2.servings_follow_table and m2.deleted_at is null
        and m2.cooked_at is null and m2.skipped_at is null
        and m2.servings is not null and ${where}
    ) t
    where m.id = t.id and t.n > 0 and m.servings <> least(${CALENDAR_LIMITS.servingsMax}, t.n)
    returning m.id`);
  return rows.length;
}

/**
 * Lock a house's calendar, then recount its open meals: for joining, leaving and being
 * removed, which hold the house's row. House first, calendar second; calendar writes never
 * take the house, so the order can't cross.
 */
export async function syncHouseTable(tx: Tx, houseId: string, today: string): Promise<void> {
  const [calendar] = await tx.select({ id: s.calendars.id }).from(s.calendars).where(eq(s.calendars.houseId, houseId)).for("update");
  if (calendar) await syncTableServings(tx, { calendarId: calendar.id, today });
}

/**
 * Recount the open meals of every house calendar that has some following the table, one
 * calendar per transaction: nightly, after the cleanup deleted accounts (whose member rows went
 * with them), and to mend a recount that failed after an account was deleted.
 */
export async function resyncHouseTables(db: Database, today: string): Promise<number> {
  const stale = await db.execute<{ calendar_id: string }>(sql`
    select distinct m.calendar_id from meals m join calendars c on c.id = m.calendar_id
    where c.house_id is not null and m.servings_follow_table and m.deleted_at is null and m.cooked_at is null and m.skipped_at is null and m.servings is not null and m.date >= ${today}::date`);
  let changed = 0;
  for (const { calendar_id } of stale) {
    changed += await inTransaction(db, async (tx) => {
      await tx.select({ id: s.calendars.id }).from(s.calendars).where(eq(s.calendars.id, calendar_id)).for("update");
      return syncTableServings(tx, { calendarId: calendar_id, today });
    });
  }
  return changed;
}

/** The needs as stored, or null when cleared, empty or not readable. */
export function readNeeds(raw: unknown): GuestNeeds | null {
  const parsed = GuestNeeds.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.allergens.length || parsed.data.avoidedIngredients.length ? parsed.data : null;
}

/**
 * The needs with every food as the one it reads as now: they are kept as JSON, which a merge of two
 * foods doesn't touch, and the recipes name the food that stayed (alimenti.md §3.6).
 */
export async function followNeeds(db: Db, needs: ReadonlyArray<GuestNeeds | null>): Promise<Array<GuestNeeds | null>> {
  const into = await loadRedirects(db, needs.flatMap((n) => n?.avoidedIngredients.map((i) => i.id) ?? []));
  if (into.size === 0) return [...needs];
  return needs.map((n) => {
    if (!n) return null;
    // Two foods that became one are said once.
    const byId = new Map(n.avoidedIngredients.map((i) => [into.get(i.id) ?? i.id, i.name]).reverse() as Array<[string, string]>);
    return { ...n, avoidedIngredients: [...byId].reverse().map(([id, name]) => ({ id, name })) };
  });
}

const needsConstraints = (n: GuestNeeds): RoomConstraintSet => ({
  diet: null,
  excludedIngredientIds: n.avoidedIngredients.map((i) => i.id).sort(),
  allergens: [...n.allergens].sort(),
});

/** What a house meal needs for its table: its house, day and, for a recipe that the reader can open, its current version. */
export interface TableInput {
  id: string;
  houseId: string | null;
  date: string;
  /** The recipe's current version when the meal is a recipe meal whose recipe is available here; null otherwise. */
  recipeVersionId: string | null;
  /** The recipes of its open options, when the meal is to be decided: each gets its own warning. */
  optionVersionIds?: readonly string[];
}

type MemberRow = HouseTableMember & { houseId: string; principalId: string; name: string; inHouse: boolean };

/** `optionWarnings`: by recipe version, for the options of a meal to be decided. */
export type LoadedTable = { table: MealTable; warning: MealWarning | null; optionWarnings: Map<string, MealWarning | null> };

/**
 * The table and the warning of each house meal, as `principalId` sees them. Nobody's
 * allergies or foods leave this function: only «someone», with the two-person rule, the
 * reader's own detail and the reader's own guests (condivisione.md §7.1, §7.3).
 */
export async function loadTables(db: Db, principalId: string, meals: readonly TableInput[]): Promise<Map<string, LoadedTable>> {
  const out = new Map<string, LoadedTable>();
  const houseMeals = meals.filter((m) => m.houseId !== null);
  if (houseMeals.length === 0) return out;
  const houseIds = [...new Set(houseMeals.map((m) => m.houseId!))];
  const mealIds = houseMeals.map((m) => m.id);

  const memberRows = await db
    .select({
      id: s.houseMembers.id,
      houseId: s.houseMembers.houseId,
      principalId: s.houseMembers.principalId,
      name: s.houseMembers.displayName,
      state: s.houseMembers.state,
      joinedAt: s.houseMembers.joinedAt,
      leftAt: s.houseMembers.leftAt,
      removedAt: s.houseMembers.removedAt,
    })
    .from(s.houseMembers)
    .where(inArray(s.houseMembers.houseId, houseIds))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id));
  const membersOf = new Map<string, MemberRow[]>();
  for (const r of memberRows) {
    const end = r.state === "left" ? r.leftAt : r.state === "removed" ? r.removedAt : null;
    const row: MemberRow = { id: r.id, houseId: r.houseId, principalId: r.principalId, name: r.name, inHouse: r.state === "active", joinedOn: zonedDate(r.joinedAt), leftOn: end ? zonedDate(end) : null };
    membersOf.set(r.houseId, [...(membersOf.get(r.houseId) ?? []), row]);
  }
  const absences = await db.select({ mealId: s.mealAbsences.mealId, memberId: s.mealAbsences.houseMemberId }).from(s.mealAbsences).where(inArray(s.mealAbsences.mealId, mealIds));
  const absentOf = new Map<string, Set<string>>();
  for (const a of absences) absentOf.set(a.mealId, (absentOf.get(a.mealId) ?? new Set()).add(a.memberId));
  const guests = await db.select().from(s.mealGuests).where(inArray(s.mealGuests.mealId, mealIds)).orderBy(asc(s.mealGuests.createdAt), asc(s.mealGuests.id));
  const followed = await followNeeds(db, guests.map((g) => readNeeds(g.needs)));
  const needsById = new Map(guests.map((g, i) => [g.id, followed[i] ?? null]));
  const guestsOf = new Map<string, (typeof guests)[number][]>();
  for (const g of guests) guestsOf.set(g.mealId, [...(guestsOf.get(g.mealId) ?? []), g]);

  const tables = new Map<string, { present: MemberRow[]; absent: MemberRow[]; guests: (typeof guests)[number][] }>();
  for (const m of houseMeals) {
    const split = splitTable(membersOf.get(m.houseId!) ?? [], absentOf.get(m.id) ?? new Set(), m.date);
    tables.set(m.id, { ...split, guests: guestsOf.get(m.id) ?? [] });
  }

  // The warning: only recipes the reader can open (the meal's, or its options'), against everyone at the table.
  const versionsOf = (m: TableInput) => [...(m.recipeVersionId ? [m.recipeVersionId] : []), ...(m.optionVersionIds ?? [])];
  const checked = houseMeals.filter((m) => versionsOf(m).length > 0);
  const compat = await compatibilityData(db, [...new Set(checked.flatMap(versionsOf))], principalId);
  const profiles = new Map<string, DietaryProfileData | null>();
  for (const m of checked) {
    for (const p of tables.get(m.id)!.present) {
      if (!profiles.has(p.principalId)) profiles.set(p.principalId, await dietaryConstraintsOf(db, p.principalId));
    }
  }

  for (const m of houseMeals) {
    const t = tables.get(m.id)!;
    const person = (p: MemberRow): TablePerson => ({ memberId: p.id, name: p.name, inHouse: p.inHouse, me: p.principalId === principalId });
    const tableGuests: MealGuest[] = t.guests.map((g) => {
      const mine = g.writtenByPrincipalId === principalId;
      return { id: g.id, name: g.name, mine, needs: mine ? (needsById.get(g.id) ?? null) : null };
    });
    const warningFor = (versionId: string | null): MealWarning | null => {
      const recipe = versionId ? compat.get(versionId) : undefined;
      if (!recipe) return null;
      const diners: Diner[] = [];
      for (const p of t.present) {
        const profile = profiles.get(p.principalId) ?? null;
        const check = profile ? recipeCompatibility(recipe, profile.constraints, { excludedNames: profile.names }) : null;
        const cannot = check?.status === "incompatible";
        diners.push(p.principalId === principalId ? { kind: "me", cannotEat: cannot ? check!.contains : [] } : { kind: "hidden", cannotEat: cannot });
      }
      for (const g of t.guests) {
        const needs = needsById.get(g.id) ?? null;
        const cannot = needs ? recipeCompatibility(recipe, needsConstraints(needs), { excludedNames: needs.avoidedIngredients }).status === "incompatible" : false;
        diners.push(g.writtenByPrincipalId === principalId ? { kind: "my_guest", id: g.id, cannotEat: cannot } : { kind: "hidden", cannotEat: cannot });
      }
      return tableWarning(diners);
    };
    out.set(m.id, {
      table: { present: t.present.map(person), absent: t.absent.map(person), guests: tableGuests, size: t.present.length + t.guests.length },
      warning: warningFor(m.recipeVersionId),
      optionWarnings: new Map((m.optionVersionIds ?? []).map((v) => [v, warningFor(v)])),
    });
  }
  return out;
}
