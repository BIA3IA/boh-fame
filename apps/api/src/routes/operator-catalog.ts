import {
  isPublicVisibility,
  LineReviewDecision,
  OperatorAddAliasRequest,
  OperatorAliasProposalDecision,
  OperatorApproveIngredientRequest,
  OperatorCorrectionDecision,
  OperatorProductLinksQuery,
  OperatorProductMatchRequest,
  OperatorQueueQuery,
  OperatorRejectIngredientRequest,
  type AliasProposalItem,
  type CorrectionProposalItem,
  type CuratedReviewItem,
  type DismissedAliasItem,
  type OperatorCatalogQueue,
  type OperatorProductLinks,
  type OperatorProductMatchResponse,
  type PendingIngredientItem,
  type ProductReviewItem,
  type UnrecognizedNameItem,
} from "@boh/contracts";
import { matchKey, normalizeIngredientName } from "@boh/domain";
import {
  acceptedByParent as canBeAcceptedByParent,
  loadEffectiveIngredients,
  loadProductLinks,
  loadProductsInDoubt,
  loadProductsLinkedByName,
  type ProductLink,
  publicRecipeSql,
  schema as s,
  type Database,
  type Tx,
  holdVocabulary,
  lockVocabulary,
  writeProductLink,
} from "@boh/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { now, requireOperator } from "../security/session.ts";

/**
 * Operator catalogue queue and audited actions (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a).
 *
 * Privacy rule (§3.4):
 * - Unrecognized names show examples strictly from public ready recipes, and only names that appear
 *   in at least one public ready recipe are listed (so private-only recipe text never leaks).
 * - Pending ingredients and correction proposals never expose who submitted them or private recipes.
 */

const MAX_EXAMPLES = 3;

async function loadPublicKnownKeys(db: Database): Promise<Set<string>> {
  const [ings, aliases] = await Promise.all([
    db
      .select({ canonicalName: s.ingredients.canonicalName, pluralName: s.ingredients.pluralName })
      .from(s.ingredients)
      .where(and(isNull(s.ingredients.ownerPrincipalId), eq(s.ingredients.status, "approved"))),
    db
      .select({ alias: s.ingredientAliases.aliasNormalized })
      .from(s.ingredientAliases)
      .innerJoin(s.ingredients, eq(s.ingredients.id, s.ingredientAliases.ingredientId))
      .where(
        and(
          isNull(s.ingredientAliases.ownerPrincipalId),
          eq(s.ingredientAliases.status, "approved"),
          isNull(s.ingredients.ownerPrincipalId),
          eq(s.ingredients.status, "approved"),
        ),
      ),
  ]);
  const keys = new Set<string>();
  for (const i of ings) {
    const k = matchKey(i.canonicalName);
    if (k) keys.add(k);
    if (i.pluralName) {
      const pk = matchKey(i.pluralName);
      if (pk) keys.add(pk);
    }
  }
  for (const a of aliases) {
    const k = matchKey(a.alias);
    if (k) keys.add(k);
  }
  return keys;
}

async function loadUnrecognized(db: Database, limit: number): Promise<{ total: number; items: UnrecognizedNameItem[] }> {
  const isPublic = publicRecipeSql();
  const [knownKeys, rows] = await Promise.all([
    loadPublicKnownKeys(db),
    db
      .select({
        recipeId: s.recipes.id,
        isPublic: sql<boolean>`${isPublic}`,
        // Never even fetch titles or raw lines of private recipes.
        recipeTitle: sql<string | null>`case when ${isPublic} then ${s.recipeVersions.title} else null end`,
        rawText: sql<string | null>`case when ${isPublic} then ${s.recipeIngredients.rawText} else null end`,
        name: s.recipeIngredients.name,
      })
      .from(s.recipeIngredients)
      .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .where(and(isPublic, isNull(s.recipeIngredients.ingredientId), eq(s.recipeIngredients.resolutionStatus, "unresolved")))
      .orderBy(asc(s.recipes.id), asc(s.recipeIngredients.position)),
  ]);

  const groups = new Map<
    string,
    {
      occurrences: number;
      publicRecipeIds: Set<string>;
      examples: Array<{ recipeId: string; recipeTitle: string; rawText: string }>;
    }
  >();

  for (const r of rows) {
    const normalized = normalizeIngredientName(r.name);
    if (normalized.length < 2) continue;
    const key = matchKey(normalized);
    if (!key || knownKeys.has(key)) continue;
    let g = groups.get(normalized);
    if (!g) {
      g = { occurrences: 0, publicRecipeIds: new Set(), examples: [] };
      groups.set(normalized, g);
    }
    g.occurrences++;
    if (r.isPublic && r.recipeTitle !== null && r.rawText !== null) {
      const isNewRecipe = !g.publicRecipeIds.has(r.recipeId);
      g.publicRecipeIds.add(r.recipeId);
      if (isNewRecipe && g.examples.length < MAX_EXAMPLES) {
        g.examples.push({ recipeId: r.recipeId, recipeTitle: r.recipeTitle, rawText: r.rawText });
      }
    }
  }

  // Only names appearing in at least one public recipe enter the queue: private-only recipe text never leaks.
  const all: UnrecognizedNameItem[] = [];
  for (const [normalizedName, g] of groups) {
    if (g.publicRecipeIds.size === 0) continue;
    all.push({
      normalizedName,
      occurrences: g.occurrences,
      publicRecipeCount: g.publicRecipeIds.size,
      examples: g.examples,
    });
  }
  all.sort((a, b) => b.occurrences - a.occurrences || b.publicRecipeCount - a.publicRecipeCount || a.normalizedName.localeCompare(b.normalizedName, "it"));
  return { total: all.length, items: all.slice(0, limit) };
}

