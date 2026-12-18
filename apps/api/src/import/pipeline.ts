import type { SourceLimits, SourcePermissions } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { JobHandler, JobOutcome, JobRow } from "../jobs/worker.ts";
import type { CaptionAI } from "./caption-ai.ts";
import { buildDraft, type DraftContent } from "./draft.ts";
import { extractRecipeFromPage, JSONLD_ADAPTER_VERSION, normalizePageUrl } from "./jsonld.ts";
import { IMPORT_MESSAGES, type ItemFailure } from "./messages.ts";
import type { SourceRateLimiter } from "./rate-limit.ts";
import { normalizeHost, type SafeFetcher, SafeFetchError } from "./safe-fetch.ts";
import { buildTikTokDraft, fetchTikTokOEmbed, resolveTikTokVideo, TIKTOK_ADAPTER_VERSION, TIKTOK_SOURCE_KEY, TikTokError } from "./tiktok.ts";

/**
 * Import pipeline for one item (spec §8.4): provider check → fetch → extraction →
 * normalization → draft. Runs as a job; safe to run more than once for the same
 * item (a finished item is left alone, the draft is unique per item).
 */

export const IMPORT_JOB_TYPE = "recipe_import.item";

export interface ImportPipelineDeps {
  db: Database;
  fetcher: SafeFetcher;
  limiter: SourceRateLimiter;
  now?: () => Date;
  /** Global cap from IMPORT_MAX_BYTES; a source may only be stricter. */
  maxBytes?: number;
  /** Optional AI reading of video captions; used only where the source allows sendToAIAllowed. */
  captionAI?: CaptionAI | null;
}

/** What an adapter hands to the shared dedupe + draft step. */
interface PreparedDraft {
  canonicalUrl: string;
  externalId: string;
  draft: DraftContent;
  author: string | null;
  imageUrl: string | null;
  /** Stored as the draft's `extracted` (original fields + provenance). */
  extracted: Record<string, unknown>;
}

type SourceRow = typeof s.recipeSources.$inferSelect;

export function sourceAllowsImport(src: Pick<SourceRow, "status" | "permissions">): boolean {
  const p = src.permissions as SourcePermissions;
  return src.status === "enabled" && p.fetchAllowed && p.storePrivateAllowed;
}

/** The source whose allowlist contains the host, if any (spec §8.3: exact hosts only). */
export function sourceForHost<T extends Pick<SourceRow, "allowedHosts">>(sources: T[], host: string): T | undefined {
  const h = normalizeHost(host);
  return sources.find((src) => src.allowedHosts.map(normalizeHost).includes(h));
}

function classifyFetchError(err: SafeFetchError): ItemFailure {
  switch (err.reason) {
    case "timeout":
      return { code: "FETCH_TIMEOUT", message: IMPORT_MESSAGES.timeout, retryable: true };
    case "dns":
    case "network":
      return { code: "FETCH_TIMEOUT", message: IMPORT_MESSAGES.unreachable, retryable: true };
    case "too_large":
      return { code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.tooLarge, retryable: false };
    case "content_type":
      return { code: "RECIPE_NOT_FOUND", message: IMPORT_MESSAGES.notHtml, retryable: false };
    default:
      // Private addresses, foreign redirects, bad schemes: the destination is not safe.
      return { code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.unreachable, retryable: false };
  }
}

async function failItem(db: Database, itemId: string, f: ItemFailure) {
  await db
    .update(s.importItems)
    .set({ status: "failed", errorCode: f.code, errorMessage: f.message, retryable: f.retryable, updatedAt: sql`now()` })
    .where(and(eq(s.importItems.id, itemId), inArray(s.importItems.status, ["queued", "running"])));
}

