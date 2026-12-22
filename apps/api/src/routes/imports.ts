import { createHash } from "node:crypto";
import {
  BatchDraftsRequest,
  CommitDraftRequest,
  type CommitDraftResponse,
  type DuplicateRecipeDetails,
  CreateImportRequest,
  DiscardDraftRequest,
  type ErrorCode,
  type FieldResolution,
  type ImportBatch,
  type ImportBatchList,
  type ImportBatchSummary,
  type ImportCounts,
  type ImportedRecipeList,
  ImportedRecipesQuery,
  type ImportItem,
  ImportLimits,
  type ImportSelectionKey,
  type ImportSelectionList,
  ImportsToCheckQuery,
  type ImportToCheckList,
  PatchDraftRequest,
  RecipeInput,
  RecipeLimits,
  type RecipeDraft,
  RestoreDraftRequest,
  RetryImportRequest,
  type ReviewNote,
  type SourceLimits,
} from "@boh/contracts";
import { getImportSelection, IMPORT_SELECTIONS, recipeContentHash, recipeVisibleTo, resolveIngredientNames, saveRecipeVersion, schema as s, slugify, type Database, type Tx } from "@boh/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, not, type SQL, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { assertSameDiscard, closedDraft, committedAlready, discardDraft, lockRecipesOf, restorableUntil, restoreDraft } from "../import/discard.ts";
import { IMPORT_JOB_TYPE, sourceAllowsImport, sourceForHost } from "../import/pipeline.ts";
import { JSONLD_ADAPTER_VERSION, normalizePageUrl } from "../import/jsonld.ts";
import { IMPORT_MESSAGES } from "../import/messages.ts";
import { parseTargetUrl, SafeFetchError, validateTarget } from "../import/safe-fetch.ts";
import { normalizeTikTokInput, TIKTOK_SOURCE_KEY } from "../import/tiktok.ts";
import { keyError, keyFailure, lookupKey } from "../ai/keys.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv, Deps } from "../http/env.ts";
import { type DraftRow, readTranscription, requireDraft, transcriberFor, TRANSCRIPT_MESSAGES, videoState } from "../import/transcript.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount } from "../security/session.ts";
import { baseColumns, type BaseRow, duplicateRecipe, loadExtras, toSummary } from "./recipes.ts";

/**
 * URL import (spec §8, §20.3). Only the qualified importer fetches, and only in
 * the worker: these routes validate, queue and report. Everything is private to
 * the session principal; foreign or malformed ids answer 404.
 */

type ItemInsert = typeof s.importItems.$inferInsert;
type SourceRow = typeof s.recipeSources.$inferSelect;

