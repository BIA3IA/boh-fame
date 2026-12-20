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
  const since = new Date(now.getTime() - TASTE_DAYS * 86_400_000);
  const records = await db
    .select({ recipeId: s.cookingRecords.recipeId, versionId: s.cookingRecords.recipeVersionId, feedback: s.cookingRecords.feedback, cookedAt: s.cookingRecords.cookedAt })
    .from(s.cookingRecords)
    .where(and(eq(s.cookingRecords.ownerPrincipalId, principalId), or(gte(s.cookingRecords.cookedAt, since), isNotNull(s.cookingRecords.feedback))));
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
  return records.map((r) => ({
    recipeId: r.recipeId,
    category: r.versionId ? (category.get(r.versionId) ?? null) : null,
    feedback: r.feedback,
    cookedAt: r.cookedAt,
  }));
}

/**
 * Every recipe `principalId` ever cooked, with no time limit: the others are «mai provate» for
 * the untried quota (docs/algoritmi/consigli.md §7, decision 8; appendix A.5). Only ids, only
 * the principal's own rows. Deleted recipes (null id) are left out: they can't be proposed.
 */
export async function loadTried(db: Database, principalId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ recipeId: s.cookingRecords.recipeId })
    .from(s.cookingRecords)
    .where(and(eq(s.cookingRecords.ownerPrincipalId, principalId), isNotNull(s.cookingRecords.recipeId)));
  return rows.map((r) => r.recipeId).filter((id): id is string => id !== null);
}

/**
 * The taste profile of Sorprendimi, the home and the wheel: what was cooked lately and how it
 * went (`loadCooked`), the favourites, and everything ever cooked (`loadTried`).
 */
export async function loadTaste(db: Database, principalId: string, favorites: Iterable<string>, now: Date): Promise<TasteProfile> {
  const [cooked, tried] = await Promise.all([loadCooked(db, principalId, now), loadTried(db, principalId)]);
  return tasteProfile(cooked, favorites, now, { tried });
}
