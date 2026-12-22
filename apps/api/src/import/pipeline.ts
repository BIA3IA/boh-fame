import { ANY_SITE_SOURCE_KEY, Limits, type SourceLimits, type SourcePermissions } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { detectLanguage } from "@boh/domain";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { keyFailure, lookupKey, markRefused } from "../ai/keys.ts";
import type { AiFailure, AiProvider, CaptionAnswer } from "../ai/provider.ts";
import type { JobHandler, JobOutcome, JobRow } from "../jobs/worker.ts";
import { errorFields, type Logger } from "../log.ts";
import { inTransaction } from "../transaction.ts";
import { type DraftContent, titleOnlyDraft } from "./draft.ts";
import { JSONLD_ADAPTER_VERSION, normalizePageUrl } from "./jsonld.ts";
import { MICRODATA_ADAPTER_VERSION } from "./microdata.ts";
import { AI_PAGE_ADAPTER_VERSION, AI_PAGE_FAILURES, buildPageAIDraft } from "./page-ai.ts";
import { readPageApart } from "./page-apart.ts";
import { PAGE_META_ADAPTER_VERSION, type PageMeta } from "./page-meta.ts";
import { readPage } from "./page-read.ts";
import { IMPORT_MESSAGES, type ItemFailure } from "./messages.ts";
import type { SourceRateLimiter } from "./rate-limit.ts";
import type { RobotsCache } from "./robots.ts";
import { type AllowedHosts, normalizeHost, type SafeFetcher, SafeFetchError, type SafeFetchResult } from "./safe-fetch.ts";
import { storable } from "./text.ts";
import { buildTikTokDraft, fetchTikTokOEmbed, resolveTikTokVideo, TIKTOK_ADAPTER_VERSION, TIKTOK_SOURCE_KEY, TikTokError, withDeadline } from "./tiktok.ts";
import { isOwnCanonical, isWebHost, mayGoToAI, paceKey, sourceLabel } from "./web-source.ts";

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
  /** The robots.txt of the sites not in the registry: without it they are not read. */
  robots?: RobotsCache;
  /** This app's own address, never imported from. */
  appOrigin?: string;
  now?: () => Date;
  /** Global cap from IMPORT_MAX_BYTES; a source may only be stricter. */
  maxBytes?: number;
  /** Opens the personal AI keys (docs/algoritmi/chiavi-ai.md). Unset: no TikTok imports. */
  aiKeysSecret?: string;
  /** Reads video captions and pages without a structured recipe, only where the source allows sendToAIAllowed and only with the owner's key. */
  aiProvider: AiProvider;
  log?: Logger;
}

/** What an adapter hands to the shared dedupe + draft step. */
interface PreparedDraft {
  canonicalUrl: string;
  /** The page's id on its source; null for «Altri siti», where only the whole address tells two pages apart. */
  externalId: string | null;
  draft: DraftContent;
  author: string | null;
  imageUrl: string | null;
  /** Stored as the draft's `extracted` (original fields + provenance). */
  extracted: Record<string, unknown>;
  /**
   * The page had no recipe, only a title (import.md §3.1, step 5): the draft only keeps title
   * and image for «Salva il link», and the item ends TITLE_ONLY instead of ready.
   */
  titleOnly?: boolean;
  /** With `titleOnly`: why the person's AI could not read the page. */
  aiFailure?: AiFailure;
  /** The person's AI was asked: from here on nothing may start the import over (chiavi-ai.md §5). */
  aiAsked?: boolean;
}

/** On the import's job once the AI has been asked: with it, no other attempt asks again. */
const AI_ASKED = "aiAsked";
const AI_ASKED_FAILURE: ItemFailure = { code: "INTERNAL", message: IMPORT_MESSAGES.aiAsked, retryable: false };

async function aiAlreadyAsked(db: Database, jobId: string | null): Promise<boolean> {
  if (!jobId) return false;
  const [job] = await db.select({ payload: s.jobs.payload }).from(s.jobs).where(eq(s.jobs.id, jobId));
  return (job?.payload as Record<string, unknown> | undefined)?.[AI_ASKED] === true;
}

