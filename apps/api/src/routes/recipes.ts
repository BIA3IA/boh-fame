import { randomUUID } from "node:crypto";
import {
  CATEGORY_REQUIRED_MESSAGE,
  CatalogLimits,
  CreateRecipeRequest,
  type DuplicateRecipeDetails,
  IngredientResolveRequest,
  isPublicVisibility,
  LineReviewDecision,
  NewRecipeVersion,
  type OwnRecipeVisibility,
  ProposeIngredientRequest,
  RecipeInput,
  RecipeLimits,
  RecipeLineCorrectionRequest,
  RecipeListQuery,
  RecipeVisibilityUpdate,
  type Attribute,
  type Category,
  type DietaryCheck,
  type IngredientLine,
  type Occasion,
  type RecipeCapabilities,
  type RecipeDetail,
  type RecipeSummary,
  type SourcePermissions,
  type Step,
} from "@boh/contracts";
import { aliasNameOf, canLearnPrivateAlias, normalizeIngredientName, recipeTitleKey } from "@boh/domain";
import { effectiveIngredients, holdVocabulary, loadEffectiveIngredients, publicRecipeSql, recipeReadableBy, recipeVisibleTo, resolveIngredientNames, saveRecipeVersion, schema as s, slugify, suggestIngredients, type Database, type Tx } from "@boh/db";
import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Context, Hono } from "hono";
import { dietaryChecks, dietaryConstraintsOf } from "../dietary/service.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { sourceLabelSql } from "../import/web-source.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { accountIdOf, accountRequired, requireAccount } from "../security/session.ts";
import { holdInOrder, inTransaction } from "../transaction.ts";

const forbiddenPublic = () =>
  new AppError(403, "FORBIDDEN", "Questa ricetta è di tutti ma l'ha scritta qualcun altro: puoi leggerla, non modificarla.");

/** Visible = public and ready, or owned by the caller (spec §13.3 step 1; docs/decisions.md 18/12/2026). */
export const visibleTo = recipeVisibleTo;

/** 409 DUPLICATE_RECIPE (docs/decisions.md, 18/12/2026): the same recipe is already public. */
export function duplicateRecipe(existing: DuplicateRecipeDetails, message: string): AppError {
  return new AppError(409, "DUPLICATE_RECIPE", message, { details: { recipeId: existing.recipeId, title: existing.title } });
}

/**
 * An own recipe made public must not repeat the title of another public recipe: same words,
 * case and accents ignored (recipeTitleKey). Privately, duplicates are fine. Call it inside the
 * transaction that saves, after taking the "recipes:public-titles" lock.
 */
async function publicTitleTaken(tx: Tx, title: string, exceptRecipeId: string | null): Promise<DuplicateRecipeDetails | null> {
  const key = recipeTitleKey(title);
  // Accents are folded in code (Postgres has no unaccent here): the public catalog is small
  // (a few hundred titles), so one narrow query and a scan in memory are enough.
  const rows = await tx
    .select({ id: s.recipes.id, title: s.recipeVersions.title })
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(exceptRecipeId ? and(publicRecipeSql(), sql`${s.recipes.id} <> ${exceptRecipeId}`) : publicRecipeSql());
  const hit = rows.find((r) => recipeTitleKey(r.title) === key);
  return hit ? { recipeId: hit.id, title: hit.title } : null;
}

const lockPublicTitles = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('recipes:public-titles'))`);
const duplicateTitle = (d: DuplicateRecipeDetails) =>
  duplicateRecipe(d, `C'è già una ricetta pubblica che si chiama «${d.title}». Cambia il titolo oppure tienila per te.`);

export const baseColumns = {
  id: s.recipes.id,
  slug: s.recipes.slug,
  visibility: s.recipes.visibility,
  status: s.recipes.status,
  ownerPrincipalId: s.recipes.ownerPrincipalId,
  canonicalUrl: s.recipes.canonicalUrl,
  version: s.recipes.version,
  versionId: s.recipeVersions.id,
  revision: s.recipeVersions.revision,
  versionCreatedAt: s.recipeVersions.createdAt,
  title: s.recipeVersions.title,
  description: s.recipeVersions.description,
  author: s.recipeVersions.author,
  imageUrl: s.recipeVersions.imageUrl,
  imageAlt: s.recipeVersions.imageAlt,
  difficulty: s.recipeVersions.difficulty,
  yieldRaw: s.recipeVersions.yieldRaw,
  yieldKind: s.recipeVersions.yieldKind,
  yieldValue: s.recipeVersions.yieldValue,
  prepMinutes: s.recipeVersions.prepMinutes,
  cookMinutes: s.recipeVersions.cookMinutes,
  restMinutes: s.recipeVersions.restMinutes,
  activeMinutes: s.recipeVersions.activeMinutes,
  totalMinutes: s.recipeVersions.totalMinutes,
  totalIsDerived: s.recipeVersions.totalIsDerived,
  sourceKey: s.recipeSources.key,
  sourceName: sourceLabelSql(s.recipes.canonicalUrl),
  permissions: s.recipeSources.permissions,
  /** An own recipe written from a bookmark cites its link (docs/algoritmi/import.md §3.3). */
  citedUrl: sql<string | null>`${s.recipeVersions.provenance}->>'citedUrl'`,
};
type ColumnData<C> = C extends SQL<infer T> ? T : C extends { _: { data: infer D; notNull: infer N } } ? D | (N extends true ? never : null) : never;
export type BaseRow = { [K in keyof typeof baseColumns]: ColumnData<(typeof baseColumns)[K]> };

