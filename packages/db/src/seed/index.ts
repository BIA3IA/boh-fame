import { sql } from "drizzle-orm";
import type { Database } from "../client.ts";
import * as s from "../schema.ts";
import { DEMO_IDS, DEMO_STORES } from "./demo.ts";
import { PRICE_PROVIDERS, RECIPE_SOURCES } from "./registry.ts";

/** Registry rows are needed in every environment, demo or not. */
export async function seedRegistry(db: Database): Promise<void> {
  for (const src of RECIPE_SOURCES) {
    await db
      .insert(s.recipeSources)
      .values(src)
      .onConflictDoUpdate({
        target: s.recipeSources.key,
        // The registry in code is the policy of record (docs/sources.md): re-seeding applies
        // status and permission changes decided there. Guests can never change it.
        set: {
          name: src.name,
          allowedHosts: src.allowedHosts,
          status: src.status,
          permissions: src.permissions,
          limits: src.limits,
          rightsReference: src.rightsReference,
          reviewedAt: src.reviewedAt,
          parserVersion: src.parserVersion,
          updatedAt: sql`now()`,
        },
      });
  }
  for (const p of PRICE_PROVIDERS) {
    await db
      .insert(s.priceProviders)
      .values(p)
      .onConflictDoUpdate({ target: s.priceProviders.key, set: { name: p.name, notes: p.notes, updatedAt: sql`now()` } });
  }
}

/** Synthetic data for development and demo deploys only. */
export async function seedDemo(db: Database): Promise<void> {
  const [demoProvider] = await db.select().from(s.priceProviders).where(sql`${s.priceProviders.key} = 'demo'`);
  if (!demoProvider) throw new Error("Esegui prima seedRegistry");

  await db.insert(s.retailers).values({ id: DEMO_IDS.retailer, name: "Catena Demo" }).onConflictDoNothing();
  for (const store of DEMO_STORES) {
    await db.insert(s.stores).values({ ...store, retailerId: DEMO_IDS.retailer }).onConflictDoNothing();
  }
  await db
    .insert(s.salesContexts)
    .values([
      { id: DEMO_IDS.contextAlfa, providerId: demoProvider.id, storeId: DEMO_IDS.storeAlfa, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "demo" },
      { id: DEMO_IDS.contextBeta, providerId: demoProvider.id, storeId: DEMO_IDS.storeBeta, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "demo" },
    ])
    .onConflictDoNothing();

  // Two principals to exercise isolation (spec §25.7). They have no session tokens:
  // nobody can log in as them; tests create their own sessions.
  const farFuture = new Date("2099-01-01T00:00:00Z");
  await db
    .insert(s.principals)
    .values([
      { id: DEMO_IDS.principalA, kind: "guest", expiresAt: farFuture },
      { id: DEMO_IDS.principalB, kind: "guest", expiresAt: farFuture },
    ])
    .onConflictDoNothing();
  await db
    .insert(s.pantries)
    .values([
      { id: DEMO_IDS.pantryA, ownerPrincipalId: DEMO_IDS.principalA, name: "Casa (demo A)" },
      { id: DEMO_IDS.pantryB, ownerPrincipalId: DEMO_IDS.principalB, name: "Da Tommi (demo B)" },
    ])
    .onConflictDoNothing();
}
