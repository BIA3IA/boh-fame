import { createRequire } from "node:module";
import type { FullConfig } from "@playwright/test";
import { INGEST_TOKEN } from "./ingest-token.ts";

/**
 * The importing tests together read more pages than a real source allows in a minute
 * (`recipe_sources.limits`, 6): their site is the local fixture server, so the pace is raised in the
 * test database for the run and put back at the end. `pnpm db:seed` puts it back too.
 */
const postgres = createRequire(new URL("../../packages/db/package.json", import.meta.url))("postgres");

/** The made-up price list of one chain: the shops near «Borgo Finto» of the others have no prices. */
async function sendPriceList(baseURL: string) {
  const list = { chain: "Esselunga", readId: "e2e" };
  const post = async (path: string, body: object) => {
    const res = await fetch(`${baseURL}/api/v1/ingest/chains/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${INGEST_TOKEN}` },
      body: JSON.stringify({ ...list, ...body }),
    });
    if (!res.ok) throw new Error(`price list: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const readDay = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Rome" });
  const { stored } = await post("prices", {
    readDay,
    products: [
      { externalId: "spaghetti", name: "Spaghetti 500 g", brand: null, packageQuantity: { value: "500", unit: "g" }, priceCents: 109 },
      { externalId: "burro", name: "Burro 250 g", brand: null, packageQuantity: { value: "250", unit: "g" }, priceCents: 279, offer: { priceCents: 199, card: false, until: null } },
    ],
  });
  await post("finish", { stored });
}

export default async function setup(config: FullConfig) {
  const url = process.env.DATABASE_URL;
  // E2E_BASE_URL: a server started by someone else, with its own database.
  if (!url || process.env.E2E_BASE_URL) return;
  const sql = postgres(url, { max: 1 });
  const before = await sql`select key, limits->'rateLimitPerMinute' as pace from recipe_sources where limits ? 'rateLimitPerMinute'`;
  await sql`update recipe_sources set limits = jsonb_set(limits, '{rateLimitPerMinute}', '600') where limits ? 'rateLimitPerMinute'`;
  await sendPriceList(config.projects[0]!.use.baseURL!);
  return async () => {
    for (const { key, pace } of before) await sql`update recipe_sources set limits = jsonb_set(limits, '{rateLimitPerMinute}', to_jsonb(${pace}::int)) where key = ${key}`;
    await sql.end();
  };
}