/** The job's turn starts over when the AI is asked: its 30 seconds (ai/anthropic.ts) and saving the draft fit, however long the rest took. */
const AI_LEASE_MS = 60_000;

/** Written before asking, by the attempt that holds the job. False: another one has it now, and this one must not ask. */
async function markAIAsked(db: Database, jobId: string | null, attempt: number, now: Date): Promise<boolean> {
  if (!jobId) return false;
  const leaseUntil = new Date(now.getTime() + AI_LEASE_MS).toISOString();
  const rows = await db
    .update(s.jobs)
    .set({
      payload: sql`${s.jobs.payload} || ${JSON.stringify({ [AI_ASKED]: true })}::jsonb`,
      leaseUntil: sql`greatest(${s.jobs.leaseUntil}, ${leaseUntil}::timestamptz)`,
    })
    .where(and(eq(s.jobs.id, jobId), eq(s.jobs.status, "running"), eq(s.jobs.attempts, attempt), sql`not ${s.jobs.payload} ? ${AI_ASKED}`))
    .returning({ id: s.jobs.id });
  return rows.length > 0;
}

/** The AI was not asked, so nothing was paid: `cause` is the database error, or nothing when the job is no longer ours. */
class NotAsked extends Error {}

type UsableKey = { key: string; rowId: string; iv: string };

/**
 * The one question an attempt may ask with the person's key, marked as asked right before (chiavi-ai.md
 * §5): for a caption and for a page alike. `asked` tells whether it was sent.
 */
function askingOnce(deps: ImportPipelineDeps, jobId: string | null, attempt: number, aiKey: UsableKey) {
  const once = {
    asked: false,
    async ask(question: (provider: AiProvider, key: string) => Promise<CaptionAnswer>): Promise<CaptionAnswer> {
      once.asked = await markAIAsked(deps.db, jobId, attempt, deps.now?.() ?? new Date()).catch((cause: unknown) => {
        throw new NotAsked("mark_failed", { cause });
      });
      if (!once.asked) throw new NotAsked("job_lost");
      try {
        return await question(deps.aiProvider, aiKey.key);
      } catch {
        // A provider must not throw: if one does, what we read by ourselves stays. Its error is not logged, it could quote the key.
        return { ok: false, reason: "unreachable" };
      }
    },
  };
  return once;
}

/** The outcome of an attempt that could not ask. */
function notAsked(err: NotAsked): JobOutcome {
  if (err.cause) throw err.cause;
  // The attempt that took the job over writes the outcome.
  return { kind: "done" };
}

