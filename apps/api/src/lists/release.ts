import type { Tx } from "@boh/db";
import { sql, type SQL } from "drizzle-orm";

/**
 * Before accounts are deleted for good, the lists that stay (a house's, a room's) let go of what goes
 * with them. The «set null» of the schema would do it by themselves, one column at a time: but when
 * one deletion touches a row twice, Postgres checks all its foreign keys again after the second time,
 * and one of them may point to a row already deleted whose own «set null» has yet to run (23503, and
 * nobody can delete their account). A row put in a personal pantry and ticked by the same person is
 * enough. So here every such column of a row goes in one update, and nothing touches it after.
 */
export async function releaseLists(tx: Tx, principalIds: string[]): Promise<void> {
  if (principalIds.length === 0) return;
  const gone = among(principalIds);
  const ownedIn = (table: string) => sql`(select id from ${sql.identifier(table)} where owner_principal_id in ${gone})`;
  const calendars = ownedIn("calendars");
  const pantries = ownedIn("pantries");
  const contexts = ownedIn("sales_contexts");
  const quotes = ownedIn("quotes");
  const recipes = ownedIn("recipes");
  const meals = sql`(select id from meals where calendar_id in ${calendars})`;
  const events = sql`(select id from inventory_events where pantry_id in ${pantries})`;

  // Locked first and in order, as whoever writes a list does.
  const rows = await tx.execute<{ id: string }>(sql`
    select l.id from shopping_lists l
    where (l.owner_principal_id is null or l.owner_principal_id not in ${gone})
      and (l.calendar_id in ${calendars} or l.pantry_id in ${pantries} or l.sales_context_id in ${contexts} or l.source_quote_id in ${quotes}
        or exists (select 1 from list_recipe_selections x where x.list_id = l.id and x.meal_id in ${meals})
        or exists (select 1 from shopping_items i where i.list_id = l.id and i.added_to_pantry_event_id in ${events}))
    order by l.id for update`);
  if (rows.length === 0) return;
  const lists = among(rows.map((r) => r.id));
  await tx.execute(sql`
    update shopping_lists
    set ${without("calendar_id", calendars)}, ${without("pantry_id", pantries)}, ${without("sales_context_id", contexts)}, ${without("source_quote_id", quotes)}, ${without("created_by_principal_id", gone)}
    where id in ${lists}`);
  await tx.execute(sql`
    update list_recipe_selections
    set meal_id = null, ${without("recipe_id", recipes)}, recipe_version_id = case when recipe_id in ${recipes} then null else recipe_version_id end
    where list_id in ${lists} and meal_id in ${meals}`);
  await tx.execute(sql`
    update shopping_items
    set added_to_pantry_event_id = null, ${without("added_to_pantry_by_principal_id", gone)}, ${without("checked_by_principal_id", gone)}, ${without("created_by_principal_id", gone)}
    where list_id in ${lists} and added_to_pantry_event_id in ${events}`);
}

const among = (ids: string[]) => sql`(${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
/** The column emptied where it points to one of `ids`. */
const without = (column: string, ids: SQL) => sql`${sql.identifier(column)} = case when ${sql.identifier(column)} in ${ids} then null else ${sql.identifier(column)} end`;
