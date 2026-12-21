import { type Tx } from "@boh/db";
import { sql } from "drizzle-orm";

/** Serialize the writes to the public catalogue: approvals, synonyms, merges and their undo. */
export async function lockVocabulary(tx: Tx) {
  await tx.execute(sql`select pg_advisory_xact_lock(913809)`);
}
