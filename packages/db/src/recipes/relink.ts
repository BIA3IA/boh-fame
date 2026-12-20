import { buildMatcherIndex, type LineInput, MATCHER_VERSION, type MatcherIndex, type RelinkAction, relinkLine, type RereadResult } from "@boh/domain";
import { PUBLIC_VISIBILITIES } from "@boh/contracts";
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../client.ts";
import { loadEffectiveIngredients } from "../ingredients.ts";
import * as s from "../schema.ts";
import { type LineResolution, loadMatcherCatalog, resolveWithIndex } from "./resolve.ts";

/**
 * The job that re-reads saved lines when the catalogue improves (docs/algoritmi/alimenti.md
 * §6.8, §10 step 8; decision 10). It reads the current revision of every recipe with the matcher
 * of today and applies `relinkLine`:
 *
 * - an unrecognised line with one sure match gets it;
 * - a line matched without asking that would now go elsewhere keeps its ingredient and is marked
 *   «da rivedere» for the recipe's owner;
 * - a line a person confirmed is never touched.
 *
 * Only the match changes, never the text, and no revision is created. A public recipe is read with
 * public aliases and ingredients only; a private one as its owner reads it. Without `apply` it only
 * counts (the trial run of §10 step 8): nothing is written. Counts carry no ids, names or text.
 */

export interface RelinkCounts {
  /** Recipes and lines read (current revisions only). */
  recipes: number;
  lines: number;
  /** Confirmed by a person: never touched. */
  confirmed: number;
  /** Unrecognised lines that got their one sure ingredient. */
  linked: number;
  /** Lines marked «da rivedere», or whose proposals changed. */
  marked: number;
  /** Marks removed because the matcher agrees again with the stored ingredient. */
  cleared: number;
  /** Left as they were. */
  unchanged: number;
}

export interface RelinkOptions {
  /** false: count only, write nothing (the default). */
  apply?: boolean;
  /** Recipes read per round trip. */
  pageSize?: number;
  now?: Date;
}

export const RELINK_AUDIT_ACTION = "catalog.relink";

interface Row {
  lineId: string;
  recipeId: string;
  owner: string | null;
  visibility: (typeof s.recipeVisibility.enumValues)[number];
  rawText: string;
  name: string;
  quantityKind: LineInput["quantityKind"];
  quantityMin: string | null;
  quantityMax: string | null;
  unit: LineInput["unit"];
  unitText: string | null;
  preparationNote: string | null;
  optional: boolean;
  ingredientId: string | null;
  status: "confirmed" | "inferred" | "unresolved";
  reviewCandidateIds: string[] | null;
}

const toReread = (r: LineResolution): RereadResult => ({
  status: r.status === "inferred" ? "inferred" : "unresolved",
  ingredientId: r.status === "inferred" ? (r.ingredient?.id ?? null) : null,
  method: r.method,
  candidateIds: r.candidates.map((c) => c.id),
});