/** Static checks done at request time, so unsupported or unsafe links never reach the worker (AC-10, AC-48). */
function classifyInput(raw: string, sources: SourceRow[]): { url: string; sourceId: string | null; failure: { code: ErrorCode; message: string } | null } {
  let url: URL;
  try {
    url = parseTargetUrl(raw);
  } catch {
    return { url: raw, sourceId: null, failure: { code: "VALIDATION_FAILED", message: IMPORT_MESSAGES.invalidUrl } };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return { url: raw, sourceId: null, failure: { code: "VALIDATION_FAILED", message: IMPORT_MESSAGES.invalidUrl } };
  const source = sourceForHost(sources, url.hostname);
  let normalized = normalizePageUrl(url);
  if (source?.key === TIKTOK_SOURCE_KEY && url.protocol === "https:") {
    // Only video links (or share short links): every query parameter on TikTok is tracking.
    const tiktok = normalizeTikTokInput(url);
    if (!tiktok) return { url: normalized, sourceId: source.id, failure: { code: "UNSUPPORTED_SOURCE", message: IMPORT_MESSAGES.tiktokNotVideo } };
    normalized = tiktok;
  }
  try {
    validateTarget(url, source?.allowedHosts ?? [url.hostname.toLowerCase()]);
  } catch (err) {
    if (err instanceof SafeFetchError) return { url: normalized, sourceId: source?.id ?? null, failure: { code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.unsafeUrl } };
    throw err;
  }
  if (!source) return { url: normalized, sourceId: null, failure: { code: "UNSUPPORTED_SOURCE", message: IMPORT_MESSAGES.unsupported } };
  if (!sourceAllowsImport(source)) return { url: normalized, sourceId: source.id, failure: { code: "SOURCE_DISABLED", message: IMPORT_MESSAGES.disabled(source.name) } };
  return { url: normalized, sourceId: source.id, failure: null };
}

function batchStatus(counts: ImportCounts, cancelledAt: Date | null): ImportBatchSummary["status"] {
  if (counts.pending > 0) return "running";
  return cancelledAt ? "cancelled" : "done";
}

function countItems(statuses: string[]): ImportCounts {
  const c: ImportCounts = { total: statuses.length, pending: 0, ready: 0, imported: 0, duplicate: 0, failed: 0, cancelled: 0 };
  for (const st of statuses) {
    if (st === "queued" || st === "running") c.pending++;
    else if (st === "ready") c.ready++;
    else if (st === "imported") c.imported++;
    else if (st === "duplicate") c.duplicate++;
    else if (st === "failed") c.failed++;
    else if (st === "cancelled") c.cancelled++;
  }
  return c;
}

/** What every view of an import row reads, with the caller's own bookmark and only recipes the caller can open. */
const itemColumns = (principalId: string) => ({
  item: s.importItems,
  sourceName: s.recipeSources.name,
  sourceLimits: s.recipeSources.limits,
  draftTitle: sql<string | null>`${s.recipeDrafts.recipe}->>'title'`,
  draftVersion: s.recipeDrafts.version,
  draftStatus: s.recipeDrafts.status,
  draftUpdatedAt: s.recipeDrafts.updatedAt,
  updatesExisting: sql<boolean>`${s.recipeDrafts.existingRecipeId} is not null`,
  recipeTitle: s.recipeVersions.title,
  // Saved from this row, or the same link saved before (docs/algoritmi/import.md §3.3).
  bookmarkId: sql<string | null>`(select b.id ${bookmarkOf(principalId)} order by b.created_at limit 1)`,
  bookmarkTitle: sql<string | null>`(select b.title ${bookmarkOf(principalId)} order by b.created_at limit 1)`,
});

const bookmarkOf = (principalId: string) => sql`from ${s.recipeBookmarks} b where b.owner_principal_id = ${principalId}
  and (b.import_item_id = ${s.importItems.id} or b.url = ${s.importItems.inputUrl})`;

interface ItemRow {
  item: typeof s.importItems.$inferSelect;
  sourceName: string | null;
  sourceLimits: unknown;
  draftTitle: string | null;
  draftVersion: number | null;
  draftStatus: RecipeDraft["status"] | null;
  draftUpdatedAt: Date | null;
  updatesExisting: boolean;
  recipeTitle: string | null;
  bookmarkId: string | null;
  bookmarkTitle: string | null;
}

function toItem({ item, ...r }: ItemRow, batchCreatedAt: Date): ImportItem {
  return {
    id: item.id,
    position: item.position,
    url: item.inputUrl,
    status: item.status,
    errorCode: (item.errorCode as ErrorCode | null) ?? null,
    message: item.errorMessage,
    retryable: item.status === "failed" && item.retryable,
    sourceName: r.sourceName ?? null,
    sourceRatePerMinute: (r.sourceLimits as SourceLimits | null)?.rateLimitPerMinute ?? null,
    title: r.recipeTitle ?? r.draftTitle ?? null,
    draftId: item.draftId,
    draftVersion: r.draftVersion ?? null,
    restorableUntil: r.draftStatus && r.draftUpdatedAt ? restorableUntil({ status: r.draftStatus, updatedAt: r.draftUpdatedAt }, batchCreatedAt) : null,
    // Only a recipe the caller can open: a link to one gone private or deleted would 404.
    recipeId: r.recipeTitle !== null ? item.recipeId : null,
    updatesExisting: item.status === "ready" && !!r.updatesExisting,
    bookmarkId: r.bookmarkId ?? null,
    bookmarkTitle: r.bookmarkId ? (r.bookmarkTitle ?? null) : null,
    updatedAt: item.updatedAt.toISOString(),
  };
}

export async function loadBatch(db: Database, batchId: string, principalId: string): Promise<ImportBatch | null> {
  const [batch] = await db
    .select()
    .from(s.importBatches)
    .where(and(eq(s.importBatches.id, batchId), eq(s.importBatches.ownerPrincipalId, principalId)));
  if (!batch) return null;
  const rows = await db
    .select(itemColumns(principalId))
    .from(s.importItems)
    .leftJoin(s.recipeSources, eq(s.recipeSources.id, s.importItems.sourceId))
    .leftJoin(s.recipeDrafts, eq(s.recipeDrafts.id, s.importItems.draftId))
    // Yours, or the public one an item links to ("già nel catalogo").
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.importItems.recipeId), recipeVisibleTo(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.importItems.batchId, batchId), not(superseded(principalId))))
    .orderBy(s.importItems.position);
  const items = rows.map((r) => toItem(r, batch.createdAt));
  const counts = countItems(items.map((i) => i.status));
  return {
    id: batch.id,
    status: batchStatus(counts, batch.cancelledAt),
    selection: (batch.selection as ImportSelectionKey | null) ?? null,
    counts,
    createdAt: batch.createdAt.toISOString(),
    items,
  };
}

/**
 * A failure answered by a later import of the same page, which says how it is going: it leaves the
 * lists, the report and its counts, and is not tried again. Same page: the same link, or the address
 * the page gave for itself. The lines that repeated the failed one in its paste leave with it.
 */
const superseded = (principalId: string): SQL =>
  sql`((${s.importItems.status} = 'failed' or (${s.importItems.errorCode} is not distinct from 'DUPLICATE_IN_BATCH' and exists (
      select 1 from ${s.importItems} first where first.batch_id = ${s.importItems.batchId} and first.input_url = ${s.importItems.inputUrl} and first.status = 'failed')))
    and exists (select 1 from ${s.importItems} later
      left join ${s.recipeDrafts} read on read.id = later.draft_id
      left join ${s.recipes} saved on saved.id = later.recipe_id
      where later.owner_principal_id = ${principalId} and later.created_at > ${s.importItems.createdAt}
        and (${s.importItems.inputUrl} in (later.input_url, read.canonical_url, saved.canonical_url)
          or (select own.canonical_url from ${s.recipeDrafts} own where own.id = ${s.importItems.draftId}) in (later.input_url, read.canonical_url, saved.canonical_url))))`;

/**
 * What still waits for the person, from every import: drafts ready, pages queued or being read, and
 * failures. A failure leaves when it is answered: put away, kept as a bookmark, or imported again.
 */
const stillToCheck = (principalId: string): SQL =>
  and(
    eq(s.importItems.ownerPrincipalId, principalId),
    sql`(${s.importItems.status} in ('queued', 'running')
      or (${s.importItems.status} = 'ready' and ${s.recipeDrafts.status} = 'ready')
      or (${s.importItems.status} = 'failed' and not exists (select 1 ${bookmarkOf(principalId)}) and not ${superseded(principalId)}))`,
  )!;

/**
 * The place of each of those rows: by what the person can do (drafts, then the queue, then failures),
 * and inside each group the order the page shows. The page sorts the same way (web, ToCheck.tsx).
 */
