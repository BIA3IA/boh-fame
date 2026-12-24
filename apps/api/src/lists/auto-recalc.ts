import type { AutoChange } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { ENGINE_VERSION, zonedDate } from "@boh/domain";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { inTransaction } from "../transaction.ts";
import { applyPlan, assertFoodsUnchanged, assertPantryUnchanged, listContext, lockItems, planFor, writeSelections, type ListRow } from "./service.ts";
import { withCalendar } from "./week-meals.ts";
import { assertNotTakenMeanwhile, proposeAuto } from "./week.ts";

/**
 * «Le liste si ricalcolano da sole» (decided by the owner, 24/12/2026; docs/decisions.md): an open
 * list is computed again when it is read and something it is made from has changed since. What it
 * is made from is summed up in a stamp, read in one query; the same stamp, nothing is computed.
 * The rows are rewritten as by «Ricalcola»: ticks, rows by hand, notes and choices stay.
 */

type Db = Database | Tx;

/** What the list remembers of it, in `shopping_lists.auto_recalc`. */
export interface AutoRecalcState {
  stamp: string;
  /** The last time the rows changed by themselves, and how. */
  at?: string;
  change?: AutoChange;
  /** The computation with this stamp failed: tried again only when something changes. */
  failed?: true;
}

/** Changes that come together (a calendar being filled in, the night's relink) are taken together. */
export const AUTO_GAP_MS = 10_000;

export const autoStateOf = (list: Pick<ListRow, "autoRecalc">): AutoRecalcState | null => (list.autoRecalc as AutoRecalcState | null) ?? null;

/**
 * Everything the computation reads that can change without the list being touched: the recipes of
 * the list and of the meals of its days (their current version, its yield and lines, the foods the
 * lines go to and their corrections), those foods' conversions, products, matches and prices at the
 * list's store, the meals of its days, its pantry; the engine version and the day.
 * The list's own choices (store, pantry, days) are in it too: changed by hand, they were applied
 * by hand, and the next read finds that nothing else moved with one quiet computation.
 */
export async function inputsStamp(db: Db, list: ListRow, now: Date): Promise<string> {
  const days = `{${list.planDays.join(",")}}`;
  const [row] = await db.execute<{ stamp: string }>(sql`
    with sel as (
      select recipe_id, recipe_version_id, meal_id from list_recipe_selections where list_id = ${list.id}::uuid
    ), day_meals as (
      select m.* from meals m
      where ${list.calendarId}::uuid is not null and m.calendar_id = ${list.calendarId}::uuid
        and (m.date = any(${days}::date[]) or m.id in (select meal_id from sel where meal_id is not null))
    ), rec as (
      select r.id, r.current_version_id, r.version, r.updated_at, r.status from recipes r
      where r.id in (select recipe_id from sel union select recipe_id from day_meals where deleted_at is null)
    ), ver as (
      select v.id, v.yield_kind, v.yield_value, v.yield_raw from recipe_versions v
      where v.id in (select current_version_id from rec union select recipe_version_id from sel)
    ), lin as (
      select ri.* from recipe_ingredients ri where ri.recipe_version_id in (select id from ver)
    ), cor as (
      select c.* from recipe_ingredient_corrections c where c.recipe_ingredient_id in (select id from lin)
    ), ing as (
      select ingredient_id as id from lin where ingredient_id is not null union select ingredient_id from cor
    ), pm as (
      select * from product_matches where ingredient_id in (select id from ing)
    )
    select md5(concat_ws('|',
      ${ENGINE_VERSION}::text, ${zonedDate(now)}::text,
      ${list.salesContextId}::text, ${list.pantryId}::text, ${list.loyaltyEligibility}::text, ${days}::text,
      ${JSON.stringify([list.excludedMealIds, list.releasedMealIds])}::text,
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from rec x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from ver x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from lin x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from cor x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from ingredients x where x.id in (select id from ing)),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from unit_conversions x where x.ingredient_id in (select id from ing)),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from pm x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from products x where x.id in (select product_id from pm)),
      (select count(*)::text || ':' || coalesce(max(created_at)::text, '') from price_observations
        where ${list.salesContextId}::uuid is not null and context_id = ${list.salesContextId}::uuid and product_id in (select product_id from pm)),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from day_meals x),
      (select row_to_json(p)::text from pantries p where p.id = ${list.pantryId}::uuid)
    )) as stamp
  `);
  return row!.stamp;
}

