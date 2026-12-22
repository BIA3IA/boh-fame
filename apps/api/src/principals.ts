import type { Database, Tx } from "@boh/db";
import { sql } from "drizzle-orm";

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
  const rows = await tx.execute(sql`delete from principals where id in ${gone} returning 1`);
  // Now, not at the commit: a failure belongs to this function.
  await tx.execute(sql`set constraints all immediate`);
  return rows.length;
}

const ATTEMPTS = 3;

/** Postgres broke a deadlock by ending this transaction: nothing happened, and it can run again. */
function wasDeadlock(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === "40P01" || e?.cause?.code === "40P01";
}

/**
 * `erasePrincipals` for one person, in its own transaction; with `where`, only if they still match.
 * It locks rows all over their house, so it can cross someone writing there, or themselves in
 * another tab: then it tries again.
 */
export async function erasePerson(db: Database, id: string, where: ReturnType<typeof sql> = sql`true`): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const still = await tx.execute(sql`select 1 from principals where id = ${id}::uuid and (${where}) for update`);
        return still.length > 0 ? erasePrincipals(tx, [id]) : 0;
      });
    } catch (error) {
      if (attempt >= ATTEMPTS || !wasDeadlock(error)) throw error;
      // Never the same wait: with a merge going on, trying again at once crosses it again.
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 130 * attempt));
    }
  }
}

/**
 * The people matching `where`, one transaction each: one that fails is reported and stays, and does
 * not keep the others, or the rest of the nightly cleanup, from going.
 */
export async function eraseEach(db: Database, where: ReturnType<typeof sql>, onError: (error: unknown) => void, batchSize = 100): Promise<number> {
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