const placesToCheck = (db: Database, principalId: string) => {
  const group = sql`case ${s.importItems.status} when 'ready' then 1 when 'failed' then 3 else 2 end`;
  const time = sql`extract(epoch from ${s.importBatches.createdAt})`;
  const inGroup = (status: string) => sql<number>`(count(*) filter (where ${group} = ${sql.raw(status)}) over ())::int`;
  return db
    .select({
      id: s.importItems.id,
      group: sql<number>`${group}`.as("grp"),
      place: sql<number>`row_number() over (partition by ${group} order by (${s.importItems.status} = 'running') desc,
        case when ${group} = 2 then ${time} else -${time} end, ${s.importBatches.id}, ${s.importItems.position})`.as("place"),
      ready: inGroup("1").as("ready"),
      pending: inGroup("2").as("pending"),
      failed: inGroup("3").as("failed"),
    })
    .from(s.importItems)
    .innerJoin(s.importBatches, eq(s.importBatches.id, s.importItems.batchId))
    .leftJoin(s.recipeDrafts, eq(s.recipeDrafts.id, s.importItems.draftId))
    .where(stillToCheck(principalId))
    .as("waiting");
};

type DraftLine = { name?: string | null; rawText?: string | null; ingredientId?: string | null };

/** «Da controllare» in one query for the rows and one reading of the catalogue for all their ingredients. */
async function loadToCheck(db: Database, principalId: string, limit: number): Promise<ImportToCheckList> {
  const waiting = placesToCheck(db, principalId);
  const rows = await db
    .select({
      ...itemColumns(principalId),
      batchCreatedAt: s.importBatches.createdAt,
      author: s.recipeDrafts.author,
      imageUrl: sql<string | null>`coalesce(${s.recipeDrafts.imageUrl}, ${s.recipeDrafts.extracted}->'video'->>'thumbnailUrl')`,
      lines: sql<DraftLine[] | null>`${s.recipeDrafts.recipe}->'ingredients'`,
      ready: waiting.ready,
      pending: waiting.pending,
      failed: waiting.failed,
    })
    .from(waiting)
    .innerJoin(s.importItems, eq(s.importItems.id, waiting.id))
    .innerJoin(s.importBatches, eq(s.importBatches.id, s.importItems.batchId))
    .leftJoin(s.recipeSources, eq(s.recipeSources.id, s.importItems.sourceId))
    .leftJoin(s.recipeDrafts, and(eq(s.recipeDrafts.id, s.importItems.draftId), eq(s.recipeDrafts.ownerPrincipalId, principalId)))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.importItems.recipeId), recipeVisibleTo(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    // Each group has the limit to itself: a queue of 40 never leaves a draft out.
    .where(lte(waiting.place, limit))
    .orderBy(asc(waiting.group), asc(waiting.place));
  // The same question the review page asks (IngredientRows): a line is open when nobody picked its
  // ingredient and the catalogue finds none, or more than one.
  const nameOf = (l: DraftLine) => l.name ?? l.rawText ?? "";
  const names = [...new Set(rows.flatMap((r) => (r.lines ?? []).filter((l) => !l.ingredientId).map(nameOf)))];
  const open = new Set((names.length ? await resolveIngredientNames(db, names, principalId) : []).filter((r) => !r.ingredient || r.candidates.length > 1).map((r) => r.name));
  return {
    items: rows.map((r) => ({
      ...toItem(r, r.batchCreatedAt),
      batchId: r.item.batchId,
      batchCreatedAt: r.batchCreatedAt.toISOString(),
      imageUrl: r.imageUrl,
      author: r.author,
      ingredientLines: r.lines ? r.lines.length : null,
      ingredientsToConfirm: r.lines ? r.lines.filter((l) => !l.ingredientId && open.has(nameOf(l))).length : null,
    })),
    ready: rows[0]?.ready ?? 0,
    pending: rows[0]?.pending ?? 0,
    failed: rows[0]?.failed ?? 0,
  };
}

/** One row's own answer, «Ferma» or «Toglila»: the caller's import as it is afterwards. A repeated request changes nothing. */
async function decideItem(c: Context<AppEnv>, action: "stop" | "dismiss") {
  const session = requireAccount(c);
  const id = uuidParam(c, "itemId");
  const { db } = c.get("deps");
  const mine = and(eq(s.importItems.id, id), eq(s.importItems.ownerPrincipalId, session.principalId));
  const [item] = await db.select({ batchId: s.importItems.batchId }).from(s.importItems).where(mine);
  if (!item) throw notFound();
  await db.transaction(async (tx) => {
    if (action === "dismiss") {
      // A page with only its title has a draft: «Non la voglio» puts that one away, and can undo it.
      await tx
        .update(s.importItems)
        .set({ status: "cancelled", errorCode: "DISMISSED", errorMessage: null, retryable: false, updatedAt: sql`now()` })
        .where(and(mine, eq(s.importItems.status, "failed"), isNull(s.importItems.draftId)));
      return;
    }
    // Being read already: the worker finds the row closed and drops what it read.
    const [stopped] = await tx
      .update(s.importItems)
      .set({ status: "cancelled", errorCode: null, errorMessage: null, updatedAt: sql`now()` })
      .where(and(mine, inArray(s.importItems.status, ["queued", "running"])))
      .returning({ jobId: s.importItems.jobId });
    if (stopped?.jobId) {
      await tx
        .update(s.jobs)
        .set({ status: "cancelled", updatedAt: sql`now()` })
        .where(and(eq(s.jobs.id, stopped.jobId), eq(s.jobs.status, "queued")));
    }
  });
  return c.json((await loadBatch(db, item.batchId, session.principalId))!);
}

/** Polling-friendly (spec §20.1): unchanged state answers 304. */
function polled(c: Context<AppEnv>, body: ImportBatch | ImportToCheckList) {
  const etag = etagOf(body);
  c.header("Cache-Control", "private, no-cache");
  c.header("ETag", etag);
  if (c.req.header("if-none-match") === etag) return c.body(null, 304);
  return c.json(body);
}

