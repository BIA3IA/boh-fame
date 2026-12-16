import { runMigrations } from "../migrate.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL non impostata. Vedi README: eval \"$(scripts/dev-env.sh)\"");
  process.exit(1);
}
await runMigrations(url);
console.log("Migrazioni applicate.");
