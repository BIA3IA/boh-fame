import type { AutoChange } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { ENGINE_VERSION, zonedDate } from "@boh/domain";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { priceSources } from "../pricing/visibility.ts";
import { AppError } from "../http/errors.ts";
import { inTransaction } from "../transaction.ts";
import { applyPlan, assertFoodsUnchanged, checkValues, assertPantryUnchanged, listContext, lockItems, planFor, writeSelections, type ListRow } from "./service.ts";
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
    ), own_meals as (
      select m.* from meals m
      where ${list.calendarId}::uuid is not null and m.calendar_id = ${list.calendarId}::uuid
        and (m.date = any(${days}::date[]) or m.id in (select meal_id from sel where meal_id is not null))
    ), day_meals as (
      -- Leftovers count in the people of the meal they come from, on whatever day they are.
      select * from own_meals
      union
      select m.* from meals m where m.leftovers_of_meal_id in (select id from own_meals)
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
    ), ing0 as (
      select ingredient_id as id from lin where ingredient_id is not null union select ingredient_id from cor where ingredient_id is not null
    ), mrg as (
      -- A merged food is read as the one it went into.
      with recursive m(id) as (select id from ing0 union select i.merged_into_id from ingredients i join m on i.id = m.id where i.merged_into_id is not null)
      select id from m
    ), oth as (
      -- What one buys as it (eggs for yolks) or instead of it (hamburgers for mince): its price is on the row.
      with recursive o(id) as (
        select f.id from ingredients f where f.key in (
          select i.attributes->>'boughtAs' from ingredients i where i.id in (select id from mrg)
          union
          select x->>'key' from ingredients i, jsonb_array_elements(case when jsonb_typeof(i.attributes->'substitutes') = 'array' then i.attributes->'substitutes' else '[]'::jsonb end) x where i.id in (select id from mrg)
        )
        union select i.merged_into_id from ingredients i join o on i.id = o.id where i.merged_into_id is not null
      )
      select id from o
    ), ing as (
      -- A parent is priced from its accepted children too («latte» from «latte intero»).
      select id from mrg union select id from oth union select i.id from ingredients i where i.parent_id in (select id from mrg) and i.accepted_by_parent
    ), pm as (
      select * from product_matches where ingredient_id in (select id from ing)
    )
    -- Nulls stay in their place: every part is positional.
    select md5(array_to_string(array[
      ${ENGINE_VERSION}::text, ${zonedDate(now)}::text,
      ${list.salesContextId}::text, ${list.pantryId}::text, ${list.loyaltyEligibility}::text, ${days}::text,
      ${JSON.stringify([list.excludedMealIds, list.releasedMealIds])}::text,
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from rec x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from ver x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from lin x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from cor x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from ingredients x where x.id in (select id from ing)),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from unit_conversions x
        -- A child has its parent's density.
        where x.ingredient_id in (select id from ing union select i.parent_id from ingredients i where i.id in (select id from ing))),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from pm x),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from products x where x.id in (select product_id from pm)),
      (select count(*)::text || ':' || coalesce(max(created_at)::text, '') from price_observations
        where ${list.salesContextId}::uuid is not null and context_id in (select source_id from ${priceSources(sql`${list.salesContextId}::uuid`)} src)
          and product_id in (select product_id from pm)),
      (select md5(string_agg(row_to_json(x)::text, ',' order by x.id)) from day_meals x),
      -- Everything taken: the shopping is done, what is eaten from the pantry since is not for this list.
      case when exists (select 1 from shopping_items i where i.list_id = ${list.id}::uuid and i.origin = 'recipe' and i.state = 'needed')
        and not exists (select 1 from shopping_items i where i.list_id = ${list.id}::uuid and i.origin = 'recipe' and i.state = 'needed' and not i.checked)
        then 'shopped' else (select row_to_json(p)::text from pantries p where p.id = ${list.pantryId}::uuid) end
    ]::text[], '|', '~')) as stamp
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
  const [hit] = await db.select({ id: s.shoppingItems.id }).from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, listId), or(isNotNull(s.shoppingItems.addedToPantryAt), isNotNull(s.shoppingItems.addedToPantryEventId)))).limit(1);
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
  const since = lastTransient.get(list.id);
  if (since !== undefined && now.getTime() - since < TRANSIENT_GAP_MS) return "skipped";
  try {
    const outcome = await computeAndApply(db, config, list, principalId, stamp, now);
    lastTransient.delete(list.id);
    return outcome;
  } catch (err) {
    if (transient(err)) {
      // Somebody moved something meanwhile, or the database blinked: the next read after a while tries again.
      lastTransient.set(list.id, now.getTime());
    } else {
      // Remembered, so it is not tried again on every read: a change will try it again.
      await db
        .update(s.shoppingLists)
        .set({ autoRecalc: { ...(state ?? {}), stamp, failed: true } satisfies AutoRecalcState })
        .where(and(eq(s.shoppingLists.id, list.id), eq(s.shoppingLists.version, list.version)));
    }
    throw err;
  }
}

