import { effectiveIngredients, schema as s, type Database } from "@boh/db";
import { addDays, EXPIRY_WEIGHTS, expiryIndex, tasteProfile, type CookedEntry, type ExpiryIndex, type PantryExpiry, type TasteProfile } from "@boh/domain";
import { and, asc, between, eq, gte, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { pantryVisible } from "../houses/access.ts";
import { notFound } from "../http/errors.ts";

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

/**
 * What of a pantry is to be used soon (docs/algoritmi/consigli.md §5.5): its lots with a written
 * date within [from, to + 3], not finished, plus the required ingredients of the candidate recipes
 * when there is at least one. The caller has already checked that `principalId` can read the pantry.
 */
export async function loadExpiring(
  db: Database,
  principalId: string,
  pantryId: string | null,
  from: string,
  to: string,
  versionIds: string[],
): Promise<{ expiring: PantryExpiry[]; requiredByVersion: Map<string, string[]> }> {
  const requiredByVersion = new Map<string, string[]>();
  if (!pantryId || versionIds.length === 0) return { expiring: [], requiredByVersion };

  const eff = effectiveIngredients(principalId);
  const lots = await db
    .select({ ingredientId: eff.id, name: eff.canonicalName, expiresOn: s.pantryLots.expiresOn })
    .from(s.pantryLots)
    .innerJoin(eff, eq(eff.sourceId, s.pantryLots.ingredientId))
    .where(
      and(
        eq(s.pantryLots.pantryId, pantryId),
        ne(s.pantryLots.quantityState, "absent"),
        isNotNull(s.pantryLots.expiresOn),
        between(s.pantryLots.expiresOn, from, addDays(to, EXPIRY_WEIGHTS.withinDays)),
      ),
    );
  if (lots.length === 0) return { expiring: [], requiredByVersion };

  // Include accepted parent family ids so e.g. expiring «latte intero» matches a recipe using «latte».
  const lotIds = [...new Set(lots.map((l) => l.ingredientId))];
  const parents = await db
    .select({ id: s.ingredients.id, parentId: s.ingredients.parentId, accepted: s.ingredients.acceptedByParent })
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.id, lotIds), isNotNull(s.ingredients.parentId)));
  const parentOf = new Map<string, string>();
  for (const p of parents) if (p.accepted && p.parentId) parentOf.set(p.id, p.parentId);

  const expiring: PantryExpiry[] = [];
  for (const l of lots) {
    if (!l.expiresOn) continue;
    expiring.push({ ingredientId: l.ingredientId, name: l.name, expiresOn: l.expiresOn });
    const parentId = parentOf.get(l.ingredientId);
    if (parentId) expiring.push({ ingredientId: parentId, lotIngredientId: l.ingredientId, name: l.name, expiresOn: l.expiresOn });
  }

  const lines = await db
    .select({ versionId: s.recipeIngredients.recipeVersionId, ingredientId: eff.id })
    .from(s.recipeIngredients)
    .innerJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
    .where(
      and(
        inArray(s.recipeIngredients.recipeVersionId, versionIds),
        eq(s.recipeIngredients.optional, false),
        isNull(s.recipeIngredients.alternativeGroup),
      ),
    );
  for (const line of lines) {
    const list = requiredByVersion.get(line.versionId) ?? [];
    list.push(line.ingredientId);
    requiredByVersion.set(line.versionId, list);
  }
  return { expiring, requiredByVersion };
}

/** `loadExpiring` for one day and as the engine reads it: undefined when nothing is to be used soon. */
export async function loadSoon(db: Database, principalId: string, pantryId: string, day: string, versionIds: string[]): Promise<{ soon: ExpiryIndex | undefined; requiredByVersion: Map<string, string[]> }> {
  const { expiring, requiredByVersion } = await loadExpiring(db, principalId, pantryId, day, day, versionIds);
  return { soon: expiring.length ? expiryIndex(expiring, day) : undefined, requiredByVersion };
}

/** The pantry someone asks the ideas with: 404 for one they can't read. */
export async function requireIdeasPantry(db: Database, principalId: string, pantryId: string): Promise<void> {
  const [row] = await db.select({ id: s.pantries.id }).from(s.pantries).where(and(eq(s.pantries.id, pantryId), pantryVisible(principalId)));
  if (!row) throw notFound();
}