export async function relinkRecipeLines(db: Database, options: RelinkOptions = {}): Promise<RelinkCounts> {
  const apply = options.apply ?? false;
  const pageSize = options.pageSize ?? 200;
  const now = options.now ?? new Date();
  const counts: RelinkCounts = { recipes: 0, lines: 0, confirmed: 0, linked: 0, marked: 0, cleared: 0, unchanged: 0 };
  const audit = { linked: [] as Array<{ line: string; ingredient: string; method: string }>, marked: [] as Array<{ line: string; candidates: string[] }>, cleared: [] as string[] };

  // One catalogue for public recipes and for owners without private names; one per owner who has some.
  const withPrivate = new Set(
    (
      await db.execute<{ owner: string }>(sql`
        select owner_principal_id as owner from ${s.ingredientAliases} where owner_principal_id is not null
        union select owner_principal_id from ${s.ingredients} where owner_principal_id is not null`)
    ).map((r) => r.owner),
  );
  const indexes = new Map<string, MatcherIndex>();
  const indexFor = async (principal: string | null, publicRecipe: boolean): Promise<MatcherIndex> => {
    const own = principal !== null && withPrivate.has(principal);
    const key = own ? `${publicRecipe ? "public:" : ""}${principal}` : "public";
    let index = indexes.get(key);
    if (!index) {
      index = buildMatcherIndex(await loadMatcherCatalog(db, own ? principal : null, { publicRecipe }));
      indexes.set(key, index);
    }
    return index;
  };

  let after: string | null = null;
  for (;;) {
    const page: Array<{ id: string }> = await db
      .select({ id: s.recipes.id })
      .from(s.recipes)
      .where(after ? and(isNotNull(s.recipes.currentVersionId), gt(s.recipes.id, after)) : isNotNull(s.recipes.currentVersionId))
      .orderBy(asc(s.recipes.id))
      .limit(pageSize);
    if (page.length === 0) break;
    after = page[page.length - 1]!.id;
    counts.recipes += page.length;

    const rows: Row[] = await db
      .select({
        lineId: s.recipeIngredients.id,
        recipeId: s.recipes.id,
        owner: s.recipes.ownerPrincipalId,
        visibility: s.recipes.visibility,
        rawText: s.recipeIngredients.rawText,
        name: s.recipeIngredients.name,
        quantityKind: s.recipeIngredients.quantityKind,
        quantityMin: s.recipeIngredients.quantityMin,
        quantityMax: s.recipeIngredients.quantityMax,
        unit: s.recipeIngredients.unit,
        unitText: s.recipeIngredients.unitText,
        preparationNote: s.recipeIngredients.preparationNote,
        optional: s.recipeIngredients.optional,
        ingredientId: s.recipeIngredients.ingredientId,
        status: s.recipeIngredients.resolutionStatus,
        reviewCandidateIds: s.recipeIngredients.reviewCandidateIds,
      })
      .from(s.recipes)
      .innerJoin(s.recipeIngredients, eq(s.recipeIngredients.recipeVersionId, s.recipes.currentVersionId))
      .where(inArray(s.recipes.id, page.map((p) => p.id)))
      .orderBy(asc(s.recipes.id), asc(s.recipeIngredients.position));
    counts.lines += rows.length;

    // Group by how the recipe is read: public ones by everyone, private ones by their owner.
    const groups = new Map<string, { principal: string | null; owner: string | null; publicRecipe: boolean; rows: Row[] }>();
    for (const r of rows) {
      if (r.status === "confirmed") {
        counts.confirmed++;
        continue;
      }
      const publicRecipe = (PUBLIC_VISIBILITIES as readonly string[]).includes(r.visibility);
      const principal = publicRecipe ? null : r.owner;
      const key = publicRecipe ? `public:${r.owner ?? ""}` : `private:${r.owner ?? ""}`;
      const g = groups.get(key) ?? { principal, owner: r.owner, publicRecipe, rows: [] };
      g.rows.push(r);
      groups.set(key, g);
    }

    for (const g of groups.values()) {
      const input = g.rows.map((r): LineInput => ({
        rawText: r.rawText, name: r.name, quantityKind: r.quantityKind, quantityMin: r.quantityMin, quantityMax: r.quantityMax,
        unit: r.unit, unitText: r.unitText, preparationNote: r.preparationNote, optional: r.optional,
      }));
      const results = resolveWithIndex(await indexFor(g.principal, g.publicRecipe), input);
      const stored = await loadEffectiveIngredients(db, g.rows.flatMap((r) => (r.ingredientId ? [r.ingredientId] : [])), g.principal);
      // A public recipe saved with its author's private names (§3.4: they still point at public
      // ingredients): a line the author's reading still gives is not «elsewhere».
      let authorResults: LineResolution[] | null = null;
      const authorReading = async (): Promise<LineResolution[]> => {
        authorResults ??= resolveWithIndex(await indexFor(g.owner, true), input);
        return authorResults;
      };

      for (const [i, r] of g.rows.entries()) {
        const storedId = r.ingredientId ? (stored.get(r.ingredientId)?.id ?? null) : null;
        const line = { status: r.status, hasIngredient: r.ingredientId !== null, ingredientId: storedId, reviewCandidateIds: r.reviewCandidateIds };
        let action: RelinkAction = relinkLine(line, toReread(results[i]!));
        if (action.kind === "review" && g.publicRecipe && g.owner && withPrivate.has(g.owner)) {
          const byAuthor = relinkLine(line, toReread((await authorReading())[i]!));
          if (byAuthor.kind === "keep" || byAuthor.kind === "clear") action = byAuthor;
        }
        const done = apply ? await write(db, r, action, now) : action.kind !== "keep";
        if (!done) {
          counts.unchanged++;
          continue;
        }
        if (action.kind === "link") {
          counts.linked++;
          audit.linked.push({ line: r.lineId, ingredient: action.ingredientId, method: action.method });
        } else if (action.kind === "review") {
          counts.marked++;
          audit.marked.push({ line: r.lineId, candidates: action.candidateIds });
        } else if (action.kind === "clear") {
          counts.cleared++;
          audit.cleared.push(r.lineId);
        }
      }
    }
    if (page.length < pageSize) break;
  }

  // What changed, line by line, so a bad run can be undone by hand (§3.6, «scriverlo nel registro»).
  if (apply && counts.linked + counts.marked + counts.cleared > 0) {
    await db.insert(s.auditEvents).values({
      actorPrincipalId: null,
      action: RELINK_AUDIT_ACTION,
      resourceType: "recipe_ingredients",
      resourceId: null,
      diff: { matcherVersion: MATCHER_VERSION, ...audit },
    });
  }
  return counts;
}

/**
 * One guarded update: the row must still be as it was read, so a person's choice saved meanwhile
 * (or another run) always wins. Returns whether the row changed.
 */
async function write(db: Database, r: Row, action: RelinkAction, now: Date): Promise<boolean> {
  const t = s.recipeIngredients;
  switch (action.kind) {
    case "keep":
      return false;
    case "link": {
      const rows = await db
        .update(t)
        .set({ ingredientId: action.ingredientId, resolutionStatus: "inferred", matchMethod: action.method, matcherVersion: MATCHER_VERSION, reviewCandidateIds: null, reviewMarkedAt: null })
        .where(and(eq(t.id, r.lineId), eq(t.resolutionStatus, "unresolved"), isNull(t.ingredientId)))
        .returning({ id: t.id });
      return rows.length > 0;
    }
    case "review": {
      const rows = await db
        .update(t)
        .set({ reviewCandidateIds: action.candidateIds, reviewMarkedAt: now })
        .where(and(eq(t.id, r.lineId), eq(t.resolutionStatus, "inferred"), eq(t.ingredientId, r.ingredientId!)))
        .returning({ id: t.id });
      return rows.length > 0;
    }
    case "clear": {
      const rows = await db
        .update(t)
        .set({ reviewCandidateIds: null, reviewMarkedAt: null })
        .where(and(eq(t.id, r.lineId), ne(t.resolutionStatus, "confirmed"), isNotNull(t.reviewMarkedAt)))
        .returning({ id: t.id });
      return rows.length > 0;
    }
  }
}
