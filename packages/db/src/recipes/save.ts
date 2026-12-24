import { createHash } from "node:crypto";
import type { RecipeInputParsed } from "@boh/contracts";
import { aliasNameOf, canLearnPrivateAlias, normalizeIngredientName, withoutGuessedPeople } from "@boh/domain";
import { and, eq, or, sql } from "drizzle-orm";
import type { Tx } from "../client.ts";
import { holdVocabulary, loadEffectiveIngredients } from "../ingredients.ts";
import * as s from "../schema.ts";
import { resolveIngredientLines } from "./resolve.ts";

/** Stable hash of a revision's content: detects re-imports without changes. */
export function recipeContentHash(input: RecipeInputParsed): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export function slugify(title: string): string {
  const slug = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "ricetta";
}

export interface SaveVersionArgs {
  recipeId: string;
  revision: number;
  input: RecipeInputParsed;
  /** Owner scope for private aliases; null for the public catalog. */
  principalId: string | null;
  /**
   * The revision is readable by everyone (imports, own recipes with «Privata» off): its lines use
   * public approved ingredients only, never the author's private or pending ones (alimenti.md §3.4).
   */
  publicRecipe?: boolean;
  author?: string | null;
  imageUrl?: string | null;
  imageAlt?: string | null;
  provenance?: Record<string, unknown>;
}

/**
 * Insert one immutable revision with its lines, steps and tags, and point the
 * recipe at it. Lines without a chosen ingredient go through the matcher
 * (alimenti.md §6), which never approves a guess; an explicit choice counts as
 * confirmed.
 */
export async function saveRecipeVersion(tx: Tx, args: SaveVersionArgs): Promise<string> {
  const { input } = args;
  await holdVocabulary(tx);
  const ingredientsOf = args.publicRecipe ? null : args.principalId;
  const resolutions = await resolveIngredientLines(tx, input.ingredients, args.principalId, { publicRecipe: args.publicRecipe ?? false });
  // A chosen ingredient is stored as what it reads as: a merged one as its target. Someone
  // else's private one, or a broken redirect, counts as not chosen (alimenti.md §3.4, §3.6).
  const chosen = await loadEffectiveIngredients(
    tx,
    input.ingredients.map((l) => l.ingredientId).filter((v): v is string => v !== null),
    ingredientsOf,
  );

  // A page opened before the change, or an older draft, can still send «32» as people.
  const made = withoutGuessedPeople(input.yield);
  const [version] = await tx
    .insert(s.recipeVersions)
    .values({
      recipeId: args.recipeId,
      revision: args.revision,
      title: input.title,
      description: input.description,
      author: args.author ?? null,
      yieldRaw: made.raw,
      yieldKind: made.kind,
      yieldValue: made.value,
      prepMinutes: input.times.prepMinutes,
      cookMinutes: input.times.cookMinutes,
      restMinutes: input.times.restMinutes,
      activeMinutes: input.times.activeMinutes,
      totalMinutes: input.times.totalMinutes,
      totalIsDerived: input.times.totalIsDerived,
      difficulty: input.difficulty,
      imageUrl: args.imageUrl ?? null,
      imageAlt: args.imageAlt ?? null,
      provenance: args.provenance ?? {},
      contentHash: recipeContentHash(input),
      createdByPrincipalId: args.principalId,
    })
    .returning({ id: s.recipeVersions.id });
  const versionId = version!.id;

  const learnedAliases: Array<{ aliasNormalized: string; ingredientId: string }> = [];
  const learnedSeen = new Set<string>();
  await tx.insert(s.recipeIngredients).values(
    input.ingredients.map((l, position) => {
      const r = resolutions[position]!;
      const picked = l.ingredientId !== null ? (chosen.get(l.ingredientId) ?? null) : null;
      const choice = picked?.id ?? null;
      // An explicit choice becomes a private alias for the person, except after an allergen
      // warning or when the catalogue already matched it on its own (alimenti.md §3.4, §6.5, §6.7).
      if (args.principalId && picked && !(r.status === "inferred" && r.ingredient?.id === picked.id)) {
        const aliasNormalized = normalizeIngredientName(aliasNameOf(l));
        const dedupeKey = `${aliasNormalized}\0${picked.id}`;
        if (
          aliasNormalized.length >= 2 &&
          aliasNormalized.length <= 80 &&
          !learnedSeen.has(dedupeKey) &&
          canLearnPrivateAlias(`${l.name} ${l.rawText}`, picked)
        ) {
          learnedSeen.add(dedupeKey);
          learnedAliases.push({ aliasNormalized, ingredientId: picked.id });
        }
      }
      return {
        recipeVersionId: versionId,
        position,
        section: l.section,
        rawText: l.rawText,
        name: l.name,
        ingredientId: choice ?? r.ingredient?.id ?? null,
        resolutionStatus: choice ? ("confirmed" as const) : r.status,
        // How the row reached its ingredient and which matcher read it (alimenti.md §6.6).
        matchMethod: choice ? ("person" as const) : r.method,
        matcherVersion: r.matcherVersion,
        quantityKind: l.quantityKind,
        quantityMin: l.quantityMin,
        quantityMax: l.quantityMax,
        unit: l.unit,
        unitText: l.unitText,
        preparationNote: l.preparationNote,
        optional: l.optional,
        alternativeGroup: l.alternativeGroup,
        scaling: l.scaling,
      };
    }),
  );

  if (args.principalId && learnedAliases.length > 0) {
    await tx
      .insert(s.ingredientAliases)
      .values(
        learnedAliases.map((a) => ({
          aliasNormalized: a.aliasNormalized,
          locale: "it",
          ingredientId: a.ingredientId,
          scope: "private" as const,
          ownerPrincipalId: args.principalId,
          status: "approved" as const,
          kind: null,
          source: "utente" as const,
        })),
      )
      .onConflictDoNothing();
  }

  if (input.steps.length) {
    await tx.insert(s.recipeSteps).values(
      input.steps.map((st, position) => ({ recipeVersionId: versionId, position, section: st.section, text: st.text, timerSeconds: st.timerSeconds })),
    );
  }

  const wanted = [
    ...input.categories.map((slug) => ({ type: "category" as const, slug })),
    ...input.occasions.map((slug) => ({ type: "occasion" as const, slug })),
    ...input.attributes.map((slug) => ({ type: "attribute" as const, slug })),
  ];
  if (wanted.length) {
    const tagRows = await tx
      .select({ id: s.tags.id, type: s.tags.type, slug: s.tags.slug })
      .from(s.tags)
      .where(or(...wanted.map((w) => and(eq(s.tags.type, w.type), eq(s.tags.slug, w.slug)))));
    if (tagRows.length !== wanted.length) throw new Error("Tassonomia incompleta: esegui il seed dei tag");
    await tx.insert(s.recipeVersionTags).values(tagRows.map((t) => ({ recipeVersionId: versionId, tagId: t.id })));
  }

  await tx
    .update(s.recipes)
    .set({ currentVersionId: versionId, updatedAt: sql`now()` })
    .where(eq(s.recipes.id, args.recipeId));
  return versionId;
}
