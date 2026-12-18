import { schema as s, type Tx } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import { AppError } from "../http/errors.ts";

/** Private stores of one person, written by hand or chosen nearby: 50 in all (spec §20.5). */
export const MAX_PRIVATE_STORES = 50;

/** One person's store changes, one at a time (until the transaction ends). */
export async function lockPrivateStores(tx: Tx, principalId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stores:${principalId}`}))`);
}

/**
 * Checks the cap, counting private sales contexts: a store chosen nearby is public and
 * has no owner, so counting stores would miss it. Call under lockPrivateStores, in the
 * transaction that then creates the context.
 */
export async function assertRoomForPrivateStore(tx: Tx, principalId: string): Promise<void> {
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(s.salesContexts)
    .where(and(eq(s.salesContexts.ownerPrincipalId, principalId), eq(s.salesContexts.scope, "private")));
  if (n >= MAX_PRIVATE_STORES) {
    throw new AppError(409, "LIMIT_REACHED", `Hai già ${MAX_PRIVATE_STORES} negozi tuoi: non possiamo aggiungerne altri.`);
  }
}