const pairKey = (aliasNormalized: string, ingredientId: string) => `${aliasNormalized}\0${ingredientId}`;

/**
 * The latest decision on each pair name + ingredient, dismissed ones only. Ingredients are read
 * through merges: when two pairs become one, the later decision holds.
 */
async function loadDismissedAliases(db: Database | Tx): Promise<Map<string, DismissedAliasItem>> {
  const d = s.aliasDismissals;
  const rows = await db
    .selectDistinctOn([d.aliasNormalized, d.ingredientId])
    .from(d)
    .orderBy(d.aliasNormalized, d.ingredientId, desc(d.id));
  const eff = await loadEffectiveIngredients(db, rows.map((r) => r.ingredientId), null);
  const out = new Map<string, DismissedAliasItem>();
  for (const r of rows.sort((x, y) => x.id - y.id)) {
    const target = eff.get(r.ingredientId);
    if (!target) continue;
    const key = pairKey(r.aliasNormalized, target.id);
    out.delete(key);
    if (r.decision === "dismissed") {
      out.set(key, {
        aliasNormalized: r.aliasNormalized,
        ingredient: { id: target.id, name: target.canonicalName },
        dismissedAt: r.createdAt.toISOString(),
      });
    }
  }
  return out;
}

/** Private synonyms shared by at least two people and not public yet, split by the operator's dismissals. */
async function loadAliasProposals(db: Database | Tx): Promise<{ proposals: AliasProposalItem[]; dismissed: DismissedAliasItem[] }> {
  const [dismissals, publicAliases, privateAliases] = await Promise.all([
    loadDismissedAliases(db),
    db
      .select({ alias: s.ingredientAliases.aliasNormalized, ingredientId: s.ingredientAliases.ingredientId })
      .from(s.ingredientAliases)
      .where(and(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.status, "approved"))),
    db
      .select({
        aliasNormalized: s.ingredientAliases.aliasNormalized,
        ingredientId: s.ingredientAliases.ingredientId,
        ownerPrincipalId: s.ingredientAliases.ownerPrincipalId,
        createdAt: s.ingredientAliases.createdAt,
      })
      .from(s.ingredientAliases)
      .where(and(isNotNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.status, "approved"))),
  ]);

  const eff = await loadEffectiveIngredients(
    db,
    [...privateAliases.map((a) => a.ingredientId), ...publicAliases.map((a) => a.ingredientId)],
    null,
  );
  const existingPublic = new Set<string>();
  for (const a of publicAliases) {
    const target = eff.get(a.ingredientId);
    if (target) existingPublic.add(pairKey(a.alias, target.id));
  }

  const groups = new Map<string, { aliasNormalized: string; ingredient: { id: string; name: string }; owners: Set<string>; latestAt: Date }>();
  for (const a of privateAliases) {
    if (!a.ownerPrincipalId) continue;
    const target = eff.get(a.ingredientId);
    if (!target) continue;
    const key = pairKey(a.aliasNormalized, target.id);
    if (existingPublic.has(key) || dismissals.has(key)) continue;
    if (matchKey(a.aliasNormalized) === matchKey(target.canonicalName)) continue;
    let g = groups.get(key);
    if (!g) {
      g = { aliasNormalized: a.aliasNormalized, ingredient: { id: target.id, name: target.canonicalName }, owners: new Set(), latestAt: a.createdAt };
      groups.set(key, g);
    }
    g.owners.add(a.ownerPrincipalId);
    if (a.createdAt > g.latestAt) g.latestAt = a.createdAt;
  }

  const promoted: AliasProposalItem[] = [];
  for (const g of groups.values()) {
    if (g.owners.size < 2) continue;
    promoted.push({
      aliasNormalized: g.aliasNormalized,
      ingredient: g.ingredient,
      userCount: g.owners.size,
      latestAt: g.latestAt.toISOString(),
    });
  }
  promoted.sort(
    (a, b) => b.userCount - a.userCount || a.aliasNormalized.localeCompare(b.aliasNormalized, "it") || a.ingredient.name.localeCompare(b.ingredient.name, "it"),
  );
  // Latest dismissal first: the one she may want back is the one she just made.
  const dismissed = [...dismissals].filter(([key]) => !existingPublic.has(key)).map(([, item]) => item).reverse();
  return { proposals: promoted, dismissed };
}