async function noteAIFailure(deps: ImportPipelineDeps, event: "caption_ai_failed" | "page_ai_failed", reason: AiFailure, aiKey: UsableKey) {
  // The reason only: what the provider answered never reaches a log.
  deps.log?.warn(event, { provider: deps.aiProvider.name, reason });
  // Not worth losing the draft: the next import finds out again.
  if (reason === "key_refused") await markRefused(deps.db, aiKey).catch((err: unknown) => deps.log?.error("ai_key_mark_failed", errorFields(err)));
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
    await failItem(db, itemId, { code: "SOURCE_DISABLED", message: IMPORT_MESSAGES.disabled(source ? sourceLabel(source, item.inputUrl) : "questo sito"), retryable: false });
    return { kind: "fail", error: "SOURCE_DISABLED" };
  }
  // An attempt before this one asked the AI and ended without a draft (a crash, the database away).
  if (await aiAlreadyAsked(db, item.jobId)) {
    await failItem(db, itemId, AI_ASKED_FAILURE);
    return { kind: "fail", error: AI_ASKED_FAILURE.code };
  }
  // TikTok needs the person's own AI key (chiavi-ai.md §4). Checked again here, before anything is
  // opened: it may have been removed or refused while the item was waiting.
  const aiKey = source.key === TIKTOK_SOURCE_KEY ? await lookupKey(db, deps.aiKeysSecret, item.ownerPrincipalId) : null;
  if (aiKey && aiKey.state !== "ok") {
    const f = keyFailure(aiKey.state);
    await failItem(db, itemId, f);
    return { kind: "fail", error: f.code };
  }
  const limits = source.limits as SourceLimits;
  const anySite = source.key === ANY_SITE_SOURCE_KEY;
  const slot = deps.limiter.take(anySite ? webPace(new URL(item.inputUrl)) : source.key, limits.rateLimitPerMinute, now.getTime());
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

  const settings: FetchSettings = {
    allowedHosts: anySite ? await webHosts(db, deps.appOrigin) : source.allowedHosts,
    maxBytes: Math.min(limits.maxResponseBytes, deps.maxBytes ?? Number.POSITIVE_INFINITY),
    timeoutMs: limits.timeoutMs,
  };
  const read =
    aiKey
      ? await prepareTikTok(deps, source, item, aiKey, attempt, settings, now, temporary, permanent)
      : await prepareJsonLd(deps, source, item, attempt, settings, now, temporary, permanent);
  if ("kind" in read) return read;
  // Again here: our own cuts can split an emoji, and pages and the AI's answer are text from outside too.
  const prepared = storable(read);
  const { canonicalUrl, externalId, draft } = prepared;

  // 4–5. Dedupe in the owner's scope (AC-08), then against the public catalog, then draft + item state, in one
  // transaction on the locked item. The owner is read again under the lock: a
  // guest who signed in while the page was being fetched has been merged into
  // an account, and the draft must belong to that account (not to the deleted
  // guest, which would be a foreign-key error and a wasted attempt).
  // The unique item id makes the insert idempotent (AC-50).
  const saveDraft = async (tx: Tx) => {
    const [locked] = await tx
      .select({ status: s.importItems.status, ownerPrincipalId: s.importItems.ownerPrincipalId })
      .from(s.importItems)
      .where(eq(s.importItems.id, itemId))
      .for("update");
    if (!locked || (locked.status !== "queued" && locked.status !== "running")) return;
    const owner = locked.ownerPrincipalId;
    if (prepared.titleOnly) {
      await finishTitleOnly(tx, itemId, owner, source.id, prepared);
      return;
    }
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
  };
  if (!prepared.aiAsked) {
    await inTransaction(db, saveDraft);
    return { kind: "done" };
  }
  // The answer is paid and only here in memory: a failure is tried again on the spot (short, the
  // job's turn is running out), never by starting the import over.
  try {
    await inTransaction(db, saveDraft).catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      await inTransaction(db, saveDraft);
    });
  } catch (err) {
    deps.log?.error("paid_draft_not_saved", { itemId, ...errorFields(err) });
    return permanent(AI_ASKED_FAILURE);
  }
  return { kind: "done" };
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * A page with only title and image (import.md §3.1, step 5). A recipe of yours, or a public one,
 * for the same page is still found as with any import; otherwise the draft keeps title and image
 * and the item says «Abbiamo trovato solo titolo e foto», offering a bookmark (§3.3, §4.2).
 */
