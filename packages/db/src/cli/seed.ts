import { createDb } from "../client.ts";
import { clearGuessedPeople, flagListsWithOldDoses } from "../seed/bare-yields.ts";
import { removeSampleCatalog, seedCatalog, seedIngredients, seedTags } from "../seed/catalog.ts";
import { seedDemo, seedRegistry } from "../seed/index.ts";
import { seedOffCategories } from "../seed/off-categories.ts";
import { seedProviderMappings } from "../seed/provider-mappings.ts";
import { cleanStepPhotoMarkers } from "../seed/step-markers.ts";

/**
 * Without flags this is the production seed (deploy/entrypoint.sh runs `node dist/seed.js` at
 * every start): registry, taxonomy, ingredients, provider mappings, Open Food Facts categories, and the 18 synthetic recipes
 * of the `boh-fame` source deleted if present (docs/decisions.md, 18/12/2026).
 * `--sample-recipes` (what `pnpm db:seed` passes) inserts or realigns them instead, for
 * development and e2e tests. No environment variable decides it, so production needs no change.
 */
const sampleRecipes = process.argv.includes("--sample-recipes");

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
  let recipes: string;
  if (sampleRecipes) {
    const catalog = await seedCatalog(db);
    recipes = `Ricette di prova: ${catalog.created} nuove, ${catalog.revised} aggiornate, ${catalog.unchanged} invariate.`;
  } else {
    const removed = await removeSampleCatalog(db);
    recipes = `Ricette di prova eliminate: ${removed.recipes} (ruote aggiornate: ${removed.wheelPicks}).`;
  }
  const mappings = await seedProviderMappings(db);
  const categories = await seedOffCategories(db);
  const markers = await cleanStepPhotoMarkers(db);
  console.log(`Ingredienti: ${ingredients}. ${recipes} Associazioni prodotto–ingrediente dei provider: ${mappings}. Categorie di Open Food Facts: ${categories}. Numeri delle foto tolti dai passaggi: ${markers.versionIds.length} versioni, ${markers.draftIds.length} bozze.`);
  if (markers.versionIds.length || markers.draftIds.length) console.log(`Versioni ripulite: ${markers.versionIds.join(", ") || "nessuna"}. Bozze ripulite: ${markers.draftIds.join(", ") || "nessuna"}.`);
  const yields = await clearGuessedPeople(db);
  console.log(`Numeri senza unità tolti dalle persone: ${yields.versionIds.length} versioni, ${yields.draftIds.length} bozze, ${yields.selections} ricette nelle liste, ${yields.candidates} nelle stanze.`);
  if (yields.versionIds.length || yields.draftIds.length) console.log(`Versioni corrette: ${yields.versionIds.join(", ") || "nessuna"}. Bozze corrette: ${yields.draftIds.join(", ") || "nessuna"}.`);
  const oldDoses = await flagListsWithOldDoses(db);
  console.log(`Liste con le dosi di prima da rifare: ${oldDoses.length}.`);
  if (process.env.DEMO_MODE === "true") {
    await seedDemo(db);
    console.log("Registro fonti e dati demo inseriti.");
  } else {
    console.log("Registro fonti inserito. Dati demo saltati (DEMO_MODE non è true).");
  }
} finally {
  await close();
}
