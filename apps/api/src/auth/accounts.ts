import type { AuthProvider } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import type { Deps, SessionPrincipal } from "../http/env.ts";
import { insertSession, principalExpiry } from "../security/session.ts";
import type { VerifiedIdentity } from "./oidc.ts";

/**
 * What signing in does (spec §17.1, docs/decisions.md "Account"):
 *
 * - identity unknown, guest session → the guest becomes the account (same data);
 * - identity unknown, no session or another account → a new, empty account;
 * - identity known, guest session → switch to that account and merge the guest's
 *   private data into it, in one transaction, then delete the empty guest;
 * - identity known, otherwise → switch to that account.
 *
 * The session token is always rotated (no fixation): the old session is revoked
 * and a new one is returned for the cookie.
 */

export type SignInResult = {
  principalId: string;
  token: string;
  sessionId: string;
  expiresAt: Date;
  outcome: "upgraded" | "created" | "signed_in" | "merged";
};

export async function completeSignIn(
  deps: Deps,
  provider: AuthProvider,
  identity: VerifiedIdentity,
  current: SessionPrincipal | null,
  at: Date,
): Promise<SignInResult> {
  return deps.db.transaction(async (tx) => {
    // Two simultaneous callbacks for the same identity must not both create an account.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`identity:${provider}:${identity.subject}`}))`);
    const [known] = await tx
      .select({ id: s.authIdentities.id, principalId: s.authIdentities.principalId })
      .from(s.authIdentities)
      .where(and(eq(s.authIdentities.provider, provider), eq(s.authIdentities.subject, identity.subject)));

    let principalId: string;
    let outcome: SignInResult["outcome"];
    if (known) {
      principalId = known.principalId;
      await tx.update(s.authIdentities).set({ email: identity.email, lastLoginAt: at }).where(eq(s.authIdentities.id, known.id));
      if (current?.kind === "guest" && current.principalId !== principalId) {
        await mergePrincipalInto(tx, current.principalId, principalId);
        outcome = "merged";
      } else {
        outcome = "signed_in";
      }
    } else if (current?.kind === "guest") {
      principalId = current.principalId;
      await tx.update(s.principals).set({ kind: "account" }).where(eq(s.principals.id, principalId));
      await tx.insert(s.authIdentities).values({ principalId, provider, subject: identity.subject, email: identity.email, lastLoginAt: at });
      outcome = "upgraded";
    } else {
      const [p] = await tx
        .insert(s.principals)
        .values({ kind: "account", lastActiveAt: at, expiresAt: principalExpiry(deps.config, "account", at) })
        .returning({ id: s.principals.id });
      principalId = p!.id;
      await tx.insert(s.preferences).values({ principalId });
      await tx.insert(s.authIdentities).values({ principalId, provider, subject: identity.subject, email: identity.email, lastLoginAt: at });
      outcome = "created";
    }

    await tx
      .update(s.principals)
      .set({ lastActiveAt: at, expiresAt: principalExpiry(deps.config, "account", at) })
      .where(eq(s.principals.id, principalId));
    // Rotation: whatever session the browser had stops working now.
    if (current) await tx.update(s.sessions).set({ revokedAt: at }).where(eq(s.sessions.id, current.sessionId));
    const issued = await insertSession(tx, deps.config, principalId, at);
    return { principalId, outcome, ...issued };
  });
}

type FkColumn = { table_name: string; column_name: string };

/** Every column with a foreign key to `target` (public schema), read from the catalog. */
async function referencingColumns(tx: Tx, target: "principals" | "recipes"): Promise<FkColumn[]> {
  const rows = await tx.execute<FkColumn>(sql`
    select cl.relname as table_name, a.attname as column_name
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join lateral unnest(c.conkey) as k(attnum) on true
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
    where c.contype = 'f' and n.nspname = 'public' and c.confrelid = ${`public.${target}`}::regclass
    order by 1, 2`);
  return [...rows];
}