async function finishTitleOnly(tx: Tx, itemId: string, owner: string, sourceId: string, prepared: PreparedDraft) {
  const [known] = await tx
    .select({ id: s.recipes.id, owner: s.recipes.ownerPrincipalId })
    .from(s.recipes)
    .where(
      and(
        eq(s.recipes.canonicalUrl, prepared.canonicalUrl),
        sql`(${s.recipes.ownerPrincipalId} = ${owner} or ${s.recipes.visibility} = 'public')`,
      ),
    )
    .orderBy(sql`${s.recipes.ownerPrincipalId} = ${owner} desc`)
    .limit(1);
  if (known) {
    const mine = known.owner === owner;
    await tx
      .update(s.importItems)
      .set({
        status: "duplicate",
        errorCode: mine ? "ALREADY_IMPORTED" : "DUPLICATE_RECIPE",
        errorMessage: mine ? IMPORT_MESSAGES.alreadyYours : IMPORT_MESSAGES.inCatalog,
        retryable: false,
        recipeId: known.id,
        updatedAt: sql`now()`,
      })
      .where(eq(s.importItems.id, itemId));
    return;
  }
  const inserted = await tx
    .insert(s.recipeDrafts)
    .values({
      ownerPrincipalId: owner,
      importItemId: itemId,
      sourceId,
      canonicalUrl: prepared.canonicalUrl,
      externalId: prepared.externalId,
      author: null,
      imageUrl: prepared.imageUrl,
      extracted: prepared.extracted,
      resolutions: prepared.draft.resolutions,
      recipe: prepared.draft.recipe,
      notes: prepared.draft.notes,
      sourceContentHash: prepared.draft.sourceContentHash,
    })
    .onConflictDoNothing({ target: s.recipeDrafts.importItemId })
    .returning({ id: s.recipeDrafts.id });
  const draftId = inserted[0]?.id ?? (await tx.select({ id: s.recipeDrafts.id }).from(s.recipeDrafts).where(eq(s.recipeDrafts.importItemId, itemId)))[0]?.id;
  await tx
    .update(s.importItems)
    .set({
      status: "failed",
      errorCode: "TITLE_ONLY",
      errorMessage: `${prepared.aiFailure ? `${AI_PAGE_FAILURES[prepared.aiFailure]} ` : ""}${prepared.imageUrl ? IMPORT_MESSAGES.titleAndImage : IMPORT_MESSAGES.titleOnly}`,
      retryable: false,
      draftId: draftId ?? null,
      updatedAt: sql`now()`,
    })
    .where(eq(s.importItems.id, itemId));
}

/** The hosts «Altri siti» may open, redirects included, by the registry as it is now. */
async function webHosts(db: Database, appOrigin: string | undefined): Promise<(host: string) => boolean> {
  const sources = await db.select({ allowedHosts: s.recipeSources.allowedHosts }).from(s.recipeSources);
  return (host) => isWebHost(host, sources, appOrigin);
}

/** Each of the other sites has a budget of its own: they have nothing to do with one another. */
const webPace = (url: URL) => `${ANY_SITE_SOURCE_KEY}:${paceKey(url.hostname)}`;

/** The first candidate that stays on this source over https (spec §8.6), else the page fetched. */
function canonicalOnSource(source: SourceRow, candidates: string[], fetched: URL): string {
  const isOurs = (u: URL) => (source.key === ANY_SITE_SOURCE_KEY ? isOwnCanonical(u, fetched) : u.protocol === "https:" && !!sourceForHost([source], u.hostname));
  return (
    candidates
      .map((c) => {
        try {
          const u = new URL(c);
          const href = normalizePageUrl(u);
          return isOurs(u) && href.length <= Limits.url ? href : null;
        } catch {
          return null;
        }
      })
      .find((c): c is string => c !== null) ?? normalizePageUrl(fetched)
  );
}

const externalIdOf = (source: SourceRow, canonicalUrl: string) => {
  if (source.key === ANY_SITE_SOURCE_KEY) return null;
  const canonical = new URL(canonicalUrl);
  return `${canonical.pathname}${canonical.search}`.slice(0, 500);
};

type ImportedItem = Pick<typeof s.importItems.$inferSelect, "inputUrl" | "ownerPrincipalId" | "jobId">;
type Finish = (f: ItemFailure, delayMs?: number) => Promise<JobOutcome>;
type FetchSettings = { allowedHosts: AllowedHosts; maxBytes: number; timeoutMs: number };

/** All the requests for one page of «Altri siti»: a slow site must not keep everybody's imports waiting for long. */
const WEB_DEADLINE_MS = 15_000;

