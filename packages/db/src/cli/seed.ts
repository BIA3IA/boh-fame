import { createDb } from "../client.ts";
import { seedCatalog, seedIngredients, seedTags } from "../seed/catalog.ts";
import { seedDemo, seedRegistry } from "../seed/index.ts";
import { seedProviderMappings } from "../seed/provider-mappings.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL non impostata. Vedi README: eval \"$(scripts/dev-env.sh)\"");
  process.exit(1);
}
const { db, close } = createDb(url, { max: 1 });
try {
  await seedRegistry(db);
  await seedTags(db);
  const ingredients = await seedIngredients(db);
  const catalog = await seedCatalog(db);
  const mappings = await seedProviderMappings(db);
  console.log(
    `Ingredienti: ${ingredients}. Ricette: ${catalog.created} nuove, ${catalog.revised} aggiornate, ${catalog.unchanged} invariate. Associazioni prodotto–ingrediente dei provider: ${mappings}.`,
  );
  if (process.env.DEMO_MODE === "true") {
    await seedDemo(db);
    console.log("Registro fonti e dati demo inseriti.");
  } else {
    console.log("Registro fonti inserito. Dati demo saltati (DEMO_MODE non è true).");
  }
} finally {
  await close();
}
