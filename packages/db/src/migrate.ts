import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb, type Database } from "./client.ts";

/** Override with BOHFAME_MIGRATIONS_DIR when the migrate CLI is bundled (production image). */
export const MIGRATIONS_FOLDER =
  process.env.BOHFAME_MIGRATIONS_DIR ?? fileURLToPath(new URL("../migrations", import.meta.url));

export async function runMigrations(databaseUrl: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<void> {
  const { db, close } = createDb(databaseUrl, { max: 1 });
  try {
    await migrate(db, { migrationsFolder });
    await letForeignKeysWait(db);
  } finally {
    await close();
  }
}

/**
 * Every foreign key becomes `DEFERRABLE INITIALLY IMMEDIATE`: checked after each statement as before,
 * unless a transaction asks to wait (`set constraints all deferred`), as the deletion of an account
 * does (apps/api/src/principals.ts). Drizzle cannot say it in the schema, so it is done here, after the
 * migrations, for the keys of any migration to come too. Each on its own: a change to a table waits
 * for who is using it, and must not hold the others meanwhile. Nothing is rewritten or checked again.
 */
export async function letForeignKeysWait(db: Database): Promise<void> {
  const rows = await db.execute<{ schema: string; table: string; name: string }>(sql`
    select n.nspname as schema, t.relname as table, c.conname as name
    from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace
    where c.contype = 'f' and not c.condeferrable and n.nspname = 'public'
    order by t.relname, c.conname`);
  for (const r of rows) {
    await db.execute(sql`alter table ${sql.identifier(r.schema)}.${sql.identifier(r.table)} alter constraint ${sql.identifier(r.name)} deferrable initially immediate`);
  }
}
