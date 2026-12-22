import type { Database, Tx } from "@boh/db";
import { type SQL, sql } from "drizzle-orm";

const ATTEMPTS = 3;

/** Postgres ended this transaction to let another one go on: a deadlock, or two that can't be put in a row. */
const CROSSED = new Set<unknown>(["40P01", "40001"]);

function wasCrossed(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return CROSSED.has(e?.code) || CROSSED.has(e?.cause?.code);
}

/**
 * A transaction that runs again, up to three times in all, when Postgres ended it for having crossed
 * another one: nothing of it was written. Any other error goes up at once.
 *
 * `work` may run more than once, so it only reads and writes through `tx`: no calls to other
 * services, no files, nothing kept in memory (`enforceLimit` is fine: it counts a request once).
 *
 * Trying again is the net, not the rule: who writes takes the locks in the order of
 * docs/algoritmi/condivisione.md A.4 (house, calendar, pantry, room, list, recipe, rows, person).
 */
export async function inTransaction<T>(db: Database, work: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(work);
    } catch (error) {
      if (attempt >= ATTEMPTS || !wasCrossed(error)) throw error;
      // Never the same wait: two that crossed and start again together would cross again.
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 130 * attempt));
    }
  }
}

/** Who needs more than one of these takes them in this order, everywhere (condivisione.md A.4); the people come last. */
const LOCK_ORDER = ["houses", "calendars", "pantries", "rooms", "shopping_lists", "recipes"] as const;

/** Locks the rows of each table that match, table by table in the one order and by id within a table. */
export async function holdInOrder(tx: Tx, rows: { [T in (typeof LOCK_ORDER)[number]]?: SQL }): Promise<void> {
  for (const table of LOCK_ORDER) {
    const where = rows[table];
    if (where) await tx.execute(sql`select id from ${sql.identifier(table)} where ${where} order by id for update`);
  }
}

/**
 * The recipes a write is about to put on a meal, an option or a list, kept from being deleted until
 * it ends; the ones still there come back. Deleting a recipe takes the pantries and lists that use it
 * first, then the recipe, then the meals, options and list lines that point to it: so who writes has
 * its pantry, calendar and list before this call, and takes the recipes before those lines, all
 * together and by id. Editing a recipe waits for nobody here. What is read before this call may be about a recipe that has just gone.
 */
export async function holdRecipes(tx: Tx, ids: readonly (string | null | undefined)[]): Promise<Set<string>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  if (wanted.length === 0) return new Set();
  const rows = await tx.execute<{ id: string }>(sql`select id from recipes where id in (${sql.join(wanted.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for key share`);
  return new Set(rows.map((r) => r.id));
}