export async function processImportItem(deps: ImportPipelineDeps, itemId: string, attempt: number, maxAttempts: number): Promise<JobOutcome> {
  const { db } = deps;
  const now = deps.now?.() ?? new Date();
  const [item] = await db.select().from(s.importItems).where(eq(s.importItems.id, itemId));
  // Finished, cancelled or deleted: a re-run after a crash has nothing left to do.
  if (!item || (item.status !== "queued" && item.status !== "running")) return { kind: "done" };

  const [source] = item.sourceId ? await db.select().from(s.recipeSources).where(eq(s.recipeSources.id, item.sourceId)) : [];
  if (!source || !sourceAllowsImport(source)) {
    // Policy changed after the item was queued: stop, never look for a way around (AC-10).
    await failItem(db, itemId, { code: "SOURCE_DISABLED", message: IMPORT_MESSAGES.disabled(source?.name ?? "questo sito"), retryable: false });
    return { kind: "fail", error: "SOURCE_DISABLED" };
  }
  const limits = source.limits as SourceLimits;
  const slot = deps.limiter.take(source.key, limits.rateLimitPerMinute, now.getTime());
  if (!slot.ok) return { kind: "defer", until: new Date(slot.retryAt) };

  await db
    .update(s.importItems)
    .set({ status: "running", updatedAt: sql`now()` })
    .where(and(eq(s.importItems.id, itemId), inArray(s.importItems.status, ["queued", "running"])));

  const temporary = async (f: ItemFailure, delayMs?: number): Promise<JobOutcome> => {
    if (attempt >= maxAttempts) {
      await failItem(db, itemId, f);
      return { kind: "fail", error: f.code };
    }
    await db
      .update(s.importItems)
      .set({ status: "queued", errorCode: null, errorMessage: IMPORT_MESSAGES.retrying, updatedAt: sql`now()` })
      .where(and(eq(s.importItems.id, itemId), inArray(s.importItems.status, ["queued", "running"])));
    return delayMs === undefined ? { kind: "retry", error: f.code } : { kind: "retry", error: f.code, delayMs };
  };
  const permanent = async (f: ItemFailure): Promise<JobOutcome> => {
    await failItem(db, itemId, f);
    return { kind: "fail", error: f.code };
  };

  const settings = {
    allowedHosts: source.allowedHosts,
    maxBytes: Math.min(limits.maxResponseBytes, deps.maxBytes ?? Number.POSITIVE_INFINITY),
    timeoutMs: limits.timeoutMs,
  };
  const prepared =
    source.key === TIKTOK_SOURCE_KEY
      ? await prepareTikTok(deps, source, item.inputUrl, settings, now, temporary, permanent)
      : await prepareJsonLd(deps, source, item.inputUrl, settings, now, temporary, permanent);
  if ("kind" in prepared) return prepared;
  const { canonicalUrl, externalId, draft } = prepared;

  // 4–5. Dedupe in the owner's scope (AC-08), then against the public catalog, then draft + item state, in one
  // transaction on the locked item. The owner is read again under the lock: a
  // guest who signed in while the page was being fetched has been merged into
  // an account, and the draft must belong to that account (not to the deleted
  // guest, which would be a foreign-key error and a wasted attempt).
  // The unique item id makes the insert idempotent (AC-50).
  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ status: s.importItems.status, ownerPrincipalId: s.importItems.ownerPrincipalId })
      .from(s.importItems)
      .where(eq(s.importItems.id, itemId))
      .for("update");
    if (!locked || (locked.status !== "queued" && locked.status !== "running")) return;
    const owner = locked.ownerPrincipalId;
    const [existing] = await tx
      .select({ id: s.recipes.id })
      .from(s.recipes)
      .where(and(eq(s.recipes.canonicalUrl, canonicalUrl), eq(s.recipes.ownerPrincipalId, owner)));
    if (existing) {
      const [same] = await tx
        .select({ id: s.recipeVersions.id })
        .from(s.recipeVersions)
        .where(and(eq(s.recipeVersions.recipeId, existing.id), sql`${s.recipeVersions.provenance}->>'sourceContentHash' = ${draft.sourceContentHash}`))
        .limit(1);
      if (same) {
        // Same content already saved → nothing to review.
        await tx
          .update(s.importItems)
          .set({ status: "duplicate", errorCode: "ALREADY_IMPORTED", errorMessage: IMPORT_MESSAGES.already, retryable: false, recipeId: existing.id, updatedAt: sql`now()` })
          .where(eq(s.importItems.id, itemId));
        return;
      }
    } else {
      // Already public, imported by someone else (docs/decisions.md, 18/12/2026): no second
      // copy, the item links to the one in the catalog.
      const [published] = await tx
        .select({ id: s.recipes.id })
        .from(s.recipes)
        .where(and(eq(s.recipes.canonicalUrl, canonicalUrl), eq(s.recipes.visibility, "public")));
      if (published) {
        await tx
          .update(s.importItems)
          .set({ status: "duplicate", errorCode: "DUPLICATE_RECIPE", errorMessage: IMPORT_MESSAGES.inCatalog, retryable: false, recipeId: published.id, updatedAt: sql`now()` })
          .where(eq(s.importItems.id, itemId));
        return;
      }
    }
    const inserted = await tx
      .insert(s.recipeDrafts)
      .values({
        ownerPrincipalId: owner,
        importItemId: itemId,
        sourceId: source.id,
        canonicalUrl,
        externalId,
        author: prepared.author,
        imageUrl: prepared.imageUrl,
        extracted: prepared.extracted,
        resolutions: draft.resolutions,
        recipe: draft.recipe,
        notes: draft.notes,
        sourceContentHash: draft.sourceContentHash,
        existingRecipeId: existing?.id ?? null,
      })
      .onConflictDoNothing({ target: s.recipeDrafts.importItemId })
      .returning({ id: s.recipeDrafts.id });
    const draftId =
      inserted[0]?.id ?? (await tx.select({ id: s.recipeDrafts.id }).from(s.recipeDrafts).where(eq(s.recipeDrafts.importItemId, itemId)))[0]?.id;
    await tx
      .update(s.importItems)
      .set({ status: "ready", draftId: draftId ?? null, recipeId: existing?.id ?? null, errorCode: null, errorMessage: null, retryable: false, updatedAt: sql`now()` })
      .where(eq(s.importItems.id, itemId));
  });
  return { kind: "done" };
}