/** Trim the decimal tail Postgres numeric(20,6) adds: "4.000000" → "4". */
function dec(v: string | null): string | null {
  if (v === null) return null;
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}

export interface PageExtras {
  tags: Map<string, Array<{ type: string; slug: string }>>;
  counts: Map<string, number>;
  favorites: Set<string>;
  /** Against the account's allergies and avoided foods, by version id; empty without a profile. */
  dietary: Map<string, DietaryCheck>;
}

/**
 * Tags, counts, favourites and the dietary check of a page of recipes.
 * `principalId` must be an account (accountIdOf): guests have no favourites and no profile.
 */
export async function loadExtras(db: Database, rows: BaseRow[], principalId: string | null): Promise<PageExtras> {
  const versionIds = rows.map((r) => r.versionId);
  const tags = new Map<string, Array<{ type: string; slug: string }>>();
  const counts = new Map<string, number>();
  const favorites = new Set<string>();
  let dietary = new Map<string, DietaryCheck>();
  if (versionIds.length === 0) return { tags, counts, favorites, dietary };
  const tagRows = await db
    .select({ versionId: s.recipeVersionTags.recipeVersionId, type: s.tags.type, slug: s.tags.slug })
    .from(s.recipeVersionTags)
    .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
    .where(inArray(s.recipeVersionTags.recipeVersionId, versionIds))
    .orderBy(asc(s.tags.slug));
  for (const t of tagRows) {
    const list = tags.get(t.versionId) ?? [];
    list.push({ type: t.type, slug: t.slug });
    tags.set(t.versionId, list);
  }
  const countRows = await db
    .select({ versionId: s.recipeIngredients.recipeVersionId, n: sql<number>`count(*)::int` })
    .from(s.recipeIngredients)
    .where(inArray(s.recipeIngredients.recipeVersionId, versionIds))
    .groupBy(s.recipeIngredients.recipeVersionId);
  for (const c of countRows) counts.set(c.versionId, c.n);
  if (principalId) {
    const favRows = await db
      .select({ recipeId: s.favorites.recipeId })
      .from(s.favorites)
      .where(and(eq(s.favorites.principalId, principalId), inArray(s.favorites.recipeId, rows.map((r) => r.id))));
    for (const f of favRows) favorites.add(f.recipeId);
    const profile = await dietaryConstraintsOf(db, principalId);
    if (profile) dietary = await dietaryChecks(db, versionIds, profile, principalId);
  }
  return { tags, counts, favorites, dietary };
}

export function toSummary(r: BaseRow, x: PageExtras, principalId: string | null): RecipeSummary {
  const perms = r.permissions as SourcePermissions;
  const isOwn = principalId !== null && r.ownerPrincipalId === principalId;
  const tagList = x.tags.get(r.versionId) ?? [];
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    visibility: r.visibility,
    status: r.status,
    isOwn,
    isFavorite: x.favorites.has(r.id),
    attribution: { sourceKey: r.sourceKey, sourceName: r.sourceName, author: r.author, url: r.canonicalUrl ?? (r.sourceKey === "own" ? r.citedUrl : null) },
    // Third-party photos are linked only when the source allows it, never rehosted.
    imageUrl: isOwn || perms.publishImagesAllowed ? r.imageUrl : null,
    imageAlt: isOwn || perms.publishImagesAllowed ? r.imageAlt : null,
    categories: tagList.filter((t) => t.type === "category").map((t) => t.slug as Category),
    difficulty: r.difficulty,
    times: {
      prepMinutes: r.prepMinutes,
      cookMinutes: r.cookMinutes,
      restMinutes: r.restMinutes,
      activeMinutes: r.activeMinutes,
      totalMinutes: r.totalMinutes,
      totalIsDerived: r.totalIsDerived,
    },
    yield: { raw: r.yieldRaw, kind: r.yieldKind, value: dec(r.yieldValue) },
    ingredientCount: x.counts.get(r.versionId) ?? 0,
    dietary: x.dietary.get(r.versionId) ?? null,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function encodeCursor(title: string, id: string): string {
  return Buffer.from(JSON.stringify([title.toLowerCase(), id])).toString("base64url");
}
function decodeCursor(cursor: string): [string, string] | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    // The id goes into a uuid comparison: anything else would be a database error (500), not a bad cursor.
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string" && UUID_RE.test(v[1])) return [v[0], v[1]];
  } catch {
    /* fallthrough */
  }
  return null;
}

export const hasTag = (type: "category" | "occasion" | "attribute", slugs: string[]) => sql`exists (
  select 1 from ${s.recipeVersionTags} rvt join ${s.tags} t on t.id = rvt.tag_id
  where rvt.recipe_version_id = ${s.recipeVersions.id} and t.type = ${type} and t.slug in ${slugs})`;

/** One filter object for catalog, search and proposals (spec §13.1). */
export interface CatalogConditions {
  q: string;
  categories: string[];
  occasions: string[];
  attributes: string[];
  difficulty: string[];
  maxTotalMinutes: number | null;
  mine: boolean;
}