/**
 * The page of a site nobody checked (docs/algoritmi/import.md §3.4). Redirects are followed here, one
 * at a time: every address is opened only after its own site's robots.txt, and within that site's pace.
 * `mayGoToAI`: no address on the way belongs to a site that keeps its pages from AI systems.
 */
async function openWebPage(deps: ImportPipelineDeps, source: SourceRow, inputUrl: string, settings: FetchSettings, now: Date): Promise<(SafeFetchResult & { mayGoToAI: boolean }) | "forbidden" | { retryAt: number }> {
  const { allowedHosts } = settings;
  if (typeof allowedHosts !== "function" || !deps.robots) return "forbidden";
  let url = new URL(inputUrl);
  let toAI = true;
  for (let hop = 0; ; hop++) {
    if (!(await deps.robots.allows(deps.fetcher, url, allowedHosts, now.getTime(), settings.timeoutMs))) return "forbidden";
    const res = await deps.fetcher.fetch(url, { ...settings, followRedirects: false });
    toAI &&= mayGoToAI(url) && deps.robots.allowsAI(url);
    if (!res.location) return { ...res, mayGoToAI: toAI };
    if (hop === 3) throw new SafeFetchError("redirect_limit");
    const next = new URL(res.location);
    // As for the links people paste: https is the only way we open them.
    if (next.protocol === "http:") next.protocol = "https:";
    if (webPace(next) !== webPace(url)) {
      const slot = deps.limiter.take(webPace(next), (source.limits as SourceLimits).rateLimitPerMinute, now.getTime());
      if (!slot.ok) return slot;
    }
    url = next;
  }
}

/**
 * schema.org Recipe pages (spec §8.4, import.md §3.1): one fetch, then JSON-LD, then microdata,
 * then, for «Altri siti», the AI of the person importing (./page-ai.ts), then only title and image from
 * the page's metadata. The first that finds something wins.
 */