type Finish = (f: ItemFailure, delayMs?: number) => Promise<JobOutcome>;
type FetchSettings = { allowedHosts: string[]; maxBytes: number; timeoutMs: number };

/** schema.org Recipe pages (spec §8.4): fetch, JSON-LD extraction, canonical URL. */
async function prepareJsonLd(
  deps: ImportPipelineDeps,
  source: SourceRow,
  inputUrl: string,
  settings: FetchSettings,
  now: Date,
  temporary: Finish,
  permanent: Finish,
): Promise<PreparedDraft | JobOutcome> {
  // 1. Fetch through the shared safe client.
  let page;
  try {
    page = await deps.fetcher.fetch(inputUrl, { ...settings, maxRedirects: 3 });
  } catch (err) {
    if (!(err instanceof SafeFetchError)) throw err;
    const f = classifyFetchError(err);
    return f.retryable ? temporary(f) : permanent(f);
  }
  if (page.status === 404 || page.status === 410) return permanent({ code: "RECIPE_NOT_FOUND", message: IMPORT_MESSAGES.notFoundPage, retryable: false });
  // Blocks, logins and CAPTCHAs are never worked around (spec §8.7, §22.3).
  if (page.status === 401 || page.status === 403) return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.blocked, retryable: false });
  if (page.status === 429)
    return temporary(
      { code: "DEPENDENCY_UNAVAILABLE", message: IMPORT_MESSAGES.busy, retryable: true },
      Math.max(60_000, (page.retryAfterSeconds ?? 0) * 1000),
    );
  if (page.status >= 500) return temporary({ code: "DEPENDENCY_UNAVAILABLE", message: IMPORT_MESSAGES.busy, retryable: true });
  if (page.status < 200 || page.status >= 300) return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.blocked, retryable: false });

  // 2. Extraction and normalization.
  const extraction = extractRecipeFromPage(page.body, page.contentType, page.url);
  if (extraction.kind === "none") return permanent({ code: "RECIPE_NOT_FOUND", message: IMPORT_MESSAGES.notRecipe, retryable: false });
  if (extraction.kind === "multiple") return permanent({ code: "MULTIPLE_RECIPES", message: IMPORT_MESSAGES.multiple, retryable: false });
  let draft;
  try {
    draft = buildDraft(extraction.recipe);
  } catch {
    return permanent({ code: "PARSE_ERROR", message: IMPORT_MESSAGES.parse, retryable: false });
  }

  // 3. Canonical URL: the first candidate that stays on this source over https (spec §8.6).
  const canonicalUrl =
    extraction.canonicalCandidates
      .map((c) => {
        try {
          const u = new URL(c);
          return u.protocol === "https:" && sourceForHost([source], u.hostname) ? normalizePageUrl(u) : null;
        } catch {
          return null;
        }
      })
      .find((c): c is string => c !== null) ?? normalizePageUrl(page.url);
  const canonical = new URL(canonicalUrl);
  const externalId = `${canonical.pathname}${canonical.search}`.slice(0, 500);

  return {
    canonicalUrl,
    externalId,
    draft,
    author: extraction.recipe.author?.slice(0, 160) ?? null,
    imageUrl: extraction.recipe.imageUrl,
    extracted: {
      ...extraction.recipe,
      provenance: {
        adapter: "jsonld",
        adapterVersion: JSONLD_ADAPTER_VERSION,
        parserVersion: source.parserVersion,
        sourceKey: source.key,
        fetchedUrl: page.url.href,
        fetchedAt: now.toISOString(),
      },
    },
  };
}