export function catalogConditions(principalId: string | null, f: CatalogConditions): SQL[] {
  const where: SQL[] = [visibleTo(principalId)];
  if (f.mine) where.push(principalId ? eq(s.recipes.ownerPrincipalId, principalId) : sql`false`);
  if (f.q) where.push(sql`${s.recipeVersions.title} ilike ${`%${f.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`}`);
  // Categories are OR'd, groups are AND'd (spec §13.1).
  if (f.categories.length) where.push(hasTag("category", f.categories));
  if (f.occasions.length) where.push(hasTag("occasion", f.occasions));
  for (const a of f.attributes) where.push(hasTag("attribute", [a]));
  if (f.difficulty.length) where.push(inArray(s.recipeVersions.difficulty, f.difficulty as Array<"very_easy" | "easy" | "medium" | "hard">));
  // Unknown time never passes a hard time limit (spec §7.5, AC-30).
  if (f.maxTotalMinutes !== null)
    where.push(sql`${s.recipeVersions.totalMinutes} is not null and ${s.recipeVersions.totalMinutes} <= ${f.maxTotalMinutes}`);
  return where;
}

async function loadRecipeRow(db: Database, id: string, principalId: string | null, versionId?: string): Promise<BaseRow | null> {
  const [row] = await db
    .select(baseColumns)
    .from(s.recipes)
    .innerJoin(
      s.recipeVersions,
      versionId
        ? and(eq(s.recipeVersions.recipeId, s.recipes.id), eq(s.recipeVersions.id, versionId))
        : eq(s.recipeVersions.id, s.recipes.currentVersionId),
    )
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    // Opening by id also reaches the recipes shared with my houses (condivisione.md §12).
    .where(and(eq(s.recipes.id, id), recipeReadableBy(principalId)));
  return (row as BaseRow | undefined) ?? null;
}

export async function loadDetail(db: Database, id: string, principalId: string | null, versionId?: string): Promise<RecipeDetail | null> {
  const row = await loadRecipeRow(db, id, principalId, versionId);
  if (!row) return null;
  const extras = await loadExtras(db, [row], principalId);
  const summary = toSummary(row, extras, principalId);
  const perms = row.permissions as SourcePermissions;

  const eff = effectiveIngredients(principalId);
  const [versions, current, lines, steps] = await Promise.all([
    db
      .select({ id: s.recipeVersions.id, revision: s.recipeVersions.revision, createdAt: s.recipeVersions.createdAt })
      .from(s.recipeVersions)
      .where(eq(s.recipeVersions.recipeId, id))
      .orderBy(desc(s.recipeVersions.revision)),
    db
      .select({ id: s.recipeVersions.id, revision: s.recipeVersions.revision, createdAt: s.recipeVersions.createdAt })
      .from(s.recipeVersions)
      .innerJoin(s.recipes, eq(s.recipes.currentVersionId, s.recipeVersions.id))
      .where(eq(s.recipes.id, id)),
    // Each line's ingredient as the reader sees it: a merged one as its target, someone else's
    // private one, or a broken redirect, as no ingredient (alimenti.md §3.4, §3.6).
    db
      .select({ line: s.recipeIngredients, ingredientId: eff.id, ingredientName: eff.canonicalName })
      .from(s.recipeIngredients)
      .leftJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
      .where(eq(s.recipeIngredients.recipeVersionId, row.versionId))
      .orderBy(asc(s.recipeIngredients.position)),
    db.select().from(s.recipeSteps).where(eq(s.recipeSteps.recipeVersionId, row.versionId)).orderBy(asc(s.recipeSteps.position)),
  ]);

  // «Da rivedere» (alimenti.md §6.8) is the owner's business, on the revision that is current.
  // Read as the recipe's readers read it, like the PUT that saves the choice: a public recipe only
  // uses public approved ingredients (§3.4), even when its owner could see a private one.
  const showReview = summary.isOwn && current[0]?.id === row.versionId;
  const marked = showReview ? lines.filter(({ line: l }) => l.reviewCandidateIds && l.reviewMarkedAt) : [];
  const usable = marked.length
    ? await loadEffectiveIngredients(
        db,
        marked.flatMap(({ line: l }) => [...(l.reviewCandidateIds ?? []), ...(l.ingredientId ? [l.ingredientId] : [])]),
        reviewContext(row.visibility, principalId),
      )
    : new Map<string, { id: string; canonicalName: string }>();
  const reviewOf = (l: (typeof lines)[number]["line"]): IngredientLine["review"] => {
    if (!showReview || !l.reviewCandidateIds || !l.reviewMarkedAt) return null;
    const kept = l.ingredientId ? usable.get(l.ingredientId) : undefined;
    const candidates = new Map<string, string>();
    for (const cid of l.reviewCandidateIds) {
      const e = usable.get(cid);
      if (e && e.id !== kept?.id) candidates.set(e.id, e.canonicalName);
    }
    return {
      current: kept ? { id: kept.id, name: kept.canonicalName } : null,
      candidates: [...candidates].map(([id, name]) => ({ id, name })),
      markedAt: l.reviewMarkedAt.toISOString(),
    };
  };

  const ingredients: IngredientLine[] = lines.map(({ line: l, ingredientId, ingredientName }) => ({
    id: l.id,
    position: l.position,
    rawText: l.rawText,
    section: l.section,
    name: l.name,
    ingredient: ingredientId && ingredientName ? { id: ingredientId, name: ingredientName } : null,
    // A match the reader can't see is no match for them: the line is unrecognised.
    resolutionStatus: l.ingredientId && !ingredientId ? "unresolved" : l.resolutionStatus,
    quantityKind: l.quantityKind,
    quantityMin: dec(l.quantityMin),
    quantityMax: dec(l.quantityMax),
    unit: l.unit,
    unitText: l.unitText,
    preparationNote: l.preparationNote,
    optional: l.optional,
    alternativeGroup: l.alternativeGroup,
    scaling: l.scaling,
    review: reviewOf(l),
  }));
  const canShowInstructions = summary.isOwn || perms.publishInstructionsAllowed;
  const stepList: Step[] | null = canShowInstructions
    ? steps.map((st) => ({ id: st.id, position: st.position, section: st.section, text: st.text, timerSeconds: st.timerSeconds }))
    : null;
  const capabilities: RecipeCapabilities = {
    canScale: summary.yield.kind !== "unknown" && summary.yield.value !== null,
    canShowInstructions,
    canShowImage: summary.isOwn || perms.publishImagesAllowed,
    canEdit: summary.isOwn,
    // Quotes need at least one line; missing prices are a partial quote, not a refusal.
    canEstimateCost: ingredients.length > 0,
  };
  const ref = (v: { id: string; revision: number; createdAt: Date }) => ({ id: v.id, revision: v.revision, createdAt: v.createdAt.toISOString() });
  const tagList = extras.tags.get(row.versionId) ?? [];
  return {
    ...summary,
    version: row.version,
    currentVersion: ref(current[0]!),
    shownVersion: ref({ id: row.versionId, revision: row.revision, createdAt: row.versionCreatedAt }),
    versions: versions.map(ref),
    occasions: tagList.filter((t) => t.type === "occasion").map((t) => t.slug as Occasion),
    attributes: tagList.filter((t) => t.type === "attribute").map((t) => t.slug as Attribute),
    ingredients,
    steps: stepList,
    capabilities,
  };
}

/** Whose catalogue a line «da rivedere» is settled with: a public recipe's is everyone's (alimenti.md §3.4). */
const reviewContext = (visibility: RecipeSummary["visibility"], principalId: string | null) => (isPublicVisibility(visibility) ? null : principalId);

/** Distinguish "not yours" (404) from "public, read-only" (403) for write attempts. */
async function requireOwnRecipe(db: Database | Tx, id: string, principalId: string) {
  const [row] = await db
    .select({ id: s.recipes.id, owner: s.recipes.ownerPrincipalId, visibility: s.recipes.visibility, status: s.recipes.status, version: s.recipes.version, sourceKey: s.recipeSources.key })
    .from(s.recipes)
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(eq(s.recipes.id, id));
  if (!row) throw notFound();
  if (row.owner === principalId) return row;
  if (isPublicVisibility(row.visibility) && row.status === "ready") throw forbiddenPublic();
  throw notFound();
}

/**
 * Who can read the recipe after an edit. Only own recipes («own» source) switch between
 * «Rendila pubblica» and «Tienila per te»; imports keep theirs (public, or private for the
 * extra copies of a page someone else made public first).
 */
function nextVisibility(row: { sourceKey: string; visibility: RecipeSummary["visibility"] }, requested: OwnRecipeVisibility | undefined): RecipeSummary["visibility"] {
  if (requested === undefined || requested === row.visibility) return row.visibility;
  if (row.sourceKey !== "own") throw importsKeepVisibility();
  return requested;
}

const importsKeepVisibility = () =>
  new AppError(422, "VALIDATION_FAILED", "Le ricette importate restano come sono: pubbliche, con il link all'originale.", {
    fieldErrors: { visibility: ["Si sceglie solo per le ricette scritte da te."] },
  });

/**
 * A recipe the caller cannot read. A guest's own recipe from before accounts
 * were required is not "gone": it comes back with sign-in, so say that.
 * Anything else stays a plain 404 (AC-49).
 */
async function missingRecipe(c: Context<AppEnv>, id: string): Promise<AppError> {
  const session = c.get("session");
  if (session?.kind !== "guest") return notFound();
  const [row] = await c
    .get("deps")
    .db.select({ id: s.recipes.id })
    .from(s.recipes)
    .where(and(eq(s.recipes.id, id), eq(s.recipes.ownerPrincipalId, session.principalId)));
  return row ? accountRequired(session) : notFound();
}

export const recipeRoutes = new Hono<AppEnv>()
  .get("/recipes", async (c) => {
    const parsed = RecipeListQuery.safeParse({
      ...c.req.query(),
      category: c.req.queries("category")?.join(","),
      difficulty: c.req.queries("difficulty")?.join(","),
      occasion: c.req.queries("occasion")?.join(","),
      attribute: c.req.queries("attribute")?.join(","),
    });
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Filtri non validi.");
    const q = parsed.data;
    const principalId = accountIdOf(c);
    // "Le mie ricette" are private data: an account's only (guests see the public catalog).
    if (q.mine && !principalId) throw accountRequired(c.get("session"));
    const { db } = c.get("deps");

    const where: SQL[] = catalogConditions(principalId, {
      q: q.q ?? "",
      categories: q.category,
      occasions: q.occasion,
      attributes: q.attribute,
      difficulty: q.difficulty,
      maxTotalMinutes: q.maxTotalMinutes ?? null,
      mine: q.mine,
    });
    if (q.cursor) {
      const cur = decodeCursor(q.cursor);
      if (!cur) throw new AppError(422, "VALIDATION_FAILED", "Cursore non valido.");
      where.push(sql`(lower(${s.recipeVersions.title}), ${s.recipes.id}) > (${cur[0]}, ${cur[1]}::uuid)`);
    }

    const rows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(and(...where))
      .orderBy(sql`lower(${s.recipeVersions.title})`, asc(s.recipes.id))
      .limit(q.limit + 1)) as BaseRow[];
    const page = rows.slice(0, q.limit);
    const extras = await loadExtras(db, page, principalId);
    const last = page[page.length - 1];
    c.header("Cache-Control", "private, no-store");
    return c.json({
      items: page.map((r) => toSummary(r, extras, principalId)),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last.title, last.id) : null,
    });
  })
  .get("/recipes/:id", async (c) => {
    const id = uuidParam(c, "id");
    const detail = await loadDetail(c.get("deps").db, id, accountIdOf(c));
    if (!detail) throw await missingRecipe(c, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(detail);
  })
  .get("/recipes/:id/versions/:versionId", async (c) => {
    const id = uuidParam(c, "id");
    const versionId = uuidParam(c, "versionId");
    const detail = await loadDetail(c.get("deps").db, id, accountIdOf(c), versionId);
    if (!detail) throw await missingRecipe(c, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(detail);
  })
  .post("/recipes", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, CreateRecipeRequest);
    const { visibility, bookmarkId, ...input } = body;
    const { db } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, "recipes.create", body, async () => {
      const recipeId = await db.transaction(async (tx) => {
        // Serialize creations per principal so the limit holds under concurrency.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`recipes:${session.principalId}`}))`);
        if (visibility === "public") {
          await lockPublicTitles(tx);
          const taken = await publicTitleTaken(tx, input.title, null);
          if (taken) throw duplicateTitle(taken);
        }
        const [{ n } = { n: 0 }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(s.recipes)
          .where(eq(s.recipes.ownerPrincipalId, session.principalId));
        if (n >= RecipeLimits.privateRecipesPerPrincipal) {
          throw new AppError(
            409,
            "LIMIT_REACHED",
            `Hai raggiunto il limite di ${RecipeLimits.privateRecipesPerPrincipal} ricette personali. Eliminane qualcuna per aggiungerne altre.`,
          );
        }
        // «Scrivila tu» from a bookmark (docs/algoritmi/import.md §3.3): the recipe cites the link,
        // and the bookmark is done. Only one's own bookmark; anything else is not found.
        const [bookmark] = bookmarkId
          ? await tx
              .select({ id: s.recipeBookmarks.id, url: s.recipeBookmarks.url })
              .from(s.recipeBookmarks)
              .where(and(eq(s.recipeBookmarks.id, bookmarkId), eq(s.recipeBookmarks.ownerPrincipalId, session.principalId)))
              .for("update")
          : [];
        if (bookmarkId && !bookmark) throw notFound();
        const [source] = await tx.select({ id: s.recipeSources.id }).from(s.recipeSources).where(eq(s.recipeSources.key, "own"));
        if (!source) throw new Error("Registro fonti mancante: esegui il seed");
        const [recipe] = await tx
          .insert(s.recipes)
          .values({ ownerPrincipalId: session.principalId, visibility, sourceId: source.id, slug: slugify(input.title), status: "ready" })
          .returning({ id: s.recipes.id });
        await saveRecipeVersion(tx, {
          recipeId: recipe!.id,
          revision: 1,
          input,
          principalId: session.principalId,
          publicRecipe: isPublicVisibility(visibility),
          provenance: bookmark ? { kind: "manual", citedUrl: bookmark.url } : { kind: "manual" },
        });
        if (bookmark) await tx.delete(s.recipeBookmarks).where(eq(s.recipeBookmarks.id, bookmark.id));
        return recipe!.id;
      });
      return { status: 201, body: (await loadDetail(db, recipeId, session.principalId))! };
    });
    return c.json(result.body, result.status);
  })
  .post("/recipes/:id/versions", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, NewRecipeVersion);
    const { db } = c.get("deps");
    const own = await requireOwnRecipe(db, id, session.principalId);
    const visibility = nextVisibility(own, body.visibility);
    const input = RecipeInput.parse(body.recipe);
    // An import keeps its category in every revision (docs/algoritmi/import.md §6.2).
    if (own.sourceKey !== "own" && input.categories.length === 0) {
      throw new AppError(422, "VALIDATION_FAILED", CATEGORY_REQUIRED_MESSAGE, { fieldErrors: { "recipe.categories": [CATEGORY_REQUIRED_MESSAGE] } });
    }
    await db.transaction(async (tx) => {
      // Own recipes that are (or become) public keep a title no other public recipe has.
      if (own.sourceKey === "own" && visibility === "public") {
        await lockPublicTitles(tx);
        const taken = await publicTitleTaken(tx, input.title, id);
        if (taken) throw duplicateTitle(taken);
      }
      const [bumped] = await tx
        .update(s.recipes)
        .set({ version: sql`${s.recipes.version} + 1`, slug: slugify(body.recipe.title), visibility, updatedAt: sql`now()` })
        .where(and(eq(s.recipes.id, id), eq(s.recipes.ownerPrincipalId, session.principalId), eq(s.recipes.version, body.expectedVersion)))
        .returning({ id: s.recipes.id });
      if (!bumped) {
        const [cur] = await tx.select({ version: s.recipes.version }).from(s.recipes).where(eq(s.recipes.id, id));
        throw versionConflict(cur?.version ?? 0);
      }
      const [{ max } = { max: 0 }] = await tx
        .select({ max: sql<number>`coalesce(max(${s.recipeVersions.revision}), 0)::int` })
        .from(s.recipeVersions)
        .where(eq(s.recipeVersions.recipeId, id));
      // A recipe written from a bookmark keeps citing its link in every revision.
      const [cited] = await tx
        .select({ url: sql<string | null>`${s.recipeVersions.provenance}->>'citedUrl'` })
        .from(s.recipes)
        .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
        .where(eq(s.recipes.id, id));
      await saveRecipeVersion(tx, {
        recipeId: id,
        revision: max + 1,
        input,
        principalId: session.principalId,
        publicRecipe: isPublicVisibility(visibility),
        provenance: cited?.url ? { kind: "manual", citedUrl: cited.url } : { kind: "manual" },
      });
    });
    return c.json((await loadDetail(db, id, session.principalId))!, 201);
  })
  .put("/recipes/:id/visibility", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, RecipeVisibilityUpdate);
    const { db } = c.get("deps");
    const own = await requireOwnRecipe(db, id, session.principalId);
    if (own.sourceKey !== "own") throw importsKeepVisibility();
    const visibility = body.visibility;
    // Already so: nothing to save, and a retry of a switch that went through is not a conflict.
    if (visibility === own.visibility) return c.json((await loadDetail(db, id, session.principalId))!);
    await db.transaction(async (tx) => {
      // Locks in the same order as a new revision: the public titles, then the recipe.
      if (visibility === "public") await lockPublicTitles(tx);
      // The version first: a stale switch is a conflict, whatever the title check would say.
      const [locked] = await tx
        .select({ version: s.recipes.version })
        .from(s.recipes)
        .where(and(eq(s.recipes.id, id), eq(s.recipes.ownerPrincipalId, session.principalId)))
        // Not «for update»: that would wait for whoever is putting the recipe on a meal, with the public titles in hand.
        .for("no key update");
      if (!locked || locked.version !== body.expectedVersion) throw versionConflict(locked?.version ?? 0);
      if (visibility === "public") {
        const [current] = await tx
          .select({ title: s.recipeVersions.title })
          .from(s.recipes)
          .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
          .where(eq(s.recipes.id, id));
        const taken = await publicTitleTaken(tx, current?.title ?? "", id);
        if (taken) throw duplicateTitle(taken);
      }
      await tx
        .update(s.recipes)
        .set({ version: sql`${s.recipes.version} + 1`, visibility, updatedAt: sql`now()` })
        .where(and(eq(s.recipes.id, id), eq(s.recipes.ownerPrincipalId, session.principalId)));
    });
    return c.json((await loadDetail(db, id, session.principalId))!);
  })
  /**
   * The owner settles a line «da rivedere» (alimenti.md §6.8): keep its ingredient (null) or take
   * one of the proposals. Either way the line becomes the owner's choice («confirmed»), the job
   * never touches it again, and no revision is created: only the match changes, as with the job.
   * Keeping an ingredient the recipe can no longer use leaves the line unrecognised instead.
   */
  .put("/recipes/:id/lines/:lineId/review", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lineId = uuidParam(c, "lineId");
    const body = await jsonBody(c, LineReviewDecision);
    const { db } = c.get("deps");
    const own = await requireOwnRecipe(db, id, session.principalId);
    const t = s.recipeIngredients;
    await db.transaction(async (tx) => {
      // Before reading the proposals: a merge undone in between would change what they are.
      await holdVocabulary(tx);
      const [line] = await tx
        .select({ id: t.id, name: t.name, rawText: t.rawText, ingredientId: t.ingredientId, status: t.resolutionStatus, candidates: t.reviewCandidateIds })
        .from(t)
        .innerJoin(s.recipes, eq(s.recipes.currentVersionId, t.recipeVersionId))
        .where(and(eq(s.recipes.id, id), eq(t.id, lineId)));
      if (!line) throw notFound();
      if (!line.candidates) {
        // Already settled: the same answer again (a retry) is fine, anything else is stale.
        const kept = body.ingredientId === null && (line.status === "confirmed" || (line.status === "unresolved" && line.ingredientId === null));
        if (kept || (line.status === "confirmed" && body.ingredientId === line.ingredientId)) return;
        throw new AppError(409, "VERSION_CONFLICT", "Questa riga non è più da rivedere. Ricarica la ricetta.", { retryable: true });
      }
      // Read as the recipe may use it: a public recipe only public approved ones (§3.4), as the GET shows them.
      const usable = await loadEffectiveIngredients(tx, [...line.candidates, ...(line.ingredientId ? [line.ingredientId] : [])], reviewContext(own.visibility, session.principalId));
      // Keeping: the ingredient as it reads now. One the recipe can no longer use (someone's private
      // one on a public recipe, a broken redirect) is not kept: the line becomes unrecognised.
      const chosen =
        body.ingredientId !== null
          ? line.candidates.map((cid) => usable.get(cid)).find((e) => e?.id === body.ingredientId)
          : line.ingredientId
            ? usable.get(line.ingredientId)
            : undefined;
      if (body.ingredientId !== null && !chosen) {
        throw new AppError(422, "VALIDATION_FAILED", "Scegli uno degli ingredienti proposti.", { fieldErrors: { ingredientId: ["Non è tra quelli proposti."] } });
      }
      const rows = await tx
        .update(t)
        .set(
          chosen
            ? { ingredientId: chosen.id, resolutionStatus: "confirmed", matchMethod: "person", reviewCandidateIds: null, reviewMarkedAt: null }
            : { ingredientId: null, resolutionStatus: "unresolved", matchMethod: null, reviewCandidateIds: null, reviewMarkedAt: null },
        )
        .where(and(eq(t.id, line.id), isNotNull(t.reviewMarkedAt)))
        .returning({ id: t.id });
      if (rows.length === 0) throw new AppError(409, "VERSION_CONFLICT", "Questa riga non è più da rivedere. Ricarica la ricetta.", { retryable: true });
      if (body.ingredientId !== null && chosen) {
        const aliasNormalized = normalizeIngredientName(aliasNameOf(line));
        if (aliasNormalized.length >= 2 && aliasNormalized.length <= 80 && canLearnPrivateAlias(`${line.name} ${line.rawText}`, chosen)) {
          await tx
            .insert(s.ingredientAliases)
            .values({
              aliasNormalized,
              locale: "it",
              ingredientId: chosen.id,
              scope: "private",
              ownerPrincipalId: session.principalId,
              status: "approved",
              kind: null,
              source: "utente",
            })
            .onConflictDoNothing();
        }
      }
    });
    return c.json((await loadDetail(db, id, session.principalId))!);
  })
  /**
   * Personal correction on someone else's public recipe (alimenti.md §3.4, decision 13):
   * counts only in this person's costs and lists, never touches the recipe, and enters the
   * operator's queue as a proposal (`reviewStatus = 'pending'`).
   */
  .put("/recipes/:id/lines/:lineId/correction", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lineId = uuidParam(c, "lineId");
    const body = await jsonBody(c, RecipeLineCorrectionRequest);
    const { db } = c.get("deps");
    const [row] = await db
      .select({
        recipeId: s.recipes.id,
        owner: s.recipes.ownerPrincipalId,
        visibility: s.recipes.visibility,
        status: s.recipes.status,
        lineId: s.recipeIngredients.id,
        currentIngredientId: s.recipeIngredients.ingredientId,
      })
      .from(s.recipes)
      .innerJoin(s.recipeIngredients, eq(s.recipeIngredients.recipeVersionId, s.recipes.currentVersionId))
      .where(and(eq(s.recipes.id, id), eq(s.recipeIngredients.id, lineId), recipeReadableBy(session.principalId)));
    if (!row) throw notFound();
    if (!isPublicVisibility(row.visibility) || row.status !== "ready" || row.owner === session.principalId) {
      throw new AppError(
        422,
        "VALIDATION_FAILED",
        "Le correzioni personali richiedono una ricetta pubblica pronta di un’altra persona.",
      );
    }
    const eff = await loadEffectiveIngredients(
      db,
      row.currentIngredientId ? [body.ingredientId, row.currentIngredientId] : [body.ingredientId],
      null,
    );
    const target = eff.get(body.ingredientId);
    if (!target) {
      throw new AppError(422, "VALIDATION_FAILED", "Scegli un ingrediente pubblico del catalogo.", {
        fieldErrors: { ingredientId: ["Ingrediente non trovato nel catalogo pubblico."] },
      });
    }
    const currentEffective = row.currentIngredientId ? (eff.get(row.currentIngredientId) ?? null) : null;
    if (currentEffective && currentEffective.id === target.id) {
      throw new AppError(422, "VALIDATION_FAILED", "Questa riga è già abbinata a questo ingrediente.", {
        fieldErrors: { ingredientId: ["Corrisponde già all'ingrediente attuale della riga."] },
      });
    }
    const [saved] = await db
      .insert(s.recipeIngredientCorrections)
      .values({
        principalId: session.principalId,
        recipeIngredientId: row.lineId,
        ingredientId: target.id,
        reviewStatus: "pending",
      })
      .onConflictDoUpdate({
        target: [s.recipeIngredientCorrections.principalId, s.recipeIngredientCorrections.recipeIngredientId],
        set: { ingredientId: target.id, reviewStatus: "pending", updatedAt: sql`now()` },
      })
      .returning();
    return c.json({
      id: saved!.id,
      recipeId: row.recipeId,
      lineId: row.lineId,
      ingredient: { id: target.id, name: target.canonicalName },
      reviewStatus: saved!.reviewStatus,
      updatedAt: saved!.updatedAt.toISOString(),
    });
  })
  .delete("/recipes/:id/lines/:lineId/correction", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const lineId = uuidParam(c, "lineId");
    const { db } = c.get("deps");
    const [row] = await db
      .select({ lineId: s.recipeIngredients.id })
      .from(s.recipes)
      .innerJoin(s.recipeIngredients, eq(s.recipeIngredients.recipeVersionId, s.recipes.currentVersionId))
      .where(and(eq(s.recipes.id, id), eq(s.recipeIngredients.id, lineId), recipeReadableBy(session.principalId)));
    if (!row) throw notFound();
    await db
      .delete(s.recipeIngredientCorrections)
      .where(and(eq(s.recipeIngredientCorrections.principalId, session.principalId), eq(s.recipeIngredientCorrections.recipeIngredientId, row.lineId)));
    return c.body(null, 204);
  })
  .delete("/recipes/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    // The recipe and then the meals, options and lists that point to it: it may cross who is moving two of them.
    await inTransaction(db, async (tx) => {
      await requireOwnRecipe(tx, id, session.principalId);
      // Emptying a line of a list, or of what was cooked, checks its list and its pantry too: those come before the recipe (A.4).
      await holdInOrder(tx, {
        pantries: sql`id in (select pantry_id from cooking_records where recipe_id = ${id}::uuid)`,
        shopping_lists: sql`id in (select list_id from list_recipe_selections where recipe_id = ${id}::uuid)`,
        recipes: sql`id = ${id}::uuid`,
      });
      // Quotes keep their own snapshot (quote_links set null): the recipe can go for real.
      await tx.delete(s.recipes).where(and(eq(s.recipes.id, id), eq(s.recipes.ownerPrincipalId, session.principalId)));
    });
    return c.body(null, 204);
  })
  .get("/favorites", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    const { db } = c.get("deps");
    const rows = (await db
      .select(baseColumns)
      .from(s.favorites)
      .innerJoin(s.recipes, eq(s.recipes.id, s.favorites.recipeId))
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(and(eq(s.favorites.principalId, session.principalId), visibleTo(session.principalId)))
      .orderBy(desc(s.favorites.createdAt), asc(s.recipes.id))) as BaseRow[];
    const extras = await loadExtras(db, rows, session.principalId);
    return c.json({ items: rows.map((r) => toSummary(r, extras, session.principalId)), nextCursor: null });
  })
  .put("/favorites/:recipeId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "recipeId");
    const { db } = c.get("deps");
    // Only what one sees in the catalog: a recipe shared with a house is read there, not collected.
    const [visible] = await db.select({ id: s.recipes.id }).from(s.recipes).where(and(eq(s.recipes.id, id), visibleTo(session.principalId)));
    if (!visible) throw notFound();
    await db.insert(s.favorites).values({ principalId: session.principalId, recipeId: id }).onConflictDoNothing();
    return c.body(null, 204);
  })
  .delete("/favorites/:recipeId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "recipeId");
    await c
      .get("deps")
      .db.delete(s.favorites)
      .where(and(eq(s.favorites.principalId, session.principalId), eq(s.favorites.recipeId, id)));
    return c.body(null, 204);
  })
  .get("/ingredients/suggest", async (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 80);
    const items = await suggestIngredients(c.get("deps").db, q, accountIdOf(c));
    // The answer depends on the account (its private ingredients): never reused across sessions.
    c.header("Cache-Control", "private, max-age=60");
    c.header("Vary", "Cookie");
    return c.json({ items });
  })
  .post("/ingredients/resolve", async (c) => {
    const body = await jsonBody(c, IngredientResolveRequest);
    const items = await resolveIngredientNames(c.get("deps").db, body.names, accountIdOf(c));
    return c.json({ items });
  })
  /**
   * Propose a new ingredient (alimenti.md §3.4, decision 3): born private and pending.
   * Usable immediately in the proposer's private recipes; becomes public only when the
   * operator approves it. Keys live under `priv-<uuid>`, outside the seed's namespace.
   */
  .post("/ingredients/proposals", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, ProposeIngredientRequest);
    const normalized = normalizeIngredientName(body.name);
    if (normalized.length < 2) {
      throw new AppError(422, "VALIDATION_FAILED", "Scrivi un nome valido per l'ingrediente.", {
        fieldErrors: { name: ["Scrivi almeno 2 lettere."] },
      });
    }
    const { db } = c.get("deps");
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ingredients:${session.principalId}`}))`);
      // One merged into another of theirs still takes its place: undoing the merge brings it back.
      const into = alias(s.ingredients, "into");
      const all = await tx
        .select({ canonicalName: s.ingredients.canonicalName, status: s.ingredients.status })
        .from(s.ingredients)
        .leftJoin(into, eq(into.id, s.ingredients.mergedIntoId))
        .where(and(eq(s.ingredients.ownerPrincipalId, session.principalId), or(ne(s.ingredients.status, "merged"), eq(into.ownerPrincipalId, session.principalId))));
      const existing = all.filter((e) => e.status !== "merged");
      if (all.length >= CatalogLimits.privateIngredientsPerPrincipal) {
        throw new AppError(
          409,
          "LIMIT_REACHED",
          `Hai raggiunto il limite di ${CatalogLimits.privateIngredientsPerPrincipal} ingredienti personali proposti.`,
        );
      }
      if (existing.some((e) => normalizeIngredientName(e.canonicalName) === normalized)) {
        throw new AppError(409, "INGREDIENT_EXISTS", "Hai già proposto un ingrediente con questo nome.");
      }
      const [row] = await tx
        .insert(s.ingredients)
        .values({
          key: `priv-${randomUUID()}`,
          canonicalName: body.name,
          pluralName: body.pluralName,
          baseDimension: body.baseDimension,
          department: body.department,
          status: "pending",
          ownerPrincipalId: session.principalId,
          allergens: null,
          mayContain: [],
          acceptedByParent: false,
        })
        .returning();
      return row!;
    });
    return c.json(
      {
        id: created.id,
        name: created.canonicalName,
        pluralName: created.pluralName,
        baseDimension: created.baseDimension,
        department: created.department,
        status: "pending" as const,
        createdAt: created.createdAt.toISOString(),
      },
      201,
    );
  });