async function loadPendingIngredients(db: Database, limit: number): Promise<{ total: number; items: PendingIngredientItem[] }> {
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(s.ingredients)
    .where(eq(s.ingredients.status, "pending"));
  if (total === 0) return { total: 0, items: [] };
  const rows = await db
    .select({
      id: s.ingredients.id,
      canonicalName: s.ingredients.canonicalName,
      pluralName: s.ingredients.pluralName,
      baseDimension: s.ingredients.baseDimension,
      department: s.ingredients.department,
      createdAt: s.ingredients.createdAt,
    })
    .from(s.ingredients)
    .where(eq(s.ingredients.status, "pending"))
    .orderBy(asc(s.ingredients.createdAt), asc(s.ingredients.id))
    .limit(limit);
  return {
    total,
    items: rows.map((r) => ({
      id: r.id,
      name: r.canonicalName,
      pluralName: r.pluralName,
      baseDimension: r.baseDimension,
      department: r.department,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

async function loadCorrections(db: Database, limit: number): Promise<{ total: number; items: CorrectionProposalItem[] }> {
  const rows = await db
    .select({
      id: s.recipeIngredientCorrections.id,
      recipeId: s.recipes.id,
      recipeTitle: s.recipeVersions.title,
      lineId: s.recipeIngredients.id,
      rawText: s.recipeIngredients.rawText,
      lineName: s.recipeIngredients.name,
      currentIngredientId: s.recipeIngredients.ingredientId,
      proposedIngredientId: s.recipeIngredientCorrections.ingredientId,
      createdAt: s.recipeIngredientCorrections.createdAt,
    })
    .from(s.recipeIngredientCorrections)
    .innerJoin(s.recipeIngredients, eq(s.recipeIngredients.id, s.recipeIngredientCorrections.recipeIngredientId))
    .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.recipeIngredientCorrections.reviewStatus, "pending"), publicRecipeSql()))
    .orderBy(asc(s.recipeIngredientCorrections.createdAt), asc(s.recipeIngredientCorrections.id));
  if (rows.length === 0) return { total: 0, items: [] };

  const eff = await loadEffectiveIngredients(
    db,
    rows.flatMap((r) => (r.currentIngredientId ? [r.proposedIngredientId, r.currentIngredientId] : [r.proposedIngredientId])),
    null,
  );
  const valid: CorrectionProposalItem[] = [];
  for (const r of rows) {
    const proposed = eff.get(r.proposedIngredientId);
    if (!proposed) continue;
    const current = r.currentIngredientId ? (eff.get(r.currentIngredientId) ?? null) : null;
    valid.push({
      id: r.id,
      recipeId: r.recipeId,
      recipeTitle: r.recipeTitle,
      lineId: r.lineId,
      rawText: r.rawText,
      lineName: r.lineName,
      currentIngredient: current ? { id: current.id, name: current.canonicalName } : null,
      proposedIngredient: { id: proposed.id, name: proposed.canonicalName },
      createdAt: r.createdAt.toISOString(),
    });
  }
  return { total: valid.length, items: valid.slice(0, limit) };
}

async function loadCuratedReviews(db: Database, limit: number): Promise<{ total: number; items: CuratedReviewItem[] }> {
  const baseWhere = and(
    isNull(s.recipes.ownerPrincipalId),
    isNotNull(s.recipeIngredients.reviewMarkedAt),
    isNotNull(s.recipeIngredients.reviewCandidateIds),
  );
  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(s.recipeIngredients)
    .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
    .where(baseWhere);
  if (total === 0) return { total: 0, items: [] };

  const rows = await db
    .select({
      lineId: s.recipeIngredients.id,
      recipeId: s.recipes.id,
      recipeTitle: s.recipeVersions.title,
      rawText: s.recipeIngredients.rawText,
      lineName: s.recipeIngredients.name,
      ingredientId: s.recipeIngredients.ingredientId,
      candidates: s.recipeIngredients.reviewCandidateIds,
      markedAt: s.recipeIngredients.reviewMarkedAt,
    })
    .from(s.recipeIngredients)
    .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(baseWhere)
    .orderBy(asc(s.recipeIngredients.reviewMarkedAt), asc(s.recipes.id), asc(s.recipeIngredients.position))
    .limit(limit);

  const usable = await loadEffectiveIngredients(
    db,
    rows.flatMap((r) => [...(r.candidates ?? []), ...(r.ingredientId ? [r.ingredientId] : [])]),
    null,
  );

  return {
    total,
    items: rows.map((r) => {
      const kept = r.ingredientId ? usable.get(r.ingredientId) : undefined;
      const candMap = new Map<string, string>();
      for (const cid of r.candidates ?? []) {
        const e = usable.get(cid);
        if (e && e.id !== kept?.id) candMap.set(e.id, e.canonicalName);
      }
      return {
        lineId: r.lineId,
        recipeId: r.recipeId,
        recipeTitle: r.recipeTitle,
        rawText: r.rawText,
        lineName: r.lineName,
        current: kept ? { id: kept.id, name: kept.canonicalName } : null,
        candidates: [...candMap].map(([id, name]) => ({ id, name })),
        markedAt: r.markedAt!.toISOString(),
      };
    }),
  };
}

/** Verify `parentId` does not create a family cycle through `ingredientId` (alimenti.md §3.2). */
async function wouldCycleParent(tx: Tx, ingredientId: string, parentId: string): Promise<boolean> {
  let cursor: string | null = parentId;
  const seen = new Set<string>([ingredientId]);
  while (cursor) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    const [row] = await tx.select({ parentId: s.ingredients.parentId }).from(s.ingredients).where(eq(s.ingredients.id, cursor));
    cursor = row?.parentId ?? null;
  }
  return false;
}

async function checkPublicNames(tx: Tx, names: string[], excludeId: string, code: "ALIAS_EXISTS" | "INGREDIENT_EXISTS") {
  const keys = new Set(names.map(matchKey).filter(Boolean));
  const publicIngredients = await tx.select().from(s.ingredients)
    .where(and(isNull(s.ingredients.ownerPrincipalId), eq(s.ingredients.status, "approved")));
  const aliases = await tx.select().from(s.ingredientAliases)
    .where(and(isNull(s.ingredientAliases.ownerPrincipalId), eq(s.ingredientAliases.status, "approved")));
  const effective = await loadEffectiveIngredients(tx, aliases.map((a) => a.ingredientId), null);
  const existing = publicIngredients.find((i) => i.id !== excludeId &&
    [i.canonicalName, i.pluralName].some((n) => n && keys.has(matchKey(n)))) ??
    aliases.filter((a) => keys.has(matchKey(a.aliasNormalized)))
      .map((a) => effective.get(a.ingredientId)).find((i) => i && i.id !== excludeId);
  if (existing) throw new AppError(409, code, "Questo nome è già usato nel catalogo pubblico.", {
    details: { existingIngredient: { id: existing.id, name: existing.canonicalName } },
  });
}

/** Loaded products whose name is not enough to link them to a food (docs/algoritmi/prodotti.md §4). */
async function loadProductReviews(db: Database, limit: number): Promise<{ total: number; items: ProductReviewItem[] }> {
  const { total, items } = await loadProductsInDoubt(db, limit);
  return {
    total,
    items: items.map(({ id, name, brand, packageLabel, stores, proposals }) => ({
      productId: id,
      name,
      brand,
      packageLabel,
      stores,
      candidates: proposals.map((p) => ({ id: p.id, name: p.name, why: p.why })),
    })),
  };
}

export const operatorCatalogRoutes = new Hono<AppEnv>()
  .get("/operator/catalog/queue", async (c) => {
    requireOperator(c);
    const parsed = OperatorQueueQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { limit, ...own } = parsed.data;
    const page = <T,>(items: T[], max = limit) => ({ total: items.length, items: items.slice(0, max) });
    const { db } = c.get("deps");
    const [unrecognized, aliases, pendingIngredients, corrections, curatedReviews, products] = await Promise.all([
      loadUnrecognized(db, own.unrecognized ?? limit),
      loadAliasProposals(db),
      loadPendingIngredients(db, own.pendingIngredients ?? limit),
      loadCorrections(db, own.corrections ?? limit),
      loadCuratedReviews(db, own.curatedReviews ?? limit),
      loadProductReviews(db, own.products ?? limit),
    ]);
    const aliasProposals = page(aliases.proposals, own.aliasProposals);
    const payload: OperatorCatalogQueue = {
      counts: {
        unrecognized: unrecognized.total,
        aliasProposals: aliasProposals.total,
        pendingIngredients: pendingIngredients.total,
        corrections: corrections.total,
        curatedReviews: curatedReviews.total,
        products: products.total,
      },
      unrecognized,
      aliasProposals,
      dismissedAliases: page(aliases.dismissed, own.dismissedAliases),
      pendingIngredients,
      corrections,
      curatedReviews,
      products,
    };
    c.header("Cache-Control", "private, no-store");
    return c.json(payload);
  })
  .post("/operator/catalog/aliases", async (c) => {
    const session = requireOperator(c);
    const body = await jsonBody(c, OperatorAddAliasRequest);
    const aliasNormalized = normalizeIngredientName(body.alias);
    if (aliasNormalized.length < 2) {
      throw new AppError(422, "VALIDATION_FAILED", "Scrivi un sinonimo valido.", {
        fieldErrors: { alias: ["Scrivi almeno 2 lettere."] },
      });
    }
    const { db } = c.get("deps");
    const created = await db.transaction(async (tx) => {
      await lockVocabulary(tx);
      const eff = await loadEffectiveIngredients(tx, [body.ingredientId], null);
      const target = eff.get(body.ingredientId);
      if (!target) {
        throw new AppError(422, "VALIDATION_FAILED", "Scegli un ingrediente pubblico approvato.", {
          fieldErrors: { ingredientId: ["Ingrediente non trovato nel catalogo pubblico."] },
        });
      }
      await checkPublicNames(tx, [aliasNormalized], target.id, "ALIAS_EXISTS");
      const [existing] = await tx
        .select()
        .from(s.ingredientAliases)
        .where(
          and(
            eq(s.ingredientAliases.aliasNormalized, aliasNormalized),
            eq(s.ingredientAliases.ingredientId, target.id),
            isNull(s.ingredientAliases.ownerPrincipalId),
          ),
        )
        .for("update");
      if (existing && existing.status === "approved") {
        throw new AppError(409, "ALIAS_EXISTS", "Questo sinonimo pubblico esiste già per questo ingrediente.", { details: { existingIngredient: { id: target.id, name: target.canonicalName } } });
      }
      const row = existing
        ? (
            await tx
              .update(s.ingredientAliases)
              .set({ status: "approved", kind: body.kind, source: "operatore" })
              .where(eq(s.ingredientAliases.id, existing.id))
              .returning()
          )[0]!
        : (
            await tx
              .insert(s.ingredientAliases)
              .values({
                aliasNormalized,
                locale: "it",
                ingredientId: target.id,
                scope: "public",
                ownerPrincipalId: null,
                status: "approved",
                kind: body.kind,
                source: "operatore",
              })
              .returning()
          )[0]!;
      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.alias.add",
        resourceType: "ingredient_aliases",
        resourceId: row.id,
        diff: {
          before: existing
            ? { id: existing.id, status: existing.status, kind: existing.kind, source: existing.source }
            : null,
          after: {
            id: row.id,
            aliasNormalized,
            ingredientId: target.id,
            ingredientName: target.canonicalName,
            kind: body.kind,
            source: "operatore",
            status: "approved",
          },
        },
      });
      return {
        id: row.id,
        aliasNormalized,
        ingredient: { id: target.id, name: target.canonicalName },
        kind: body.kind,
        source: "operatore" as const,
      };
    });
    return c.json(created, 201);
  })
  .put("/operator/catalog/alias-proposals", async (c) => {
    const session = requireOperator(c);
    const body = await jsonBody(c, OperatorAliasProposalDecision);
    const result = await c.get("deps").db.transaction(async (tx) => {
      // The same lock as the alias additions: a pair is either approved or dismissed, and decisions keep their order.
      await lockVocabulary(tx);
      const { proposals, dismissed } = await loadAliasProposals(tx);
      const dismiss = body.decision === "dismiss";
      const from: Array<AliasProposalItem | DismissedAliasItem> = dismiss ? proposals : dismissed;
      const item = from.find((i) => i.aliasNormalized === body.aliasNormalized && i.ingredient.id === body.ingredientId);
      if (!item) {
        throw new AppError(
          409,
          "VERSION_CONFLICT",
          dismiss ? "Questo sinonimo non è più tra quelli proposti. Ricarica la coda." : "Questo sinonimo non è più tra quelli scartati. Ricarica la coda.",
          { retryable: true },
        );
      }
      const decision = dismiss ? ("dismissed" as const) : ("restored" as const);
      const [row] = await tx
        .insert(s.aliasDismissals)
        .values({ aliasNormalized: item.aliasNormalized, ingredientId: item.ingredient.id, decision, actorPrincipalId: session.principalId })
        .returning({ id: s.aliasDismissals.id });
      const pair = { aliasNormalized: item.aliasNormalized, ingredientId: item.ingredient.id, ingredientName: item.ingredient.name };
      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: dismiss ? "catalog.alias.dismiss" : "catalog.alias.restore",
        resourceType: "alias_dismissals",
        resourceId: String(row!.id),
        diff: { before: { ...pair, dismissed: !dismiss }, after: { ...pair, dismissed: dismiss } },
      });
      return { aliasNormalized: item.aliasNormalized, ingredient: item.ingredient, dismissed: dismiss };
    });
    return c.json(result);
  })
  .post("/operator/catalog/ingredients/:id/approve", async (c) => {
    const session = requireOperator(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, OperatorApproveIngredientRequest);
    const deps = c.get("deps");
    const at = now(deps);
    const result = await deps.db.transaction(async (tx) => {
      await lockVocabulary(tx);
      const [row] = await tx.select().from(s.ingredients).where(eq(s.ingredients.id, id)).for("update");
      if (!row) throw notFound();
      if (row.status !== "pending") {
        throw new AppError(409, "VERSION_CONFLICT", "Questo alimento non è più in attesa. Ricarica la coda.", { retryable: true });
      }
      const canonicalName = body.canonicalName ?? row.canonicalName;
      if (normalizeIngredientName(canonicalName).length < 2) {
        throw new AppError(422, "VALIDATION_FAILED", "Scrivi un nome valido per l'alimento.", {
          fieldErrors: { canonicalName: ["Scrivi almeno 2 lettere."] },
        });
      }
      const pluralName = body.pluralName !== undefined ? body.pluralName : row.pluralName;
      await checkPublicNames(tx, [canonicalName, ...(pluralName ? [pluralName] : [])], row.id, "INGREDIENT_EXISTS");
      const baseDimension = body.baseDimension !== undefined ? body.baseDimension : row.baseDimension;
      const department = body.department !== undefined ? body.department : row.department;
      const requestedParentId = body.parentId !== undefined ? body.parentId : row.parentId;
      const allergens = body.allergens !== undefined ? body.allergens : row.allergens;
      const mayContain = body.mayContain !== undefined ? body.mayContain : row.mayContain;

      let effectiveParentId: string | null = null;
      let accepted = false;
      if (requestedParentId !== null) {
        if (requestedParentId === row.id) {
          throw new AppError(422, "VALIDATION_FAILED", "Un alimento non può essere genitore di se stesso.", {
            fieldErrors: { parentId: ["Scegli un altro alimento come genitore."] },
          });
        }
        const parentEff = await loadEffectiveIngredients(tx, [requestedParentId], null);
        const parent = parentEff.get(requestedParentId);
        if (!parent) {
          throw new AppError(422, "VALIDATION_FAILED", "Scegli un genitore pubblico approvato.", {
            fieldErrors: { parentId: ["Genitore non trovato nel catalogo pubblico."] },
          });
        }
        if (await wouldCycleParent(tx, row.id, parent.id)) {
          throw new AppError(422, "VALIDATION_FAILED", "Questa famiglia creerebbe un ciclo.", {
            fieldErrors: { parentId: ["Scelta non valida: crea un ciclo nella famiglia."] },
          });
        }
        effectiveParentId = parent.id;
        // Same safety rule as the seed (§3.2): never accepted if allergens are unreviewed or child adds any.
        accepted = canBeAcceptedByParent(
          { ...(allergens !== null ? { allergens } : {}), mayContain },
          { ...(parent.allergens !== null ? { allergens: parent.allergens } : {}), mayContain: parent.mayContain },
        );
      }

      const [updated] = await tx
        .update(s.ingredients)
        .set({
          canonicalName,
          pluralName,
          baseDimension,
          department,
          parentId: effectiveParentId,
          acceptedByParent: accepted,
          allergens,
          mayContain,
          status: "approved",
          ownerPrincipalId: null,
          updatedAt: at,
        })
        .where(eq(s.ingredients.id, row.id))
        .returning();

      const aliasRows: Array<{ aliasNormalized: string; kind: "sinonimo" | "plurale" }> = [];
      const normName = normalizeIngredientName(canonicalName);
      if (normName.length >= 2) aliasRows.push({ aliasNormalized: normName, kind: "sinonimo" });
      if (pluralName) {
        const normPlural = normalizeIngredientName(pluralName);
        if (normPlural.length >= 2 && normPlural !== normName) aliasRows.push({ aliasNormalized: normPlural, kind: "plurale" });
      }
      if (aliasRows.length > 0) {
        await tx
          .insert(s.ingredientAliases)
          .values(
            aliasRows.map((a) => ({
              aliasNormalized: a.aliasNormalized,
              locale: "it",
              ingredientId: row.id,
              scope: "public" as const,
              ownerPrincipalId: null,
              status: "approved" as const,
              kind: a.kind,
              source: "operatore" as const,
            })),
          )
          .onConflictDoUpdate({
            target: [s.ingredientAliases.aliasNormalized, s.ingredientAliases.ingredientId, s.ingredientAliases.ownerPrincipalId],
            set: { status: "approved", kind: sql`excluded.kind`, source: "operatore" },
          });
      }

      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.ingredient.approve",
        resourceType: "ingredients",
        resourceId: row.id,
        diff: {
          before: {
            status: row.status,
            ownerPrincipalId: row.ownerPrincipalId,
            canonicalName: row.canonicalName,
            pluralName: row.pluralName,
            baseDimension: row.baseDimension,
            department: row.department,
            parentId: row.parentId,
            acceptedByParent: row.acceptedByParent,
            allergens: row.allergens,
            mayContain: row.mayContain,
          },
          after: {
            status: "approved",
            ownerPrincipalId: null,
            canonicalName,
            pluralName,
            baseDimension,
            department,
            parentId: effectiveParentId,
            acceptedByParent: accepted,
            allergens,
            mayContain,
          },
        },
      });

      return {
        id: updated!.id,
        name: updated!.canonicalName,
        pluralName: updated!.pluralName,
        baseDimension: updated!.baseDimension,
        department: updated!.department,
        parentId: updated!.parentId,
        acceptedByParent: updated!.acceptedByParent,
        allergens: updated!.allergens,
        mayContain: updated!.mayContain,
        status: "approved" as const,
      };
    });
    return c.json(result);
  })
  .post("/operator/catalog/ingredients/:id/reject", async (c) => {
    const session = requireOperator(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, OperatorRejectIngredientRequest);
    const deps = c.get("deps");
    const at = now(deps);
    const result = await deps.db.transaction(async (tx) => {
      const [row] = await tx.select().from(s.ingredients).where(eq(s.ingredients.id, id)).for("update");
      if (!row) throw notFound();
      if (row.status !== "pending") {
        throw new AppError(409, "VERSION_CONFLICT", "Questo alimento non è più in attesa. Ricarica la coda.", { retryable: true });
      }
      if (row.ownerPrincipalId !== null) {
        // Keep it private for its proposer (status = 'approved' with ownerPrincipalId set) so
        // existing private recipes, pantry lots and dietary exclusions keep working without change.
        const prevAttrs = row.attributes && typeof row.attributes === "object" ? (row.attributes as Record<string, unknown>) : {};
        const nextAttrs = {
          ...prevAttrs,
          proposalRejected: true,
          proposalRejectedAt: at.toISOString(),
          ...(body.reason ? { proposalRejectedReason: body.reason } : {}),
        };
        await tx
          .update(s.ingredients)
          .set({ status: "approved", attributes: nextAttrs, updatedAt: at })
          .where(eq(s.ingredients.id, row.id));
        await tx.insert(s.auditEvents).values({
          actorPrincipalId: session.principalId,
          action: "catalog.ingredient.reject",
          resourceType: "ingredients",
          resourceId: row.id,
          diff: {
            before: { status: row.status, ownerPrincipalId: row.ownerPrincipalId, canonicalName: row.canonicalName },
            after: { status: "approved", ownerPrincipalId: row.ownerPrincipalId, proposalRejected: true, reason: body.reason },
          },
        });
        return { id: row.id, outcome: "kept_private" as const };
      }
      // Ownerless pending rows cannot become approved without leaking into the public catalogue: delete them.
      await tx.delete(s.ingredients).where(eq(s.ingredients.id, row.id));
      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.ingredient.reject",
        resourceType: "ingredients",
        resourceId: row.id,
        diff: {
          before: { status: row.status, ownerPrincipalId: null, canonicalName: row.canonicalName },
          after: { deleted: true, reason: body.reason },
        },
      });
      return { id: row.id, outcome: "deleted" as const };
    }).catch((error: unknown) => {
      const cause = error as { code?: string; cause?: { code?: string } };
      if (cause.code === "23503" || cause.cause?.code === "23503") {
        throw new AppError(409, "VERSION_CONFLICT", "Questo alimento è ancora usato: rimuovi i riferimenti prima di rifiutarlo.");
      }
      throw error;
    });
    return c.json(result);
  })
  .put("/operator/catalog/corrections/:id", async (c) => {
    const session = requireOperator(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, OperatorCorrectionDecision);
    const deps = c.get("deps");
    const at = now(deps);
    const result = await deps.db.transaction(async (tx) => {
      await holdVocabulary(tx);
      // One lock order for every decision: the line, then all its corrections by id. Accepting also
      // settles the duplicates, so locking the correction first would deadlock two accepts on one line.
      const [found] = await tx
        .select({ lineId: s.recipeIngredientCorrections.recipeIngredientId })
        .from(s.recipeIngredientCorrections)
        .where(eq(s.recipeIngredientCorrections.id, id));
      if (!found) throw notFound();
      await tx
        .select({ id: s.recipeIngredients.id })
        .from(s.recipeIngredients)
        .where(eq(s.recipeIngredients.id, found.lineId))
        .for("update");
      const lineCorrections = await tx
        .select()
        .from(s.recipeIngredientCorrections)
        .where(eq(s.recipeIngredientCorrections.recipeIngredientId, found.lineId))
        .orderBy(asc(s.recipeIngredientCorrections.id))
        .for("update");
      const corr = lineCorrections.find((x) => x.id === id);
      if (!corr) throw notFound();
      if (corr.reviewStatus !== "pending") {
        throw new AppError(409, "VERSION_CONFLICT", "Questa proposta di correzione è già stata gestita. Ricarica la coda.", {
          retryable: true,
        });
      }

      if (body.decision === "reject") {
        await tx
          .update(s.recipeIngredientCorrections)
          .set({ reviewStatus: "rejected", updatedAt: at })
          .where(eq(s.recipeIngredientCorrections.id, corr.id));
        await tx.insert(s.auditEvents).values({
          actorPrincipalId: session.principalId,
          action: "catalog.correction.reject",
          resourceType: "recipe_ingredient_corrections",
          resourceId: corr.id,
          diff: {
            before: { reviewStatus: "pending", lineId: corr.recipeIngredientId, proposedIngredientId: corr.ingredientId },
            after: { reviewStatus: "rejected" },
          },
        });
        return { id: corr.id, reviewStatus: "rejected" as const };
      }

      const [line] = await tx
        .select({
          id: s.recipeIngredients.id,
          recipeId: s.recipes.id,
          visibility: s.recipes.visibility,
          recipeStatus: s.recipes.status,
          ingredientId: s.recipeIngredients.ingredientId,
          resolutionStatus: s.recipeIngredients.resolutionStatus,
          matchMethod: s.recipeIngredients.matchMethod,
        })
        .from(s.recipeIngredients)
        .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeIngredients.recipeVersionId))
        .where(eq(s.recipeIngredients.id, corr.recipeIngredientId));
      if (!line || !isPublicVisibility(line.visibility) || line.recipeStatus !== "ready") {
        throw new AppError(409, "VERSION_CONFLICT", "La ricetta pubblica è cambiata o non è più pubblica. Ricarica la coda.", {
          retryable: true,
        });
      }
      const eff = await loadEffectiveIngredients(tx, [corr.ingredientId], null);
      const target = eff.get(corr.ingredientId);
      if (!target) {
        throw new AppError(422, "VALIDATION_FAILED", "L'ingrediente proposto non è più disponibile nel catalogo pubblico.");
      }

      await tx
        .update(s.recipeIngredients)
        .set({
          ingredientId: target.id,
          resolutionStatus: "confirmed",
          matchMethod: "person",
          reviewCandidateIds: null,
          reviewMarkedAt: null,
        })
        .where(eq(s.recipeIngredients.id, line.id));

      // Approve this proposal and any duplicate pending proposal for the same line and target ingredient.
      const siblingPending = lineCorrections.filter((x) => x.reviewStatus === "pending");
      const siblingEff = await loadEffectiveIngredients(
        tx,
        siblingPending.map((p) => p.ingredientId),
        null,
      );
      const approvedIds = siblingPending
        .filter((p) => p.id === corr.id || siblingEff.get(p.ingredientId)?.id === target.id)
        .map((p) => p.id);
      await tx
        .update(s.recipeIngredientCorrections)
        .set({ reviewStatus: "approved", updatedAt: at })
        .where(inArray(s.recipeIngredientCorrections.id, approvedIds));

      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.correction.accept",
        resourceType: "recipe_ingredient_corrections",
        resourceId: corr.id,
        diff: {
          before: {
            reviewStatus: "pending",
            lineId: line.id,
            recipeId: line.recipeId,
            ingredientId: line.ingredientId,
            resolutionStatus: line.resolutionStatus,
            matchMethod: line.matchMethod,
          },
          after: {
            reviewStatus: "approved",
            approvedCorrectionIds: approvedIds,
            lineId: line.id,
            recipeId: line.recipeId,
            ingredientId: target.id,
            resolutionStatus: "confirmed",
            matchMethod: "person",
          },
        },
      });
      return { id: corr.id, reviewStatus: "approved" as const };
    });
    return c.json(result);
  })
  .put("/operator/catalog/curated-lines/:lineId/review", async (c) => {
    const session = requireOperator(c);
    const lineId = uuidParam(c, "lineId");
    const body = await jsonBody(c, LineReviewDecision);
    const { db } = c.get("deps");
    const result = await db.transaction(async (tx) => {
      await holdVocabulary(tx);
      const t = s.recipeIngredients;
      const [line] = await tx
        .select({
          id: t.id,
          recipeId: s.recipes.id,
          ingredientId: t.ingredientId,
          status: t.resolutionStatus,
          matchMethod: t.matchMethod,
          candidates: t.reviewCandidateIds,
          markedAt: t.reviewMarkedAt,
        })
        .from(t)
        .innerJoin(s.recipes, eq(s.recipes.currentVersionId, t.recipeVersionId))
        .where(and(eq(t.id, lineId), isNull(s.recipes.ownerPrincipalId)))
        .for("update", { of: t });
      if (!line) throw notFound();

      if (!line.candidates || !line.markedAt) {
        const kept = body.ingredientId === null && (line.status === "confirmed" || (line.status === "unresolved" && line.ingredientId === null));
        if (kept || (line.status === "confirmed" && body.ingredientId === line.ingredientId)) {
          const eff = line.ingredientId ? await loadEffectiveIngredients(tx, [line.ingredientId], null) : new Map();
          const cur = line.ingredientId ? eff.get(line.ingredientId) : undefined;
          return {
            lineId: line.id,
            recipeId: line.recipeId,
            ingredient: cur ? { id: cur.id, name: cur.canonicalName } : null,
            resolutionStatus: line.status,
          };
        }
        throw new AppError(409, "VERSION_CONFLICT", "Questa riga non è più da rivedere. Ricarica la coda.", { retryable: true });
      }

      const usable = await loadEffectiveIngredients(
        tx,
        [...line.candidates, ...(line.ingredientId ? [line.ingredientId] : [])],
        null,
      );
      let chosen: { id: string; name: string } | null;
      if (body.ingredientId !== null) {
        const hit = line.candidates.map((cid) => usable.get(cid)).find((e) => e?.id === body.ingredientId);
        if (!hit) {
          throw new AppError(422, "VALIDATION_FAILED", "Scegli uno degli ingredienti proposti.", {
            fieldErrors: { ingredientId: ["Non è tra quelli proposti."] },
          });
        }
        chosen = { id: hit.id, name: hit.canonicalName };
      } else {
        const cur = line.ingredientId ? usable.get(line.ingredientId) : undefined;
        chosen = cur ? { id: cur.id, name: cur.canonicalName } : null;
      }

      const nextStatus = chosen ? ("confirmed" as const) : ("unresolved" as const);
      await tx
        .update(t)
        .set(
          chosen
            ? { ingredientId: chosen.id, resolutionStatus: "confirmed", matchMethod: "person", reviewCandidateIds: null, reviewMarkedAt: null }
            : { ingredientId: null, resolutionStatus: "unresolved", matchMethod: null, reviewCandidateIds: null, reviewMarkedAt: null },
        )
        .where(eq(t.id, line.id));

      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.curated_line.review",
        resourceType: "recipe_ingredients",
        resourceId: line.id,
        diff: {
          before: {
            recipeId: line.recipeId,
            ingredientId: line.ingredientId,
            resolutionStatus: line.status,
            matchMethod: line.matchMethod,
            reviewCandidateIds: line.candidates,
          },
          after: {
            recipeId: line.recipeId,
            ingredientId: chosen?.id ?? null,
            resolutionStatus: nextStatus,
            matchMethod: chosen ? "person" : null,
          },
        },
      });

      return {
        lineId: line.id,
        recipeId: line.recipeId,
        ingredient: chosen,
        resolutionStatus: nextStatus,
      };
    });
    return c.json(result);
  })
  /** The loaded products linked from their name, for the operator to find a wrong one and correct it. */
  .get("/operator/catalog/product-links", async (c) => {
    requireOperator(c);
    const query = OperatorProductLinksQuery.safeParse(c.req.query());
    if (!query.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { total, items } = await loadProductsLinkedByName(c.get("deps").db, query.data);
    c.header("Cache-Control", "private, no-store");
    const out: OperatorProductLinks = { total, items: items.map(({ id, ...item }) => ({ productId: id, ...item })) };
    return c.json(out);
  })
  /**
   * The food of a loaded product, or none of the catalogue's: the name never changes it again. For a
   * product in doubt, or for one linked from its name when `expectedIngredientId` says from which food.
   */
  .put("/operator/catalog/products/:productId/match", async (c) => {
    const session = requireOperator(c);
    const productId = uuidParam(c, "productId");
    const body = await jsonBody(c, OperatorProductMatchRequest);
    const { db } = c.get("deps");
    const result = await db.transaction(async (tx): Promise<OperatorProductMatchResponse> => {
      await holdVocabulary(tx);
      const [product] = await tx
        .select({ id: s.products.id })
        .from(s.products)
        .where(and(eq(s.products.id, productId), eq(s.products.scope, "public")))
        .for("update");
      if (!product) throw notFound();
      const before = (await loadProductLinks(tx, [product.id])).get(product.id)!;

      const chosen = body.ingredientId ? (await loadEffectiveIngredients(tx, [body.ingredientId], null)).get(body.ingredientId) : null;
      if (chosen === undefined) {
        throw new AppError(422, "VALIDATION_FAILED", "Scegli un ingrediente pubblico approvato.", {
          fieldErrors: { ingredientId: ["Ingrediente non trovato nel catalogo pubblico."] },
        });
      }
      const after: ProductLink = { mark: { by: "person", outcome: chosen ? "linked" : "none" }, ingredientId: chosen?.id ?? null };
      const answer = { productId: product.id, ingredient: chosen ? { id: chosen.id, name: chosen.canonicalName } : null };
      const correction = body.expectedIngredientId !== undefined;
      const open = correction
        ? before.mark?.by === "auto" && before.mark.outcome === "linked" && before.ingredientId === body.expectedIngredientId
        : before.mark?.outcome === "doubt";
      if (!open) {
        // The same answer sent twice.
        if (before.mark?.by === "person" && before.mark.outcome === after.mark!.outcome && before.ingredientId === after.ingredientId) return answer;
        throw new AppError(
          409,
          "VERSION_CONFLICT",
          correction ? "L'abbinamento di questo prodotto è cambiato nel frattempo. Ricarica l'elenco." : "Questo prodotto non è più da abbinare. Ricarica la coda.",
          { retryable: true },
        );
      }
      await writeProductLink(tx, product.id, before, after);
      await tx.insert(s.auditEvents).values({
        actorPrincipalId: session.principalId,
        action: "catalog.product.match",
        resourceType: "products",
        resourceId: product.id,
        diff: { before, after },
      });
      return answer;
    });
    return c.json(result);
  });