/** Who the list is computed as: its owner; in a house, who chose its store if still in it, or who reads. */
async function computedBy(db: Db, list: ListRow, readerId: string): Promise<string> {
  if (list.ownerPrincipalId) return list.ownerPrincipalId;
  if (!list.houseId || !list.sourceQuoteId) return readerId;
  const [q] = await db
    .select({ id: s.quotes.ownerPrincipalId })
    .from(s.quotes)
    .innerJoin(s.houseMembers, and(eq(s.houseMembers.principalId, s.quotes.ownerPrincipalId), eq(s.houseMembers.houseId, list.houseId), eq(s.houseMembers.state, "active")))
    .where(eq(s.quotes.id, list.sourceQuoteId));
  return q?.id ?? readerId;
}

/** Lists already being computed in this process: a second reader waits for the same work. */
const running = new Map<string, Promise<void>>();

export type AutoOutcome = "fresh" | "applied" | "unchanged" | "skipped" | "failed";

/**
 * Bring an open list up to date before it is read. Never throws: on any failure the list stays as it
 * was, with the time it was really computed, and the error is logged.
 */
export async function autoRecalc(db: Database, config: Config, list: ListRow, readerId: string, now: Date, log: (msg: string, err: unknown) => void = defaultLog): Promise<AutoOutcome> {
  if (list.status !== "active" || list.roomId) return "skipped";
  const before = running.get(list.id);
  if (before) {
    await before;
    return "skipped";
  }
  let outcome: AutoOutcome = "skipped";
  const work = (async () => {
    outcome = await recalcOnce(db, config, list, readerId, now).catch((err: unknown) => {
      log(`auto-recalc of list ${list.id} failed`, err);
      return "failed" as const;
    });
  })();
  running.set(list.id, work);
  try {
    await work;
  } finally {
    running.delete(list.id);
  }
  return outcome;
}

/** Some of it is already in the pantry: the shopping happened, the list is history now (never touched). */
async function inPantry(db: Database | Tx, listId: string): Promise<boolean> {
  const [hit] = await db.select({ id: s.shoppingItems.id }).from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, listId), isNotNull(s.shoppingItems.addedToPantryAt))).limit(1);
  return !!hit;
}

function defaultLog(msg: string, err: unknown) {
  console.error(msg, err instanceof Error ? err.message : err);
}

