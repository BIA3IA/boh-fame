import { TWO_STORES_DEFAULT, type TwoStoresPolicy } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { eq } from "drizzle-orm";

/** When this person wants to be told that two stores are worth it (docs/algoritmi/spesa.md §7.2). */
export async function twoStoresOf(db: Database, principalId: string): Promise<TwoStoresPolicy> {
  const t = s.twoStoresSettings;
  const [row] = await db
    .select({ enabled: t.enabled, minSavingCents: t.minSavingCents, maxDistanceMeters: t.maxDistanceMeters })
    .from(t)
    .where(eq(t.principalId, principalId));
  return row ?? TWO_STORES_DEFAULT;
}

export async function saveTwoStores(db: Database, principalId: string, policy: TwoStoresPolicy): Promise<void> {
  await db
    .insert(s.twoStoresSettings)
    .values({ principalId, ...policy })
    .onConflictDoUpdate({ target: s.twoStoresSettings.principalId, set: { ...policy, updatedAt: new Date() } });
}