/** TikTok (docs/sources.md#tiktok): short link → canonical video → oEmbed → caption draft. */
async function prepareTikTok(
  deps: ImportPipelineDeps,
  source: SourceRow,
  inputUrl: string,
  settings: FetchSettings,
  now: Date,
  temporary: Finish,
  permanent: Finish,
): Promise<PreparedDraft | JobOutcome> {
  let video;
  let oembed;
  try {
    video = await resolveTikTokVideo(deps.fetcher, inputUrl, settings);
    oembed = await fetchTikTokOEmbed(deps.fetcher, video, settings);
  } catch (err) {
    if (err instanceof SafeFetchError) {
      const f = classifyFetchError(err);
      return f.retryable ? temporary(f) : permanent(f);
    }
    if (!(err instanceof TikTokError)) throw err;
    switch (err.reason) {
      case "not_video":
        return permanent({ code: "UNSUPPORTED_SOURCE", message: IMPORT_MESSAGES.tiktokNotVideo, retryable: false });
      case "unavailable":
        return permanent({ code: "RECIPE_NOT_FOUND", message: IMPORT_MESSAGES.tiktokUnavailable, retryable: false });
      case "blocked":
        return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.blocked, retryable: false });
      case "busy":
        return temporary(
          { code: "DEPENDENCY_UNAVAILABLE", message: IMPORT_MESSAGES.busy, retryable: true },
          Math.max(60_000, (err.retryAfterSeconds ?? 0) * 1000),
        );
      default:
        return permanent({ code: "PARSE_ERROR", message: IMPORT_MESSAGES.parse, retryable: false });
    }
  }
  const permissions = source.permissions as SourcePermissions;
  // Content goes to a model only when the deploy has a key AND the registry allows it (spec §17.7).
  const ai = permissions.sendToAIAllowed ? (deps.captionAI ?? null) : null;
  let built;
  try {
    built = await buildTikTokDraft(video, oembed, ai);
  } catch {
    return permanent({ code: "PARSE_ERROR", message: IMPORT_MESSAGES.parse, retryable: false });
  }
  return {
    canonicalUrl: video.canonicalUrl,
    externalId: video.videoId,
    draft: built.draft,
    author: built.author,
    // The thumbnail is a signed, expiring CDN link: shown during review only, never kept in the recipe.
    imageUrl: null,
    extracted: {
      caption: built.video.caption,
      oembed: built.oembed,
      video: built.video,
      provenance: {
        adapter: "tiktok-oembed",
        adapterVersion: TIKTOK_ADAPTER_VERSION,
        parserVersion: source.parserVersion,
        sourceKey: source.key,
        extraction: built.extraction,
        fetchedUrl: video.canonicalUrl,
        fetchedAt: now.toISOString(),
      },
    },
  };
}

export function importJobHandler(deps: ImportPipelineDeps): JobHandler {
  return {
    run: (job: JobRow, attempt: number) => processImportItem(deps, (job.payload as { itemId: string }).itemId, attempt, job.maxAttempts),
    async onExhausted(job: JobRow) {
      // Lease lost on the last attempt (crash) or an unexpected error: record it on the item.
      await failItem(deps.db, (job.payload as { itemId: string }).itemId, { code: "FETCH_TIMEOUT", message: IMPORT_MESSAGES.internal, retryable: true });
    },
  };
}
