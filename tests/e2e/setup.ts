import { createRequire } from "node:module";

/**
 * The importing tests together read more pages than a real source allows in a minute
 * (`recipe_sources.limits`, 6): their site is the local fixture server, so the pace is raised in the
 * test database for the run and put back at the end. `pnpm db:seed` puts it back too.
 */
const postgres = createRequire(new URL("../../packages/db/package.json", import.meta.url))("postgres");

export default async function setup() {
  const url = process.env.DATABASE_URL;
  // E2E_BASE_URL: a server started by someone else, with its own database.
  if (!url || process.env.E2E_BASE_URL) return;
  const sql = postgres(url, { max: 1 });
  const before = await sql`select key, limits->'rateLimitPerMinute' as pace from recipe_sources where limits ? 'rateLimitPerMinute'`;
  await sql`update recipe_sources set limits = jsonb_set(limits, '{rateLimitPerMinute}', '600') where limits ? 'rateLimitPerMinute'`;
  return async () => {
    for (const { key, pace } of before) await sql`update recipe_sources set limits = jsonb_set(limits, '{rateLimitPerMinute}', to_jsonb(${pace}::int)) where key = ${key}`;
    await sql.end();
  };
}