async function recalcOnce(db: Database, config: Config, list: ListRow, readerId: string, now: Date): Promise<AutoOutcome> {
  const state = autoStateOf(list);
  const stamp = await inputsStamp(db, list, now);
  if (state?.stamp === stamp) return "fresh";
  if (state?.at && now.getTime() - new Date(state.at).getTime() < AUTO_GAP_MS) return "skipped";
  if (await inPantry(db, list.id)) return "skipped";
  const principalId = await computedBy(db, list, readerId);
  let proposal;
  try {
    proposal = await proposeAuto(db, config, principalId, list, now);
  } catch (err) {
    // Remembered, so it is not tried again on every read: a change will try it again.
    await db
      .update(s.shoppingLists)
      .set({ autoRecalc: { ...(state ?? {}), stamp, failed: true } satisfies AutoRecalcState })
      .where(and(eq(s.shoppingLists.id, list.id), eq(s.shoppingLists.version, list.version)));
    throw err;
  }
  return inTransaction(db, async (tx): Promise<AutoOutcome> => {
    // The same locks, in the same order, as «Applica» of a recalculation.
    const [calendar] = list.calendarId ? await tx.select().from(s.calendars).where(eq(s.calendars.id, list.calendarId)).for("update") : [];
    if (proposal.pantryId) await tx.select({ id: s.pantries.id }).from(s.pantries).where(eq(s.pantries.id, proposal.pantryId)).for("key share");
    const [locked] = await tx.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id)).for("update");
    // Changed meanwhile (by hand, closed, or by another reader): the next read looks again.
    if (!locked || locked.version !== list.version || locked.status !== "active") return "skipped";
    // Purchases lock the list too: one put in the pantry meanwhile is seen here.
    if (await inPantry(tx, list.id)) return "skipped";
    if (autoStateOf(locked)?.stamp === stamp) return "fresh";
    await assertPantryUnchanged(tx, proposal, "La dispensa è cambiata durante il calcolo.");
    const { calendar: own } = await withCalendar(tx, locked);
    if (calendar && own) await assertNotTakenMeanwhile(tx, locked, calendar, proposal);
    const items = await lockItems(tx, list.id);
    await assertFoodsUnchanged(tx, proposal, items, locked.version);
    const plan = await planFor(tx, list.id, items, proposal);
    const sameRecipes = JSON.stringify(await selectionsOf(tx, list.id)) === JSON.stringify(proposal.selections.map(selectionKey));
    if (plan.ops.length === 0 && sameRecipes) {
      // Nothing to show: the rows and their computed time stay, only the stamp moves.
      const { failed: _failed, ...kept } = autoStateOf(locked) ?? {};
      // Doses of before #209 found right already: the notice goes, and that the page sees.
      const notice = locked.notice === "doses_changed" ? { notice: null, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` } : {};
      await tx.update(s.shoppingLists).set({ autoRecalc: { ...kept, stamp }, ...notice }).where(eq(s.shoppingLists.id, list.id));
      return "unchanged";
    }
    await applyPlan(tx, list.id, plan.ops);
    await writeSelections(tx, list.id, proposal);
    const change = changeOf(plan.ops, sameRecipes);
    const next: AutoRecalcState = { stamp, at: now.toISOString(), change };
    await tx
      .update(s.shoppingLists)
      .set({
        ...listContext(proposal, now),
        // Doses of before #209 are put right by this; what happened to the pantry is still to say.
        ...(locked.notice === "doses_changed" ? { notice: null } : {}),
        autoRecalc: next,
        version: sql`${s.shoppingLists.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(s.shoppingLists.id, list.id));
    return "applied";
  });
}

const selectionKey = (x: { recipeVersionId: string | null; input: unknown; meal?: { id?: string | null } | null }) => [x.recipeVersionId, x.meal?.id ?? null, canonical(x.input)];

/** jsonb gives the keys back in its own order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

async function selectionsOf(tx: Tx, listId: string) {
  const rows = await tx
    .select({ recipeVersionId: s.listRecipeSelections.recipeVersionId, mealId: s.listRecipeSelections.mealId, input: s.listRecipeSelections.input })
    .from(s.listRecipeSelections)
    .where(eq(s.listRecipeSelections.listId, listId))
    .orderBy(s.listRecipeSelections.position);
  return rows.map((r) => selectionKey({ recipeVersionId: r.recipeVersionId, input: r.input, meal: { id: r.mealId } }));
}

/** «Cosa è cambiato», in counts: rows added, changed, gone; ticked rows that now need more. */
function changeOf(ops: ReadonlyArray<{ op: string; topUp?: unknown }>, sameRecipes: boolean): AutoChange {
  const count = (f: (o: { op: string; topUp?: unknown }) => boolean) => ops.filter(f).length;
  return {
    added: count((o) => o.op === "add"),
    changed: count((o) => o.op === "update"),
    removed: count((o) => o.op === "remove"),
    more: count((o) => o.op === "keep_checked" && o.topUp != null),
    recipes: !sameRecipes,
  };
}