/** A conflict with somebody else's change, or a database that did not answer: worth another try. */
function transient(err: unknown): boolean {
  if (err instanceof AppError) return err.status === 409 || err.extra.retryable === true;
  const code = (err as { code?: unknown; cause?: { code?: unknown } } | null)?.code ?? (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  // Connection (08), serialization and deadlock (40), resources (53), shutdown (57), a socket (E…):
  // they pass. Anything else (integrity, data, a bug) comes again with the same inputs.
  return typeof code === "string" && /^(08|40|53|57|E[A-Z])/.test(code);
}

/** Per process: after a passing failure the list waits this long before trying again. */
const TRANSIENT_GAP_MS = 60_000;
const lastTransient = new Map<string, number>();

async function computeAndApply(db: Database, config: Config, list: ListRow, principalId: string, stamp: string, now: Date): Promise<AutoOutcome> {
  const proposal = await proposeAuto(db, config, principalId, list, now);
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
    // Applied without anybody looking (spesa.md §8): an unticked row only past meals needed may have been bought.
    const planned = await planFor(tx, list.id, items, proposal, { unseen: true });
    const plan = { ...planned, ops: material(planned.ops, items) };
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
    const change = changeOf(plan, sameRecipes);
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

type Op = Awaited<ReturnType<typeof planFor>>["ops"][number];
type Item = Awaited<ReturnType<typeof lockItems>>[number];

/**
 * Only the ops that change a row. A recalculation by hand rewrites every ticked row (same top-up,
 * same check); done by itself on every change it would bump them all, give a 409 to a note being
 * written, and say «aggiornata» with nothing new.
 */
export function material(ops: readonly Op[], items: readonly Item[]): Op[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);
  const reserved = (i: Item) => (i.content as { reserved?: unknown } | null)?.reserved;
  return ops.filter((op) => {
    if (op.op === "add" || op.op === "update" || op.op === "remove") return true;
    const i = byId.get(op.itemId);
    if (!i) return true;
    if (op.op === "keep_checked") {
      const c = checkValues(op.check);
      return !(i.state === "needed" && same(i.topUp, op.topUp) && i.toCheck === c.toCheck && same(i.checkedFor, c.checkedFor) && same(reserved(i), op.item.reserved) && (!op.topUp || i.addedToPantryAt === null));
    }
    if (op.op === "to_check") {
      const c = checkValues(op.check);
      return !(i.state === "needed" && i.toCheck === c.toCheck && same(i.checkedFor, c.checkedFor) && same(reserved(i), op.reserved) && i.addedToPantryAt === null);
    }
    if (op.op === "settle") return !(i.state === "needed" && i.topUp === null && !i.toCheck && i.checkedFor === null);
    if (op.op === "not_needed") return i.state !== "not_needed";
    return true;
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

/** «Cosa è cambiato», in counts and names, of the rows that really change: added, changed, gone; ticked rows that now need more. */
function changeOf(plan: { ops: readonly Op[]; changes: ReadonlyArray<{ kind: string; itemId: string | null; name: string }> }, sameRecipes: boolean): AutoChange {
  const touched = new Set(plan.ops.flatMap((o) => ("itemId" in o ? [o.itemId] : [])));
  const real = plan.changes.filter((c) => c.itemId === null || touched.has(c.itemId));
  const of = (...kinds: string[]) => real.filter((c) => kinds.includes(c.kind)).map((c) => c.name);
  const names = { added: of("add"), changed: of("update", "to_check", "not_needed", "top_up_done"), removed: of("remove"), more: of("top_up") };
  return {
    added: names.added.length,
    changed: names.changed.length,
    removed: names.removed.length,
    more: names.more.length,
    recipes: !sameRecipes,
    names,
  };
}
