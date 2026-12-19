import { createHash } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import type { Database } from "../client.ts";
import { loadPublicIngredientsByKey } from "../ingredients.ts";
import * as s from "../schema.ts";
import { DEMO_IDS, DEMO_PRODUCTS, DEMO_STORES, demoUuid } from "./demo.ts";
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
      .onConflictDoUpdate({
        target: s.priceProviders.key,
        set: { name: p.name, notes: p.notes, policy: p.policy, capabilities: p.capabilities, updatedAt: sql`now()` },
      });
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

  await seedDemoPrices(db, demoProvider.id);
}

const sha1 = (v: string) => createHash("sha1").update(v).digest("hex");
const uuidFor = (key: string) => demoUuid(key, sha1);

/**
 * Demo products, mappings and observations in the two demo contexts. Needs the
 * canonical ingredients (seedIngredients) first. Ids are derived from keys:
 * running it again changes nothing.
 */
async function seedDemoPrices(db: Database, providerId: string): Promise<void> {
  const keys = [...new Set(DEMO_PRODUCTS.flatMap((p) => p.ingredients))];
  // Public approved ingredients, a merged key read as the one it went into (alimenti.md §3.6).
  const byKey = await loadPublicIngredientsByKey(db, keys);
  if (byKey.size === 0) throw new Error("Esegui prima seedIngredients: i prodotti demo si collegano agli ingredienti canonici");
  const ingredientId = new Map([...byKey].map(([key, i]) => [key, i.id]));

  const now = Date.now();
  const hoursAgo = (h: number) => new Date(now - h * 3_600_000);
  const daysFromNow = (d: number) => new Date(now + d * 86_400_000).toISOString();

  for (const p of DEMO_PRODUCTS) {
    const productId = uuidFor(`product:${p.key}`);
    await db
      .insert(s.products)
      .values({
        id: productId,
        providerId,
        externalId: `demo-${p.key}`,
        name: p.name,
        brand: p.brand,
        packageLabel: p.label,
        netQuantity: (p.net ?? p.usable).value,
        netUnit: (p.net ?? p.usable).unit,
        drainedQuantity: p.drained?.value ?? null,
        drainedUnit: p.drained?.unit ?? null,
        usableQuantity: p.usable.value,
        usableUnit: p.usable.unit,
        variableWeight: p.variableWeight ?? false,
        scope: "public",
      })
      .onConflictDoNothing();
    for (const key of p.ingredients) {
      const id = ingredientId.get(key);
      if (!id) throw new Error(`Ingrediente demo sconosciuto: ${key}`);
      await db.insert(s.productMatches).values({ productId, ingredientId: id, scope: "public", status: "approved" }).onConflictDoNothing();
    }
    const stores = [
      { store: "alfa", contextId: DEMO_IDS.contextAlfa, price: p.alfa, promo: p.alfaPromo, unavailable: false },
      { store: "beta", contextId: DEMO_IDS.contextBeta, price: p.beta, promo: p.betaPromo, unavailable: p.betaUnavailable ?? false },
    ];
    for (const st of stores) {
      // No observation = "prezzo mancante" in that store (spec §25.7).
      if (st.price === undefined || st.price === null) continue;
      const promotion =
        st.promo === "expired"
          ? { kind: "price_cut", priceCents: Math.round(st.price * 0.8), requiresLoyaltyCard: false, validFrom: daysFromNow(-10), validUntil: daysFromNow(-3), description: "Offerta −20% (scaduta)", modeled: true }
          : st.promo === "loyalty"
            ? { kind: "loyalty_price", priceCents: Math.round(st.price * 0.8), requiresLoyaltyCard: true, validFrom: daysFromNow(-1), validUntil: daysFromNow(30), description: "−20% con la carta fedeltà", modeled: true }
            : null;
      await db
        .insert(s.priceObservations)
        .values({
          id: uuidFor(`observation:${p.key}:${st.store}`),
          productId,
          contextId: st.contextId,
          priceCents: st.price,
          usableQuantity: p.usable.value,
          usableUnit: p.usable.unit,
          observedAt: hoursAgo(2),
          observedAtPrecision: "instant",
          sourceType: "demo",
          providerId,
          promotion,
          availability: st.unavailable ? "unavailable" : "available",
        })
        .onConflictDoNothing();
    }
  }

  // Demo pantry A: known, partial and unknown stock (spec §25.7).
  const lot = (key: string, extra: Partial<typeof s.pantryLots.$inferInsert>) => ({
    id: uuidFor(`lot:${key}`),
    pantryId: DEMO_IDS.pantryA,
    ingredientId: ingredientId.get(key)!,
    quantityState: "known" as const,
    ...extra,
  });
  await db
    .insert(s.pantryLots)
    .values([
      lot("spaghetti", { quantity: "200", unit: "g" }),
      lot("uovo", { quantity: "2", unit: "piece" }),
      lot("guanciale", { quantityState: "present_unknown" }),
      lot("sale-fino", { quantityState: "present_unknown" }),
    ])
    .onConflictDoNothing();
}
