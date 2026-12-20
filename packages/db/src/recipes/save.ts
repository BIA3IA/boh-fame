import { createHash } from "node:crypto";
import type { RecipeInputParsed } from "@boh/contracts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "../client.ts";
import { loadEffectiveIngredients } from "../ingredients.ts";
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
  const ingredientsOf = args.publicRecipe ? null : args.principalId;
  const resolutions = await resolveIngredientLines(tx, input.ingredients, args.principalId, { publicRecipe: args.publicRecipe ?? false });
  // A chosen ingredient is stored as what it reads as: a merged one as its target. Someone
  // else's private one, or a broken redirect, counts as not chosen (alimenti.md §3.4, §3.6).
  const chosen = await loadEffectiveIngredients(
    tx,
    input.ingredients.map((l) => l.ingredientId).filter((v): v is string => v !== null),
    ingredientsOf,
  );

  const [version] = await tx
    .insert(s.recipeVersions)
    .values({
      recipeId: args.recipeId,
      revision: args.revision,
      title: input.title,
      description: input.description,
      author: args.author ?? null,
      yieldRaw: input.yield.raw,
      yieldKind: input.yield.kind,
      yieldValue: input.yield.value,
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

  await tx.insert(s.recipeIngredients).values(
    input.ingredients.map((l, position) => {
      const r = resolutions[position]!;
      const choice = l.ingredientId !== null ? (chosen.get(l.ingredientId)?.id ?? null) : null;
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
