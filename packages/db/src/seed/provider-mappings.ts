import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBarcode } from "@boh/domain";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../client.ts";
import { loadPublicIngredientsByKey } from "../ingredients.ts";
import * as s from "../schema.ts";
import { SEED_DATA_DIR } from "./catalog.ts";

const Unit = z.enum(["mg", "g", "kg", "ml", "cl", "l", "piece"]);

const isCanonicalGtin = (code: string) => {
  const parsed = parseBarcode(code);
  return parsed.ok && parsed.gtin === code;
};

/**
 * Reviewed product code → ingredient associations for a price provider
 * (spec §9.6). Nothing is matched automatically: a code that is not here,
 * or is here as "candidate", never gets prices.
 */
export const ProviderMappingFile = z.object({
  provider: z.string(),
  about: z.string(),
  /** The day the rows were last checked: a file changed later says so here. */
  reviewedAt: z.iso.date(),
  mappings: z.array(
    z.object({
      /** In its single form, with the right last digit: a typing mistake would be somebody else's product. */
      gtin: z.string().refine(isCanonicalGtin, "Codice a barre sbagliato, o non nella sua forma unica"),
      /** The provider's own product code, for providers that fetch by it (Esselunga). */
      externalCode: z.string().regex(/^[0-9A-Za-z_-]{1,32}$/).optional(),
      ingredient: z.string(),
      status: z.enum(["approved", "candidate", "rejected"]),
      name: z.string().min(1).max(160),
      brand: z.string().nullable(),
      packageLabel: z.string().min(1),
      usable: z.object({ value: z.string().regex(/^\d+(\.\d+)?$/), unit: Unit }),
      variableWeight: z.boolean().default(false),
      note: z.string(),
    }),
  ),
});
export type ProviderMappingFile = z.infer<typeof ProviderMappingFile>;

/** Upserts every mapping file in seed-data/provider-mappings. Returns the number of rows. */
export async function seedProviderMappings(db: Database, dir = join(SEED_DATA_DIR, "provider-mappings")): Promise<number> {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return 0;
  }
  let n = 0;
  for (const file of files) {
    n += await applyProviderMappings(db, ProviderMappingFile.parse(JSON.parse(readFileSync(join(dir, file), "utf8"))));
  }
  return n;
}

export async function applyProviderMappings(db: Database, data: ProviderMappingFile): Promise<number> {
  const reviewedAt = new Date(`${data.reviewedAt}T00:00:00Z`);
  const [provider] = await db.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, data.provider));
  if (!provider) throw new Error(`Provider sconosciuto nel file di associazioni: ${data.provider}`);
  const keys = [...new Set(data.mappings.map((m) => m.ingredient))];
  // Public approved ingredients, a merged key read as the one it went into (alimenti.md §3.6).
  const byKey = new Map([...(await loadPublicIngredientsByKey(db, keys))].map(([key, i]) => [key, i.id]));
  for (const m of data.mappings) {
    const ingredientId = byKey.get(m.ingredient);
    if (!ingredientId) throw new Error(`Ingrediente sconosciuto nel file di associazioni: ${m.ingredient}`);
    const row = {
      providerId: provider.id,
      gtin: m.gtin,
      externalCode: m.externalCode ?? null,
      ingredientId,
      status: m.status,
      name: m.name,
      brand: m.brand,
      packageLabel: m.packageLabel,
      usableQuantity: m.usable.value,
      usableUnit: m.usable.unit,
      variableWeight: m.variableWeight,
      reviewNote: m.note,
      reviewedAt: m.status === "candidate" ? null : reviewedAt,
    };
    // The provider's code now belongs to another barcode: the old row lets go of it first (one code, one row).
    if (m.externalCode) {
      await db
        .update(s.providerProductMappings)
        .set({ externalCode: null, status: "rejected", updatedAt: sql`now()` })
        .where(and(eq(s.providerProductMappings.providerId, provider.id), eq(s.providerProductMappings.externalCode, m.externalCode), ne(s.providerProductMappings.gtin, m.gtin)));
    }
    // The file is the reviewed record: re-seeding applies its decisions.
    await db
      .insert(s.providerProductMappings)
      .values(row)
      .onConflictDoUpdate({
        target: [s.providerProductMappings.providerId, s.providerProductMappings.gtin],
        set: { ...row, updatedAt: sql`now()` },
      });
  }
  // A code removed from the file is no longer approved.
  const listed = data.mappings.map((m) => m.gtin);
  await db
    .update(s.providerProductMappings)
    .set({ status: "rejected", updatedAt: sql`now()` })
    .where(
      and(
        eq(s.providerProductMappings.providerId, provider.id),
        listed.length ? sql`${s.providerProductMappings.gtin} not in ${listed}` : sql`true`,
        sql`${s.providerProductMappings.status} <> 'rejected'`,
      ),
    );
  return data.mappings.length;
}