async function prepareJsonLd(
  deps: ImportPipelineDeps,
  source: SourceRow,
  item: ImportedItem,
  attempt: number,
  settings: FetchSettings,
  now: Date,
  temporary: Finish,
  permanent: Finish,
): Promise<PreparedDraft | JobOutcome> {
  const anySite = source.key === ANY_SITE_SOURCE_KEY;
  const { inputUrl } = item;
  // 1. Fetch through the shared safe client.
  let page;
  try {
    page = anySite ? await openWebPage(deps, source, inputUrl, withDeadline(settings, WEB_DEADLINE_MS), now) : await deps.fetcher.fetch(inputUrl, { ...settings, maxRedirects: 3 });
  } catch (err) {
    if (!(err instanceof SafeFetchError)) throw err;
    if (anySite && err.reason === "host_not_allowed") return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.elsewhere, retryable: false });
    const f = classifyFetchError(err);
    return f.retryable ? temporary(f) : permanent(f);
  }
  if (page === "forbidden") return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.robots, retryable: false });
  if ("retryAt" in page) return temporary({ code: "DEPENDENCY_UNAVAILABLE", message: IMPORT_MESSAGES.busy, retryable: true }, Math.max(1_000, page.retryAt - now.getTime()));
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

  // An address longer than ours can keep, reached from a redirect.
  if (normalizePageUrl(page.url).length > Limits.url) return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.unreachable, retryable: false });

  // 2. Extraction and normalization: JSON-LD, then microdata (import.md §3.1).
  const read = anySite
    ? await readPageApart({ body: page.body, contentType: page.contentType, url: page.url.href }, undefined, (err) => deps.log?.warn("import_page_thread_failed", errorFields(err)))
    : readPage(page.body, page.contentType, page.url);
  if (read.kind === "none") return permanent({ code: "RECIPE_NOT_FOUND", message: IMPORT_MESSAGES.notRecipe, retryable: false });
  if (read.kind === "title") {
    const { meta } = read;
    const canonicalUrl = canonicalOnSource(source, meta.canonicalCandidates, page.url);
    const from = { parserVersion: source.parserVersion, sourceKey: source.key, fetchedUrl: page.url.href, fetchedAt: now.toISOString() };
    // 4. The text of the page, read by the AI of who is importing. No site selectors yet (§3.1, 3).
    const canonical = new URL(canonicalUrl);
    const mayAsk =
      "mayGoToAI" in page && page.mayGoToAI && mayGoToAI(canonical) && !!deps.robots?.allowsAI(new URL(`${canonical.pathname}${canonical.search}`, page.url));
    const byAI = mayAsk && read.text ? await readWithAI(deps, source, item, attempt, canonicalUrl, meta, read.text) : null;
    if (byAI && "kind" in byAI) return byAI;
    if (byAI && "draft" in byAI) {
      return {
        aiAsked: true,
        canonicalUrl,
        externalId: externalIdOf(source, canonicalUrl),
        draft: byAI.draft,
        author: null,
        imageUrl: meta.imageUrl,
        // The text sent is not kept, nor the answer as it came: only the draft.
        extracted: { title: meta.title, imageUrl: meta.imageUrl, provenance: { adapter: "ai-page", adapterVersion: AI_PAGE_ADAPTER_VERSION, extraction: "ai", ...from } },
      };
    }
    // 5. Only title and image: a bookmark to propose.
    return {
      aiAsked: !!byAI,
      aiFailure: byAI?.failure ?? undefined,
      canonicalUrl,
      externalId: externalIdOf(source, canonicalUrl),
      draft: titleOnlyDraft(meta.title, meta.imageUrl),
      author: null,
      imageUrl: meta.imageUrl,
      titleOnly: true,
      extracted: {
        titleOnly: true,
        title: meta.title,
        imageUrl: meta.imageUrl,
        provenance: {
          adapter: "page-meta",
          adapterVersion: PAGE_META_ADAPTER_VERSION,
          ...from,
        },
      },
    };
  }
  if (read.kind === "multiple") return permanent({ code: "MULTIPLE_RECIPES", message: IMPORT_MESSAGES.multiple, retryable: false });
  if (read.kind === "too_heavy") return permanent({ code: "FETCH_BLOCKED", message: IMPORT_MESSAGES.tooLarge, retryable: false });
  if (read.kind === "unreadable") return permanent({ code: "PARSE_ERROR", message: IMPORT_MESSAGES.parse, retryable: false });
  const microdata = read.format === "microdata";
  const { draft, recipe } = read;

  // 3. Canonical URL: the first candidate that stays on this source over https (spec §8.6).
  const canonicalUrl = canonicalOnSource(source, read.canonicalCandidates, page.url);

  return {
    canonicalUrl,
    externalId: externalIdOf(source, canonicalUrl),
    draft,
    author: recipe.author?.slice(0, 160) ?? null,
    imageUrl: recipe.imageUrl,
    extracted: {
      ...recipe,
      provenance: {
        adapter: microdata ? "microdata" : "jsonld",
        adapterVersion: microdata ? MICRODATA_ADAPTER_VERSION : JSONLD_ADAPTER_VERSION,
        parserVersion: source.parserVersion,
        sourceKey: source.key,
        fetchedUrl: page.url.href,
        fetchedAt: now.toISOString(),
      },
    },
  };
}

/** Someone else's public recipe for this page: the import will only link to it. */
async function publicByOthers(db: Database, canonicalUrl: string, owner: string): Promise<boolean> {
  const rows = await db
    .select({ owner: s.recipes.ownerPrincipalId, visibility: s.recipes.visibility })
    .from(s.recipes)
    .where(and(eq(s.recipes.canonicalUrl, canonicalUrl), or(eq(s.recipes.ownerPrincipalId, owner), eq(s.recipes.visibility, "public"))));
  return rows.length > 0 && !rows.some((r) => r.owner === owner);
}

/**
 * A page of «Altri siti» without a structured recipe, read by the AI of who is importing
 * (docs/algoritmi/import.md §3.2). null: not asked, for want of a key that works or because someone
 * already published this page. `failure` null: asked, and there is no recipe.
 */
