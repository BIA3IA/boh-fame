import type { SourceLimits, SourcePermissions } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { JobHandler, JobOutcome, JobRow } from "../jobs/worker.ts";
import { buildDraft } from "./draft.ts";
import { extractRecipeFromPage, JSONLD_ADAPTER_VERSION, normalizePageUrl } from "./jsonld.ts";
import { IMPORT_MESSAGES, type ItemFailure } from "./messages.ts";
import type { SourceRateLimiter } from "./rate-limit.ts";
import { normalizeHost, type SafeFetcher, SafeFetchError } from "./safe-fetch.ts";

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

  // 1. Fetch through the shared safe client.
  let page;
  try {
    page = await deps.fetcher.fetch(item.inputUrl, {
      allowedHosts: source.allowedHosts,
      maxBytes: Math.min(limits.maxResponseBytes, deps.maxBytes ?? Number.POSITIVE_INFINITY),
      timeoutMs: limits.timeoutMs,
      maxRedirects: 3,
    });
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

  // 4. Dedupe in the owner's scope (AC-08): same content already saved → nothing to review.
  const [existing] = await db
    .select({ id: s.recipes.id })
    .from(s.recipes)
    .where(and(eq(s.recipes.canonicalUrl, canonicalUrl), eq(s.recipes.ownerPrincipalId, item.ownerPrincipalId)));
  if (existing) {
    const [same] = await db
      .select({ id: s.recipeVersions.id })
      .from(s.recipeVersions)
      .where(and(eq(s.recipeVersions.recipeId, existing.id), sql`${s.recipeVersions.provenance}->>'sourceContentHash' = ${draft.sourceContentHash}`))
      .limit(1);
    if (same) {
      await db
        .update(s.importItems)
        .set({ status: "duplicate", errorCode: "ALREADY_IMPORTED", errorMessage: IMPORT_MESSAGES.already, retryable: false, recipeId: existing.id, updatedAt: sql`now()` })
        .where(and(eq(s.importItems.id, itemId), inArray(s.importItems.status, ["queued", "running"])));
      return { kind: "done" };
    }
  }

  // 5. Draft + item state in one transaction; the unique item id makes it idempotent (AC-50).
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ status: s.importItems.status }).from(s.importItems).where(eq(s.importItems.id, itemId)).for("update");
    if (!locked || (locked.status !== "queued" && locked.status !== "running")) return;
    const inserted = await tx
      .insert(s.recipeDrafts)
      .values({
        ownerPrincipalId: item.ownerPrincipalId,
        importItemId: itemId,
        sourceId: source.id,
        canonicalUrl,
        externalId,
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

export function importJobHandler(deps: ImportPipelineDeps): JobHandler {
  return {
    run: (job: JobRow, attempt: number) => processImportItem(deps, (job.payload as { itemId: string }).itemId, attempt, job.maxAttempts),
    async onExhausted(job: JobRow) {
      // Lease lost on the last attempt (crash) or an unexpected error: record it on the item.
      await failItem(deps.db, (job.payload as { itemId: string }).itemId, { code: "FETCH_TIMEOUT", message: IMPORT_MESSAGES.internal, retryable: true });
    },
  };
}
