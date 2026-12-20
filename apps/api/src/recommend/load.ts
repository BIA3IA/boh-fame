import { schema as s, type Database } from "@boh/db";
import { tasteProfile, type CookedEntry, type TasteProfile } from "@boh/domain";
import { and, asc, eq, gte, inArray, isNotNull, or } from "drizzle-orm";

/** How far back a personal Sorprendimi looks at what was cooked and how it went. */
const TASTE_DAYS = 60;

/**
 * The principal's own cooking records of the last TASTE_DAYS days, plus every older one with a
 * feedback («non rifarei» means never, not for two months), with the main category of the
 * version cooked (first by slug, as on the cards). Only `principalId`'s rows are read. The
 * taste profile of Sorprendimi, of the picks of the day and of the personal wheel's fill (routes/wheel.ts).
 * What the engine in packages/domain/src/recommend reads about a person is loaded here
 * (docs/algoritmi/consigli.md, appendix A.5).
 */
export async function loadCooked(db: Database, principalId: string, now: Date): Promise<CookedEntry[]> {
  return (await loadCookedOf(db, [principalId], now)).get(principalId) ?? [];
}

/** `loadCooked` for several principals in one query (a room's table: appendix A.5), by principal. */
export async function loadCookedOf(db: Database, principalIds: readonly string[], now: Date): Promise<Map<string, CookedEntry[]>> {
  const out = new Map<string, CookedEntry[]>();
  if (principalIds.length === 0) return out;
  const since = new Date(now.getTime() - TASTE_DAYS * 86_400_000);
  const records = await db
    .select({ owner: s.cookingRecords.ownerPrincipalId, recipeId: s.cookingRecords.recipeId, versionId: s.cookingRecords.recipeVersionId, feedback: s.cookingRecords.feedback, cookedAt: s.cookingRecords.cookedAt })
    .from(s.cookingRecords)
    .where(and(inArray(s.cookingRecords.ownerPrincipalId, [...principalIds]), or(gte(s.cookingRecords.cookedAt, since), isNotNull(s.cookingRecords.feedback))));
  const versionIds = [...new Set(records.map((r) => r.versionId).filter((v): v is string => v !== null))];
  const category = new Map<string, string>();
  if (versionIds.length) {
    const tags = await db
      .select({ versionId: s.recipeVersionTags.recipeVersionId, slug: s.tags.slug })
      .from(s.recipeVersionTags)
      .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
      .where(and(inArray(s.recipeVersionTags.recipeVersionId, versionIds), eq(s.tags.type, "category")))
      .orderBy(asc(s.tags.slug));
    for (const t of tags) if (!category.has(t.versionId)) category.set(t.versionId, t.slug);
  }
  for (const r of records) {
    const list = out.get(r.owner) ?? [];
    list.push({ recipeId: r.recipeId, category: r.versionId ? (category.get(r.versionId) ?? null) : null, feedback: r.feedback, cookedAt: r.cookedAt });
    out.set(r.owner, list);
  }
  return out;
}

/**
 * Every recipe `principalId` ever cooked, with no time limit: the others are «mai provate» for
 * the untried quota (docs/algoritmi/consigli.md §7, decision 8; appendix A.5). Only ids, only
 * the principal's own rows. Deleted recipes (null id) are left out: they can't be proposed.
 */
export async function loadTried(db: Database, principalId: string): Promise<string[]> {
  return (await loadTriedOf(db, [principalId])).get(principalId) ?? [];
}

/** `loadTried` for several principals in one query, by principal. */
export async function loadTriedOf(db: Database, principalIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (principalIds.length === 0) return out;
  const rows = await db
    .selectDistinct({ owner: s.cookingRecords.ownerPrincipalId, recipeId: s.cookingRecords.recipeId })
    .from(s.cookingRecords)
    .where(and(inArray(s.cookingRecords.ownerPrincipalId, [...principalIds]), isNotNull(s.cookingRecords.recipeId)));
  for (const r of rows) {
    if (r.recipeId === null) continue;
    const list = out.get(r.owner) ?? [];
    list.push(r.recipeId);
    out.set(r.owner, list);
  }
  return out;
}

/**
 * The taste profile of Sorprendimi, the home and the wheel: what was cooked lately and how it
 * went (`loadCooked`), the favourites, and everything ever cooked (`loadTried`).
 */
export async function loadTaste(db: Database, principalId: string, favorites: Iterable<string>, now: Date): Promise<TasteProfile> {
  const [cooked, tried] = await Promise.all([loadCooked(db, principalId, now), loadTried(db, principalId)]);
  return tasteProfile(cooked, favorites, now, { tried });
}

/**
 * The taste profiles of a room's table (docs/algoritmi/consigli.md §6, appendix A.5): one per
 * principal, in the order given, from three queries filtered by `ownerPrincipalId IN (…)`
 * (cooking records, everything ever cooked, favourites). The caller passes only the members who
 * turned on «Usa i miei gusti» with an account: nobody else's rows are read.
 */
export async function loadTable(db: Database, principalIds: readonly string[], now: Date): Promise<TasteProfile[]> {
  if (principalIds.length === 0) return [];
  const [cooked, tried, favs] = await Promise.all([
    loadCookedOf(db, principalIds, now),
    loadTriedOf(db, principalIds),
    db
      .select({ principalId: s.favorites.principalId, recipeId: s.favorites.recipeId })
      .from(s.favorites)
      .where(inArray(s.favorites.principalId, [...principalIds])),
  ]);
  return principalIds.map((id) =>
    tasteProfile(
      cooked.get(id) ?? [],
      favs.filter((f) => f.principalId === id).map((f) => f.recipeId),
      now,
      { tried: tried.get(id) ?? [] },
    ),
  );
}