async function readWithAI(
  deps: ImportPipelineDeps,
  source: SourceRow,
  item: ImportedItem,
  attempt: number,
  canonicalUrl: string,
  meta: PageMeta,
  text: string,
): Promise<{ draft: DraftContent } | { failure: AiFailure | null } | JobOutcome | null> {
  if (!(source.permissions as SourcePermissions).sendToAIAllowed || (await publicByOthers(deps.db, canonicalUrl, item.ownerPrincipalId))) return null;
  const aiKey = await lookupKey(deps.db, deps.aiKeysSecret, item.ownerPrincipalId);
  if (aiKey.state !== "ok") return null;
  const language = detectLanguage(text);
  const once = askingOnce(deps, item.jobId, attempt, aiKey);
  let answer;
  try {
    answer = await once.ask((provider, key) => provider.extractPage(key, text, language));
  } catch (err) {
    if (err instanceof NotAsked) return notAsked(err);
    throw err;
  }
  if (!answer.ok) {
    await noteAIFailure(deps, "page_ai_failed", answer.reason, aiKey);
    return { failure: answer.reason };
  }
  try {
    const draft = buildPageAIDraft(answer.extraction, text, language, meta.title);
    return draft ? { draft } : { failure: null };
  } catch {
    // Paid already: nothing may start the import over.
    return { failure: "invalid" };
  }
}

/** All the requests to TikTok for one video: with the AI's 30 seconds they end before the job's 60-second lease. */
const TIKTOK_DEADLINE_MS = 25_000;

/** TikTok (docs/sources.md#tiktok): short link → canonical video → oEmbed → caption draft. */
async function prepareTikTok(
  deps: ImportPipelineDeps,
  source: SourceRow,
  item: ImportedItem,
  aiKey: UsableKey,
  attempt: number,
  settings: FetchSettings,
  now: Date,
  temporary: Finish,
  permanent: Finish,
): Promise<PreparedDraft | JobOutcome> {
  let video;
  let oembed;
  const timed = withDeadline(settings, TIKTOK_DEADLINE_MS);
  try {
    video = await resolveTikTokVideo(deps.fetcher, item.inputUrl, timed);
    oembed = await fetchTikTokOEmbed(deps.fetcher, video, timed);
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
  // Content goes to a model only where the registry allows it (spec §17.7), with the key of who is
  // importing, and not when the video is already in the catalogue: nobody would see what they paid for.
  const useAI = permissions.sendToAIAllowed && !(await publicByOthers(deps.db, video.canonicalUrl, item.ownerPrincipalId));
  if (useAI) {
    // Read again now that it is needed: removed or replaced while TikTok was answering, the old one is not used.
    const current = await lookupKey(deps.db, deps.aiKeysSecret, item.ownerPrincipalId);
    if (current.state !== "ok") return permanent(keyFailure(current.state));
    aiKey = current;
  }
  const once = askingOnce(deps, item.jobId, attempt, aiKey);
  let built;
  try {
    built = await buildTikTokDraft(video, oembed, useAI ? { extract: (caption, language) => once.ask((provider, key) => provider.extractCaption(key, caption, language)) } : null);
  } catch (err) {
    if (err instanceof NotAsked) return notAsked(err);
    return permanent({ code: "PARSE_ERROR", message: IMPORT_MESSAGES.parse, retryable: false });
  }
  if (built.aiFailure) await noteAIFailure(deps, "caption_ai_failed", built.aiFailure, aiKey);
  return {
    aiAsked: once.asked,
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
      // Read again: the row this worker took may be from before the AI was asked.
      const asked = await aiAlreadyAsked(deps.db, job.id);
      await failItem(deps.db, (job.payload as { itemId: string }).itemId, asked ? AI_ASKED_FAILURE : { code: "FETCH_TIMEOUT", message: IMPORT_MESSAGES.internal, retryable: true });
    },
  };
}