async function enqueueItems(tx: Parameters<Parameters<Database["transaction"]>[0]>[0], itemIds: string[]) {
  for (const [i, itemId] of itemIds.entries()) {
    const [job] = await tx
      .insert(s.jobs)
      // Staggered by a millisecond so items run in the order they were pasted.
      .values({ type: IMPORT_JOB_TYPE, payload: { itemId }, dedupeKey: `import-item:${itemId}`, maxAttempts: 3, runAt: sql`now() + ${i} * interval '1 millisecond'` })
      .onConflictDoNothing()
      .returning({ id: s.jobs.id });
    if (job) await tx.update(s.importItems).set({ jobId: job.id }).where(eq(s.importItems.id, itemId));
  }
}

function etagOf(body: unknown): string {
  return `"${createHash("sha256").update(JSON.stringify(body)).digest("base64url").slice(0, 27)}"`;
}

/** The review page's view of a draft; video upload and transcript only when the feature is on. */
export async function draftView(deps: Deps, row: DraftRow, principalId: string): Promise<RecipeDraft> {
  const d = row.draft;
  const video = await videoState(deps.db, deps.config, row, principalId, deps.now?.() ?? new Date());
  return {
    id: d.id,
    version: d.version,
    status: d.status,
    sourceKey: row.source.key,
    sourceName: row.source.name,
    canonicalUrl: d.canonicalUrl,
    author: d.author,
    imageUrl: d.imageUrl,
    recipe: d.recipe,
    resolutions: d.resolutions as Record<string, FieldResolution>,
    notes: d.notes as ReviewNote[],
    existingRecipeId: d.existingRecipeId,
    committedRecipeId: d.committedRecipeId,
    importedAt: d.createdAt.toISOString(),
    batchId: row.batchId ?? null,
    restorableUntil: restorableUntil(d, row.batchCreatedAt),
    video: (d.extracted as { video?: RecipeDraft["video"] }).video ?? null,
    ...video,
  };
}

/** The public recipe for a source page, if someone already saved it (recipes_public_url_uq). */
export async function publicRecipeForUrl(db: Database | Tx, canonicalUrl: string): Promise<DuplicateRecipeDetails | null> {
  const [row] = await db
    .select({ recipeId: s.recipes.id, title: s.recipeVersions.title })
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.recipes.canonicalUrl, canonicalUrl), eq(s.recipes.visibility, "public")));
  return row ?? null;
}

export const inCatalog = (d: DuplicateRecipeDetails) => duplicateRecipe(d, `C'è già: «${d.title}» è nel catalogo, importata da qualcun altro.`);

/** A concurrent import of the same page won the unique index: same answer as finding it first. */
function isPublicUrlConflict(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint_name?: string };
    if (pg.code === "23505" && pg.constraint_name === "recipes_public_url_uq") return true;
  }
  return false;
}

export async function ownsRecipe(db: Database, recipeId: string, principalId: string): Promise<boolean> {
  const [row] = await db.select({ id: s.recipes.id }).from(s.recipes).where(and(eq(s.recipes.id, recipeId), eq(s.recipes.ownerPrincipalId, principalId)));
  return !!row;
}

