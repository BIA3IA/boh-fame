import { schema as s, type Database, type Tx } from "@boh/db";
import { and, asc, eq } from "drizzle-orm";
import type { ContextRow } from "./visibility.ts";

type Db = Database | Tx;

/** The chains whose card this person has. */
export async function cardsOf(db: Db, principalId: string): Promise<string[]> {
  const rows = await db.select({ id: s.loyaltyCards.retailerId }).from(s.loyaltyCards).where(eq(s.loyaltyCards.principalId, principalId)).orderBy(asc(s.loyaltyCards.retailerId));
  return rows.map((r) => r.id);
}

/**
 * Whether prices with the card count in this store: who computes has the card of its chain
 * (docs/algoritmi/spesa.md §6.5). `asked` is a guest's switch: an account's cards are the only ones
 * that count for it, whatever a request or an old list says.
 */
export async function hasCard(db: Db, principalId: string | null, ctx: ContextRow | null, asked = false): Promise<boolean> {
  if (!principalId) return asked;
  if (!ctx?.retailer) return false;
  const mine = and(eq(s.loyaltyCards.principalId, principalId), eq(s.loyaltyCards.retailerId, ctx.retailer.id));
  return (await db.select({ id: s.loyaltyCards.retailerId }).from(s.loyaltyCards).where(mine)).length > 0;
}

/** The names of those chains, for the person's export. */
export async function exportCards(db: Db, principalId: string) {
  return db
    .select({ retailerName: s.retailers.name, createdAt: s.loyaltyCards.createdAt })
    .from(s.loyaltyCards)
    .innerJoin(s.retailers, eq(s.retailers.id, s.loyaltyCards.retailerId))
    .where(eq(s.loyaltyCards.principalId, principalId))
    .orderBy(asc(s.retailers.name));
}
