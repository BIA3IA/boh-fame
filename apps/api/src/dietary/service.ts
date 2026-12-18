import type { DietaryCheck, DietaryProfile } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { isEmptyConstraints, recipeCompatibility, type CompatibilityRecipe, type RoomConstraintSet } from "@boh/domain";
import { and, asc, eq, inArray } from "drizzle-orm";

type Db = Database | Tx;

/**
 * Allergies and foods a person doesn't eat (spec §9.7): private to an account,
 * always read for the session's own principal. Every one of them is a hard
 * constraint; "compatible" means "according to the available data".
 */
export interface DietaryProfileData {
  constraints: RoomConstraintSet;
  /** Names of the avoided ingredients, to recognise them in unrecognised lines too. */
  names: Array<{ id: string; name: string }>;
}

export async function loadDietaryProfile(db: Db, principalId: string): Promise<DietaryProfile> {
  const [pref] = await db.select({ allergens: s.preferences.allergens }).from(s.preferences).where(eq(s.preferences.principalId, principalId));
  const avoided = await db
    .select({ id: s.ingredients.id, name: s.ingredients.canonicalName })
    .from(s.avoidedIngredients)
    .innerJoin(s.ingredients, eq(s.ingredients.id, s.avoidedIngredients.ingredientId))
    .where(eq(s.avoidedIngredients.principalId, principalId))
    .orderBy(asc(s.ingredients.canonicalName));
  return { allergens: pref?.allergens ?? [], avoidedIngredients: avoided };
}

/** The profile as constraints, or null for guests and for an empty profile (nothing to check). */
export async function dietaryConstraintsOf(db: Db, accountId: string | null): Promise<DietaryProfileData | null> {
  if (!accountId) return null;
  const profile = await loadDietaryProfile(db, accountId);
  const constraints: RoomConstraintSet = {
    diet: null,
    excludedIngredientIds: profile.avoidedIngredients.map((i) => i.id).sort(),
    allergens: [...profile.allergens].sort(),
  };
  if (isEmptyConstraints(constraints)) return null;
  return { constraints, names: profile.avoidedIngredients };
}

/**
 * Lines, ingredient keys, allergens and diet attributes of some revisions, for
 * compatibility (spec §9.7). One query for the lines, one for the tags.
 */
export async function compatibilityData(db: Db, versionIds: string[]): Promise<Map<string, CompatibilityRecipe>> {
  const out = new Map<string, CompatibilityRecipe>();
  if (versionIds.length === 0) return out;
  const unique = [...new Set(versionIds)];
  const rows = await db
    .select({
      versionId: s.recipeIngredients.recipeVersionId,
      rawText: s.recipeIngredients.rawText,
      name: s.recipeIngredients.name,
      ingredientId: s.recipeIngredients.ingredientId,
      optional: s.recipeIngredients.optional,
      alternativeGroup: s.recipeIngredients.alternativeGroup,
      key: s.ingredients.key,
      canonicalName: s.ingredients.canonicalName,
      allergens: s.ingredients.allergens,
      mayContain: s.ingredients.mayContain,
    })
    .from(s.recipeIngredients)
    .leftJoin(s.ingredients, eq(s.ingredients.id, s.recipeIngredients.ingredientId))
    .where(inArray(s.recipeIngredients.recipeVersionId, unique))
    .orderBy(asc(s.recipeIngredients.recipeVersionId), asc(s.recipeIngredients.position));
  const attrs = await db
    .select({ v: s.recipeVersionTags.recipeVersionId, slug: s.tags.slug })
    .from(s.recipeVersionTags)
    .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
    .where(and(inArray(s.recipeVersionTags.recipeVersionId, unique), eq(s.tags.type, "attribute")));
  for (const v of unique) out.set(v, { attributes: [], lines: [] });
  for (const a of attrs) (out.get(a.v)!.attributes as string[]).push(a.slug);
  for (const r of rows) {
    const resolved = r.ingredientId !== null && r.key !== null;
    (out.get(r.versionId)!.lines as CompatibilityRecipe["lines"][number][]).push({
      ingredientId: resolved ? r.ingredientId : null,
      ingredientKey: resolved ? r.key : null,
      name: resolved ? r.canonicalName! : r.name,
      optional: r.optional,
      alternativeGroup: r.alternativeGroup,
      allergens: resolved ? r.allergens : null,
      mayContain: resolved ? (r.mayContain ?? []) : [],
      // The line as written: "olio di arachidi" says more than "olio di semi".
      text: `${r.name} ${r.rawText}`,
    });
  }
  return out;
}

/** The profile against some revisions: one check per version id. */
export async function dietaryChecks(db: Db, versionIds: string[], profile: DietaryProfileData): Promise<Map<string, DietaryCheck>> {
  const data = await compatibilityData(db, versionIds);
  const out = new Map<string, DietaryCheck>();
  for (const [v, recipe] of data) out.set(v, recipeCompatibility(recipe, profile.constraints, { excludedNames: profile.names }));
  return out;
}