function markInCatalog(db: Database | Tx, itemId: string, recipeId: string) {
  return db
    .update(s.importItems)
    .set({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", errorMessage: IMPORT_MESSAGES.inCatalog, retryable: false, recipeId, updatedAt: sql`now()` })
    .where(eq(s.importItems.id, itemId));
}

/** The transcriber's audio of drafts just discarded: asked to go at once, not after its 2 hours. */
async function forgetAudio(deps: Deps, audioIds: (string | null)[]) {
  const client = transcriberFor(deps);
  if (client) await Promise.all(audioIds.filter((id): id is string => !!id).map((id) => client.remove(id)));
}

/** The caller's draft, locked: «Salva» and «Non la voglio» in two tabs come one after the other. */
async function lockDraft(tx: Tx, id: string, principalId: string) {
  const [draft] = await tx
    .select()
    .from(s.recipeDrafts)
    .where(and(eq(s.recipeDrafts.id, id), eq(s.recipeDrafts.ownerPrincipalId, principalId)))
    .for("update");
  if (!draft) throw notFound();
  return draft;
}

/**
 * «Scarta quelle da controllare» and its «Annulla» (docs/algoritmi/import.md §4.3): only the drafts
 * the page showed, at the version it showed. The rest of them, one deleted included, is left alone,
 * never an error: what happened is in the batch that comes back. 404 only when none is left.
 */
async function decideBatchDrafts(c: Context<AppEnv>, action: "discard" | "restore") {
  const session = requireAccount(c);
  const batchId = uuidParam(c, "batchId");
  const deps = c.get("deps");
  const { db } = deps;
  if (!(await loadBatch(db, batchId, session.principalId))) throw notFound();
  const body = await jsonBody(c, BatchDraftsRequest);
  const seen = new Map(body.drafts.map((d) => [d.id, d.expectedVersion]));
  const audio = await db.transaction(async (tx) => {
    if (action === "restore") await lockRecipesOf(tx, session.principalId);
    const rows = await tx
      .select({ draft: s.recipeDrafts })
      .from(s.recipeDrafts)
      .innerJoin(s.importItems, eq(s.importItems.id, s.recipeDrafts.importItemId))
      .where(and(eq(s.importItems.batchId, batchId), eq(s.recipeDrafts.ownerPrincipalId, session.principalId), inArray(s.recipeDrafts.id, [...seen.keys()])))
      // Always in the same order: two tabs at once wait, they do not block each other.
      .orderBy(s.recipeDrafts.id)
      .for("update", { of: s.recipeDrafts });
    if (!rows.length) throw notFound();
    const forget: (string | null)[] = [];
    for (const { draft } of rows) {
      if (draft.status !== (action === "discard" ? "ready" : "discarded") || draft.version !== seen.get(draft.id)) continue;
      if (action === "discard") forget.push(await discardDraft(tx, draft));
      else await restoreDraft(tx, draft);
    }
    return forget;
  });
  await forgetAudio(deps, audio);
  return c.json((await loadBatch(db, batchId, session.principalId))!);
}

export const importRoutes = new Hono<AppEnv>()
  .get("/recipe-imports/selections", async (c) => {
    const { db } = c.get("deps");
    const sources = await db.select().from(s.recipeSources);
    const body: ImportSelectionList = {
      items: IMPORT_SELECTIONS.map((sel) => {
        const src = sources.find((x) => x.key === sel.sourceKey);
        return {
          key: sel.key,
          title: sel.title,
          description: sel.description,
          sourceName: src?.name ?? sel.sourceKey,
          available: !!src && sourceAllowsImport(src),
          recipes: sel.recipes.map((r) => ({ title: r.title, url: r.url })),
        };
      }),
    };
    c.header("Cache-Control", "private, max-age=60");
    return c.json(body);
  })
  .get("/recipe-imports", async (c) => {
    const session = requireAccount(c);
    c.header("Cache-Control", "private, no-store");
    const { db } = c.get("deps");
    const batches = await db
      .select()
      .from(s.importBatches)
      .where(eq(s.importBatches.ownerPrincipalId, session.principalId))
      .orderBy(desc(s.importBatches.createdAt))
      .limit(10);
    const ids = batches.map((b) => b.id);
    const statuses = ids.length
      ? await db.select({ batchId: s.importItems.batchId, status: s.importItems.status }).from(s.importItems).where(and(inArray(s.importItems.batchId, ids), not(superseded(session.principalId))))
      : [];
    const body: ImportBatchList = {
      items: batches.map((b) => {
        const counts = countItems(statuses.filter((x) => x.batchId === b.id).map((x) => x.status));
        return {
          id: b.id,
          status: batchStatus(counts, b.cancelledAt),
          selection: (b.selection as ImportSelectionKey | null) ?? null,
          counts,
          createdAt: b.createdAt.toISOString(),
        };
      }),
    };
    return c.json(body);
  })
  // The account's own imported recipes, newest first («Le ultime che hai importato»). Before
  // /recipe-imports/:batchId, which would read "recipes" as a malformed batch id.
  .get("/recipe-imports/recipes", async (c) => {
    const session = requireAccount(c);
    const parsed = ImportedRecipesQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { db } = c.get("deps");
    const where = and(
      eq(s.recipes.ownerPrincipalId, session.principalId),
      // Saved from a source page: hand-written recipes have no canonical URL.
      isNotNull(s.recipes.canonicalUrl),
    );
    const [rows, [{ total } = { total: 0 }]] = await Promise.all([
      db
        .select(baseColumns)
        .from(s.recipes)
        .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
        .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
        .where(where)
        .orderBy(desc(s.recipes.createdAt), desc(s.recipes.id))
        .limit(parsed.data.limit) as Promise<BaseRow[]>,
      db
        .select({ total: sql<number>`count(*)::int` })
        .from(s.recipes)
        .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
        .where(where),
    ]);
    const extras = await loadExtras(db, rows, session.principalId);
    const body: ImportedRecipeList = { items: rows.map((r) => toSummary(r, extras, session.principalId)), total };
    c.header("Cache-Control", "private, no-store");
    return c.json(body);
  })
  // «Da controllare», from every import. Before /recipe-imports/:batchId, like the one above.
  .get("/recipe-imports/to-check", async (c) => {
    const session = requireAccount(c);
    const parsed = ImportsToCheckQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    return polled(c, await loadToCheck(c.get("deps").db, session.principalId, parsed.data.limit));
  })
  .post("/recipe-imports/items/:itemId/stop", (c) => decideItem(c, "stop"))
  .post("/recipe-imports/items/:itemId/dismiss", (c) => decideItem(c, "dismiss"))
  .post("/recipe-imports", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, CreateImportRequest);
    const { db, config } = c.get("deps");
    const selection = "selection" in body ? getImportSelection(body.selection) : undefined;
    if ("selection" in body && !selection) throw notFound();
    const rawUrls = selection ? selection.recipes.map((r) => r.url) : "urls" in body ? body.urls : [];
    const maxUrls = Math.min(config.IMPORT_MAX_URLS, ImportLimits.urlsPerBatch);
    if (rawUrls.length > (selection ? ImportLimits.curatedPerBatch : maxUrls)) {
      throw new AppError(422, "VALIDATION_FAILED", `Al massimo ${maxUrls} link per volta.`, { fieldErrors: { urls: [`Al massimo ${maxUrls} link per volta.`] } });
    }

    // A single link to a page someone else already made public answers right away, without
    // fetching it (docs/decisions.md, 18/12/2026): the page shows «C'è già: apri la ricetta».
    if (!selection && rawUrls.length === 1) {
      const only = classifyInput(rawUrls[0]!, await db.select().from(s.recipeSources));
      const published = only.failure ? null : await publicRecipeForUrl(db, only.url);
      if (published && !(await ownsRecipe(db, published.recipeId, session.principalId))) throw inCatalog(published);
    }

    const result = await withIdempotency(c, session.principalId, "recipe-imports.create", body, async () => {
      const sources = await db.select().from(s.recipeSources);
      // One result per pasted line, in order (docs/algoritmi/import.md §4.1): a link already
      // earlier in the paste is kept as a «ripetuta» item, read once. Lines that are not links
      // stay «non è un link», even when repeated.
      const seen = new Set<string>();
      const inputs = rawUrls.map((u) => {
        const x = classifyInput(u, sources);
        if (x.failure?.code === "VALIDATION_FAILED") return { ...x, repeated: false };
        const repeated = seen.has(x.url);
        seen.add(x.url);
        return { ...x, repeated };
      });
      const firsts = inputs.filter((x) => !x.repeated);
      // Pages someone else already made public are not fetched again: «già nel catalogo».
      // (A link that is not the canonical address is caught by the worker after the fetch.)
      const linkable = firsts.filter((x) => !x.failure).map((x) => x.url);
      const published = new Map<string, string>();
      if (linkable.length) {
        const rows = await db
          .select({ url: s.recipes.canonicalUrl, id: s.recipes.id, owner: s.recipes.ownerPrincipalId })
          .from(s.recipes)
          .where(and(inArray(s.recipes.canonicalUrl, linkable), eq(s.recipes.visibility, "public")));
        for (const r of rows) if (r.url && r.owner !== session.principalId) published.set(r.url, r.id);
      }
      // TikTok needs the person's own AI key (docs/algoritmi/chiavi-ai.md §4): without it nothing is
      // opened. A link alone refuses the request; among others only its own row says why.
      const tiktokId = sources.find((x) => x.key === TIKTOK_SOURCE_KEY)?.id;
      const readsTikTok = (x: (typeof inputs)[number]) => !!tiktokId && x.sourceId === tiktokId && !x.failure && !x.repeated && !published.has(x.url);
      const aiKey = inputs.some(readsTikTok) ? await lookupKey(db, config.AI_KEYS_SECRET, session.principalId) : null;
      const keyProblem = aiKey && aiKey.state !== "ok" ? aiKey.state : null;
      if (keyProblem && inputs.length === 1) throw keyError(keyProblem);

      // Each link counts once against the hourly budget (spec §23.6); a replayed request does not.
      // Only pages that will be read count: not repeats, lines refused here, or pages already public.
      enforceLimit(c, LIMITS.importUrls, Math.max(linkable.filter((u) => !published.has(u)).length, 1));

      const batchId = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`imports:${session.principalId}`}))`);
        const [{ active } = { active: 0 }] = await tx
          .select({ active: sql<number>`count(distinct ${s.importItems.batchId})::int` })
          .from(s.importItems)
          .where(and(eq(s.importItems.ownerPrincipalId, session.principalId), inArray(s.importItems.status, ["queued", "running"])));
        if (active >= ImportLimits.activeBatchesPerPrincipal) {
          throw new AppError(429, "RATE_LIMITED", "Hai già alcune importazioni in corso: aspetta che finiscano, poi riprova.", { retryable: true });
        }
        const [batch] = await tx
          .insert(s.importBatches)
          .values({ ownerPrincipalId: session.principalId, selection: selection?.key ?? null, requestedCount: rawUrls.length })
          .returning({ id: s.importBatches.id });
        const values: ItemInsert[] = inputs.map((x, position) => {
          if (x.repeated)
            return {
              batchId: batch!.id,
              ownerPrincipalId: session.principalId,
              position,
              inputUrl: x.url.slice(0, 2048),
              sourceId: x.sourceId,
              status: "duplicate",
              errorCode: "DUPLICATE_IN_BATCH",
              errorMessage: IMPORT_MESSAGES.repeated,
              retryable: false,
            };
          const inCatalogId = x.failure ? undefined : published.get(x.url);
          const failure = x.failure ?? (keyProblem && readsTikTok(x) ? keyFailure(keyProblem) : null);
          return {
            batchId: batch!.id,
            ownerPrincipalId: session.principalId,
            position,
            inputUrl: x.url.slice(0, 2048),
            sourceId: x.sourceId,
            status: failure ? "failed" : inCatalogId ? "duplicate" : "queued",
            errorCode: failure?.code ?? (inCatalogId ? "DUPLICATE_RECIPE" : null),
            errorMessage: failure?.message ?? (inCatalogId ? IMPORT_MESSAGES.inCatalog : null),
            recipeId: inCatalogId ?? null,
            // Only a missing key can be put right with «Riprova»; the other refusals are about the link.
            retryable: failure !== null && failure !== x.failure,
          };
        });
        const items = await tx.insert(s.importItems).values(values).returning({ id: s.importItems.id, status: s.importItems.status });
        await enqueueItems(
          tx,
          items.filter((i) => i.status === "queued").map((i) => i.id),
        );
        return batch!.id;
      });
      return { status: 202 as const, body: (await loadBatch(db, batchId, session.principalId))! };
    });
    return c.json(result.body, result.status);
  })
  .get("/recipe-imports/:batchId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "batchId");
    const batch = await loadBatch(c.get("deps").db, id, session.principalId);
    if (!batch) throw notFound();
    return polled(c, batch);
  })
  .post("/recipe-imports/:batchId/cancel", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "batchId");
    const { db } = c.get("deps");
    if (!(await loadBatch(db, id, session.principalId))) throw notFound();
    // Stops what is still waiting; finished and in-flight items keep their result (spec §8.6).
    await db.transaction(async (tx) => {
      const cancelled = await tx
        .update(s.importItems)
        .set({ status: "cancelled", errorCode: null, errorMessage: null, updatedAt: sql`now()` })
        .where(and(eq(s.importItems.batchId, id), eq(s.importItems.status, "queued")))
        .returning({ jobId: s.importItems.jobId });
      const jobIds = cancelled.map((r) => r.jobId).filter((j): j is string => !!j);
      if (jobIds.length) {
        await tx
          .update(s.jobs)
          .set({ status: "cancelled", updatedAt: sql`now()` })
          .where(and(inArray(s.jobs.id, jobIds), eq(s.jobs.status, "queued")));
      }
      await tx.update(s.importBatches).set({ cancelledAt: sql`now()`, updatedAt: sql`now()` }).where(eq(s.importBatches.id, id));
    });
    return c.json((await loadBatch(db, id, session.principalId))!);
  })
  .post("/recipe-imports/:batchId/retry", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "batchId");
    const body = await jsonBody(c, RetryImportRequest);
    const { db } = c.get("deps");
    if (!(await loadBatch(db, id, session.principalId))) throw notFound();
    // Selective retry (AC-07): only failed items whose failure a retry can fix; successes are untouched.
    await db.transaction(async (tx) => {
      const where = [eq(s.importItems.batchId, id), eq(s.importItems.status, "failed"), eq(s.importItems.retryable, true), not(superseded(session.principalId))];
      if (body.itemIds?.length) where.push(inArray(s.importItems.id, body.itemIds));
      const reset = await tx
        .update(s.importItems)
        .set({ status: "queued", errorCode: null, errorMessage: null, retryable: false, updatedAt: sql`now()` })
        .where(and(...where))
        .returning({ id: s.importItems.id });
      await enqueueItems(
        tx,
        reset.map((r) => r.id),
      );
    });
    return c.json((await loadBatch(db, id, session.principalId))!);
  })
  .post("/recipe-imports/:batchId/discard", (c) => decideBatchDrafts(c, "discard"))
  .post("/recipe-imports/:batchId/restore", (c) => decideBatchDrafts(c, "restore"))
  .get("/recipe-drafts/:id", async (c) => {
    const session = requireAccount(c);
    const row = await requireDraft(c.get("deps").db, uuidParam(c, "id"), session.principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json(await draftView(c.get("deps"), row, session.principalId));
  })
  .patch("/recipe-drafts/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, PatchDraftRequest);
    const { db } = c.get("deps");
    const row = await requireDraft(db, id, session.principalId);
    if (row.draft.status !== "ready") throw closedDraft(row.draft.status);
    const [updated] = await db
      .update(s.recipeDrafts)
      .set({ recipe: body.recipe, version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(s.recipeDrafts.id, id), eq(s.recipeDrafts.version, body.expectedVersion), eq(s.recipeDrafts.status, "ready")))
      .returning({ id: s.recipeDrafts.id });
    if (!updated) {
      // Changed, saved or discarded in another tab: say which, as it is now.
      const { draft } = await requireDraft(db, id, session.principalId);
      throw draft.status === "ready" ? versionConflict(draft.version) : closedDraft(draft.status);
    }
    return c.json(await draftView(c.get("deps"), await requireDraft(db, id, session.principalId), session.principalId));
  })
  // «Non la voglio» (docs/algoritmi/import.md §4.3). A repeated request answers the same; a draft
  // that updated a recipe leaves that recipe as it is.
  .post("/recipe-drafts/:id/discard", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    await requireDraft(deps.db, id, session.principalId);
    const body = await jsonBody(c, DiscardDraftRequest);
    const audioId = await deps.db.transaction(async (tx) => {
      const draft = await lockDraft(tx, id, session.principalId);
      if (draft.status === "committed") throw committedAlready();
      if (draft.status === "discarded") assertSameDiscard(draft, body.expectedVersion, body.recipe);
      else if (draft.version !== body.expectedVersion) throw versionConflict(draft.version);
      return discardDraft(tx, draft, body.recipe);
    });
    await forgetAudio(deps, [audioId]);
    return c.json(await draftView(deps, await requireDraft(deps.db, id, session.principalId), session.principalId));
  })
  // «Annulla» and «Rimettila»: back among the ones to check, as it was.
  .post("/recipe-drafts/:id/restore", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const deps = c.get("deps");
    await requireDraft(deps.db, id, session.principalId);
    const body = await jsonBody(c, RestoreDraftRequest);
    await deps.db.transaction(async (tx) => {
      await lockRecipesOf(tx, session.principalId);
      const draft = await lockDraft(tx, id, session.principalId);
      if (draft.status === "committed") throw committedAlready();
      if (draft.status === "ready") return;
      if (draft.version !== body.expectedVersion) throw versionConflict(draft.version);
      await restoreDraft(tx, draft);
    });
    return c.json(await draftView(deps, await requireDraft(deps.db, id, session.principalId), session.principalId));
  })
  .post("/recipe-drafts/:id/commit", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    // A foreign or unknown draft answers 404 before its body is judged (AGENTS.md).
    const pre = await requireDraft(db, id, session.principalId);
    // Only title and image (docs/algoritmi/import.md §3.3): a bookmark, or a recipe you write,
    // never an import with someone else's title and nothing of theirs to credit.
    if ((pre.draft.extracted as { titleOnly?: boolean }).titleOnly) throw new AppError(422, "VALIDATION_FAILED", IMPORT_MESSAGES.titleOnlyCommit);
    const body = await jsonBody(c, CommitDraftRequest);
    const source = pre.source;
    if (!(source.permissions as { storePrivateAllowed: boolean }).storePrivateAllowed) {
      throw new AppError(403, "SOURCE_DISABLED", IMPORT_MESSAGES.disabled(source.name));
    }

    let response: CommitDraftResponse | { duplicateOf: DuplicateRecipeDetails };
    try {
      response = await db.transaction(async (tx): Promise<CommitDraftResponse | { duplicateOf: DuplicateRecipeDetails }> => {
        // Same lock as manual creation: the private-recipe limit and URL dedupe hold under concurrency.
        await lockRecipesOf(tx, session.principalId);
        const draft = await lockDraft(tx, id, session.principalId);
        if (draft.status === "committed" && draft.committedRecipeId) {
          // A repeated commit (double click, retry after a lost answer) returns the same recipe.
          const [r] = await tx.select({ slug: s.recipes.slug }).from(s.recipes).where(eq(s.recipes.id, draft.committedRecipeId));
          if (r) return { recipeId: draft.committedRecipeId, slug: r.slug, outcome: "unchanged" };
        }
        if (draft.status !== "ready") throw closedDraft(draft.status);
        if (draft.version !== body.expectedVersion) throw versionConflict(draft.version);
        // A number heard in the video is never confirmed by itself (decision 11): the owner ticks «Ho controllato».
        const heard = readTranscription(draft.transcription);
        const usedHeard = heard?.status === "applied";
        if (usedHeard && heard.needsCheck && !body.heardChecked) {
          throw new AppError(422, "VALIDATION_FAILED", TRANSCRIPT_MESSAGES.checkFirst, { fieldErrors: { heardChecked: [TRANSCRIPT_MESSAGES.checkFirst] } });
        }

        const input = RecipeInput.parse(body.recipe);
        const extractedProv = (draft.extracted as { provenance?: { fetchedAt?: string; adapter?: string; adapterVersion?: string; extraction?: string } }).provenance ?? {};
        const provenance = {
          kind: "import",
          adapter: extractedProv.adapter ?? "jsonld",
          adapterVersion: extractedProv.adapterVersion ?? JSONLD_ADAPTER_VERSION,
          // Video captions: read by heuristics or by the AI step, always reviewed before saving.
          ...(extractedProv.extraction ? { extraction: extractedProv.extraction, reviewed: true } : {}),
          parserVersion: source.parserVersion,
          sourceKey: source.key,
          sourceUrl: draft.canonicalUrl,
          fetchedAt: extractedProv.fetchedAt ?? null,
          importedAt: new Date().toISOString(),
          sourceContentHash: draft.sourceContentHash,
          draftId: draft.id,
          // Words heard in the video: engine and length only, never the transcript (decision 10).
          ...(usedHeard && heard.engine
            ? { transcript: { engine: heard.engine.name, version: heard.engine.version, model: heard.engine.model, seconds: heard.engine.audioSeconds } }
            : {}),
        };

        // Dedupe by canonical URL in the owner's scope (AC-08): an existing recipe gets a new revision.
        const [existing] = await tx
          .select({ id: s.recipes.id, slug: s.recipes.slug, currentVersionId: s.recipes.currentVersionId })
          .from(s.recipes)
          .where(and(eq(s.recipes.canonicalUrl, draft.canonicalUrl), eq(s.recipes.ownerPrincipalId, session.principalId)))
          .for("update");

        let recipeId: string;
        let slug: string;
        let outcome: CommitDraftResponse["outcome"];
        if (existing) {
          recipeId = existing.id;
          const [current] = existing.currentVersionId
            ? await tx.select({ hash: s.recipeVersions.contentHash }).from(s.recipeVersions).where(eq(s.recipeVersions.id, existing.currentVersionId))
            : [];
          if (current?.hash === recipeContentHash(input)) {
            slug = existing.slug;
            outcome = "unchanged";
          } else {
            const [{ max } = { max: 0 }] = await tx
              .select({ max: sql<number>`coalesce(max(${s.recipeVersions.revision}), 0)::int` })
              .from(s.recipeVersions)
              .where(eq(s.recipeVersions.recipeId, recipeId));
            slug = slugify(input.title);
            await tx.update(s.recipes).set({ version: sql`${s.recipes.version} + 1`, slug, updatedAt: sql`now()` }).where(eq(s.recipes.id, recipeId));
            await saveRecipeVersion(tx, {
              recipeId,
              revision: max + 1,
              input,
              principalId: session.principalId,
              // Saved imports are public: public approved ingredients only (alimenti.md §3.4).
              publicRecipe: true,
              author: draft.author,
              imageUrl: draft.imageUrl,
              imageAlt: input.title,
              provenance,
            });
            outcome = "revised";
          }
        } else {
          // One public recipe per source page (docs/decisions.md, 18/12/2026): a later import of
          // a page someone else saved links to theirs. The item says so in the batch.
          const published = await publicRecipeForUrl(tx, draft.canonicalUrl);
          if (published) {
            if (draft.importItemId) await markInCatalog(tx, draft.importItemId, published.recipeId);
            return { duplicateOf: published };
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
          slug = slugify(input.title);
          const [recipe] = await tx
            .insert(s.recipes)
            .values({
              ownerPrincipalId: session.principalId,
              // Saved imports are public, read-only for everyone but the importer (owner's
              // decision, 18/12/2026; replaces spec §8.5 "private"). Photo hotlinked, never copied.
              visibility: "public",
              sourceId: draft.sourceId,
              canonicalUrl: draft.canonicalUrl,
              externalId: draft.externalId,
              slug,
              status: "ready",
            })
            .returning({ id: s.recipes.id });
          recipeId = recipe!.id;
          await saveRecipeVersion(tx, {
            recipeId,
            revision: 1,
            input,
            principalId: session.principalId,
            // Saved imports are public: public approved ingredients only (alimenti.md §3.4).
            publicRecipe: true,
            author: draft.author,
            imageUrl: draft.imageUrl,
            imageAlt: input.title,
            provenance,
          });
          outcome = "created";
        }

        await tx
          .update(s.recipeDrafts)
          .set({ status: "committed", recipe: body.recipe, committedRecipeId: recipeId, version: sql`${s.recipeDrafts.version} + 1`, updatedAt: sql`now()` })
          .where(eq(s.recipeDrafts.id, id));
        if (draft.importItemId) {
          await tx
            .update(s.importItems)
            .set({ status: "imported", recipeId, errorCode: null, errorMessage: null, updatedAt: sql`now()` })
            .where(eq(s.importItems.id, draft.importItemId));
        }
        return { recipeId, slug, outcome };
      });
    } catch (err) {
      if (!isPublicUrlConflict(err)) throw err;
      const published = await publicRecipeForUrl(db, pre.draft.canonicalUrl);
      if (!published) throw err;
      if (pre.draft.importItemId) await markInCatalog(db, pre.draft.importItemId, published.recipeId);
      response = { duplicateOf: published };
    }
    if ("duplicateOf" in response) throw inCatalog(response.duplicateOf);
    return c.json(response, response.outcome === "created" ? 201 : 200);
  });
