import { UNMERGE_ACTION, type Database, type Tx } from "@boh/db";
import { type SQL, sql } from "drizzle-orm";
import { MERGE_ACTION } from "./catalog/merge.ts";
import { holdInOrder, inTransaction } from "./transaction.ts";

/**
 * Deletes people for good, with everything that is theirs (`on delete cascade`); what stays to a
 * house or a room loses their name (`on delete set null`). Returns how many went.
 *
 * One deletion can touch the same row more than once (a bought row of a list: who ticked it and the
 * pantry it went to). Each time Postgres checks all the foreign keys of the row again, and one of them
 * may point to a row already gone whose own «set null» has yet to run: 23503, and the account could
 * not be deleted. The order also depends on how the database was created, so a restore changes it.
 * Here the checks wait for the end, when everything has settled. It takes foreign keys that can wait:
 * `runMigrations` makes them all so (packages/db/src/migrate.ts).
 */
export async function erasePrincipals(tx: Tx, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const gone = sql`(${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
  await tx.execute(sql`set constraints all deferred`);
  // A food somebody proposed is theirs alone until the operator approves it: nobody else in the house
  // could read what the lot is, so it goes too (decisions.md, «Cancellare l'account»).
  const theirs = sql`(select id from ingredients where owner_principal_id in ${gone})`;
  await tx.execute(sql`delete from pantry_lots where ingredient_id in ${theirs}`);
  await tx.execute(sql`delete from pantry_staples where ingredient_id in ${theirs}`);
  await tx.execute(sql`delete from room_shared_items where ingredient_id in ${theirs}`);
  // What they merged of their own foods: the names go; the two ids stay, for the lists of a house that
  // still name the food that went (`redirectsOfGone`). So do the allergens an undo left waiting, which
  // another undo reads if the food that stayed is everyone's by now (`undoMerge`).
  await tx.execute(sql`
    update audit_events set diff = jsonb_strip_nulls(jsonb_build_object('scope', diff->'scope', 'into', diff->'into', 'mergeId', diff->'mergeId', 'pending', diff->'pending'))
    where actor_principal_id in ${gone} and resource_type = 'ingredients' and action in (${MERGE_ACTION}, ${UNMERGE_ACTION}) and diff->>'scope' = 'own'`);
  const rows = await tx.execute(sql`delete from principals where id in ${gone} returning 1`);
  // Now, not at the commit: a failure belongs to this function.
  await tx.execute(sql`set constraints all immediate`);
  return rows.length;
}

/**
 * `erasePrincipals` for one person, in its own transaction; with `where`, only if they still match.
 *
 * It touches rows all over their houses, and whoever writes there holds the calendar, a pantry, a
 * room or a list and then points to a person: so it takes those first and the person last
 * (condivisione.md A.4), and waits for them with nothing they need in its hands. Houses they left
 * count too: their name is still on what they wrote there. Their recipes go with them, and others
 * may have them on their meals and lists: taken before the person, like deleting one.
 */
export async function erasePerson(db: Database, id: string, where: SQL = sql`true`): Promise<number> {
  return inTransaction(db, async (tx) => {
    const houses = sql`select house_id from house_members where principal_id = ${id}::uuid`;
    const theirs = sql`owner_principal_id = ${id}::uuid or house_id in (${houses})`;
    await holdInOrder(tx, { houses: sql`id in (${houses})`, calendars: theirs, pantries: theirs, rooms: sql`host_principal_id = ${id}::uuid`, shopping_lists: theirs, recipes: sql`owner_principal_id = ${id}::uuid` });
    const still = await tx.execute(sql`select 1 from principals where id = ${id}::uuid and (${where}) for update`);
    return still.length > 0 ? erasePrincipals(tx, [id]) : 0;
  });
}

/**
 * The people matching `where`, one transaction each: one that fails is reported and stays, and does
 * not keep the others, or the rest of the nightly cleanup, from going.
 */
export async function eraseEach(db: Database, where: SQL, onError: (error: unknown) => void, batchSize = 100): Promise<number> {
  let total = 0;
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const rows = await db.execute<{ id: string }>(sql`select id from principals where (${where}) and id > ${after}::uuid order by id limit ${batchSize}`);
    for (const { id } of rows) {
      try {
        // Checked again there: they may have come back since the list was read.
        total += await erasePerson(db, id, where);
      } catch (error) {
        onError(error);
      }
    }
    if (rows.length < batchSize) return total;
    after = rows[rows.length - 1]!.id;
  }
}
