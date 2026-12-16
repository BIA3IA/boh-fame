import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "./client.ts";

/** Override with BOHFAME_MIGRATIONS_DIR when the migrate CLI is bundled (production image). */
export const MIGRATIONS_FOLDER =
  process.env.BOHFAME_MIGRATIONS_DIR ?? fileURLToPath(new URL("../migrations", import.meta.url));

export async function runMigrations(databaseUrl: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<void> {
  const { db, close } = createDb(databaseUrl, { max: 1 });
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await close();
  }
}