async function repoint(tx: Tx, col: FkColumn, from: string, to: string) {
  await tx.execute(sql`update ${sql.identifier(col.table_name)} set ${sql.identifier(col.column_name)} = ${to} where ${sql.identifier(col.column_name)} = ${from}`);
}

/**
 * Moves every private row of `guestId` to `accountId`, then deletes the guest.
 *
 * Explicit rules (spec §17.1): favorites are united (duplicates dropped); the
 * account keeps its preferences; pantries, lists and stores stay separate (never
 * summed: they could be copies of the same goods); the same source recipe saved
 * on both sides becomes one recipe whose history holds both versions (no
 * duplicate, nothing lost). Every other column that references a principal or
 * a recipe is re-pointed generically from the catalog, so tables added by later
 * milestones follow without changes here; a unique conflict there aborts the
 * whole sign-in instead of losing data.
 */
export async function mergePrincipalInto(tx: Tx, guestId: string, accountId: string) {
  // 1. Same recipe on both sides (same canonical URL or same source id): fold the guest copy into the account's.
  const pairs = await tx.execute<{ guest_id: string; account_id: string }>(sql`
    select distinct on (g.id) g.id as guest_id, a.id as account_id
    from recipes g
    join recipes a on a.owner_principal_id = ${accountId}
      and ((g.canonical_url is not null and a.canonical_url = g.canonical_url)
        or (g.external_id is not null and a.source_id = g.source_id and a.external_id = g.external_id))
    where g.owner_principal_id = ${guestId}
    order by g.id, a.created_at`);
  const recipeRefs = (await referencingColumns(tx, "recipes")).filter(
    (c) => !(c.table_name === "favorites" && c.column_name === "recipe_id") && !(c.table_name === "recipe_versions" && c.column_name === "recipe_id"),
  );
  for (const { guest_id: g, account_id: a } of pairs) {
    const [{ max } = { max: 0 }] = await tx.execute<{ max: number }>(
      sql`select coalesce(max(revision), 0)::int as max from recipe_versions where recipe_id = ${a}`,
    );
    // Guest revisions are appended after the account's, ids unchanged (anything citing a version still works).
    await tx.execute(sql`update recipe_versions set recipe_id = ${a}, revision = revision + ${max} where recipe_id = ${g}`);
    // The most recently changed copy becomes the current version.
    await tx.execute(sql`
      update recipes a set
        current_version_id = case when g.updated_at > a.updated_at then g.current_version_id else a.current_version_id end,
        slug = case when g.updated_at > a.updated_at then g.slug else a.slug end,
        version = a.version + 1,
        updated_at = now()
      from recipes g where a.id = ${a} and g.id = ${g}`);
    await tx.execute(sql`
      delete from favorites f where f.recipe_id = ${g}
        and exists (select 1 from favorites x where x.principal_id = f.principal_id and x.recipe_id = ${a})`);
    await tx.execute(sql`update favorites set recipe_id = ${a} where recipe_id = ${g}`);
    for (const col of recipeRefs) await repoint(tx, col, g, a);
    await tx.execute(sql`delete from recipes where id = ${g}`);
  }

  // 2. Rows whose uniqueness includes the principal.
  await tx.execute(sql`
    delete from favorites f where f.principal_id = ${guestId}
      and exists (select 1 from favorites x where x.principal_id = ${accountId} and x.recipe_id = f.recipe_id)`);
  await tx.execute(sql`
    delete from ingredient_aliases g where g.owner_principal_id = ${guestId}
      and exists (select 1 from ingredient_aliases x where x.owner_principal_id = ${accountId}
        and x.alias_normalized = g.alias_normalized and x.ingredient_id = g.ingredient_id)`);
  // Same line corrected on both sides (alimenti.md §3.4): the account's correction wins.
  await tx.execute(sql`
    delete from recipe_ingredient_corrections g where g.principal_id = ${guestId}
      and exists (select 1 from recipe_ingredient_corrections x where x.principal_id = ${accountId}
        and x.recipe_ingredient_id = g.recipe_ingredient_id)`);
  // Same link saved as a bookmark on both sides (one per link and owner): the account's stays.
  await tx.execute(sql`
    delete from recipe_bookmarks g where g.owner_principal_id = ${guestId}
      and exists (select 1 from recipe_bookmarks x where x.owner_principal_id = ${accountId} and x.url = g.url)`);
  // Same product matched to the same ingredient on both sides: the account's match wins.
  await tx.execute(sql`
    delete from product_matches g where g.owner_principal_id = ${guestId}
      and exists (select 1 from product_matches x where x.owner_principal_id = ${accountId}
        and x.product_id = g.product_id and x.ingredient_id = g.ingredient_id)`);
  // Cooking progress on the same revision on both sides: the most recently updated one wins.
  await tx.execute(sql`
    delete from cooking_progress g where g.principal_id = ${guestId}
      and exists (select 1 from cooking_progress x where x.principal_id = ${accountId}
        and x.recipe_version_id = g.recipe_version_id and x.updated_at >= g.updated_at)`);
  await tx.execute(sql`
    delete from cooking_progress a where a.principal_id = ${accountId}
      and exists (select 1 from cooking_progress g where g.principal_id = ${guestId}
        and g.recipe_version_id = a.recipe_version_id)`);
  // "Ho cucinato" operation ids are random per browser; a shared one would be the same operation.
  await tx.execute(sql`
    delete from cooking_records g where g.owner_principal_id = ${guestId}
      and exists (select 1 from cooking_records x where x.owner_principal_id = ${accountId}
        and x.operation_id = g.operation_id)`);
  // Same room on both sides (room_members is unique per room and principal): one membership
  // survives. The host's row wins, so the room keeps its host; otherwise the account's.
  await tx.execute(sql`
    delete from room_members a where a.principal_id = ${accountId} and a.role = 'member'
      and exists (select 1 from room_members g where g.principal_id = ${guestId}
        and g.room_id = a.room_id and g.role = 'host')`);
  await tx.execute(sql`
    delete from room_members g where g.principal_id = ${guestId}
      and exists (select 1 from room_members a where a.principal_id = ${accountId}
        and a.room_id = g.room_id)`);
  // One calendar per person (calendario.md A.1): the account keeps its own and the guest's meals
  // move into it. A guest only has one if it was an account once; no sign-in path makes that today.
  await tx.execute(sql`
    update meals set calendar_id = a.id
    from calendars g, calendars a
    where meals.calendar_id = g.id and g.owner_principal_id = ${guestId} and a.owner_principal_id = ${accountId}`);
  await tx.execute(sql`
    delete from calendars g where g.owner_principal_id = ${guestId}
      and exists (select 1 from calendars a where a.owner_principal_id = ${accountId})`);
  const [accountPrefs] = await tx.select({ id: s.preferences.principalId }).from(s.preferences).where(eq(s.preferences.principalId, accountId));
  if (accountPrefs) await tx.delete(s.preferences).where(eq(s.preferences.principalId, guestId));
  // Idempotency keys are per principal and short-lived: replaying them across principals makes no sense.
  await tx.delete(s.idempotencyRecords).where(eq(s.idempotencyRecords.principalId, guestId));

  // Only accounts have an AI key, and one encrypted for the guest would not open for the account
  // (docs/algoritmi/chiavi-ai.md §2): it is typed again, never moved.
  await tx.delete(s.aiProviderKeys).where(eq(s.aiProviderKeys.principalId, guestId));

  // 3. Everything else that belongs to the guest. Sessions and identities die with the guest.
  const skip = new Set(["sessions.principal_id", "auth_identities.principal_id"]);
  for (const col of await referencingColumns(tx, "principals")) {
    if (skip.has(`${col.table_name}.${col.column_name}`)) continue;
    await repoint(tx, col, guestId, accountId);
  }
  await tx.delete(s.principals).where(eq(s.principals.id, guestId));
}
