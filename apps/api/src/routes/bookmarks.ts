import { BOOKMARKABLE_ERRORS, BookmarkLimits, CreateBookmarkRequest, type RecipeBookmark, type RecipeBookmarkList } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { requireAccount } from "../security/session.ts";

/**
 * Bookmarks (docs/algoritmi/import.md §3.3): a link with its title and image, saved from a row of
 * the import report. Private to the owner: every query filters by the session principal, and a
 * foreign or malformed id answers 404. Nothing here fetches a page: link and image come from
 * what the import already read (or, for sites we do not read, from the link as pasted).
 */

const columns = {
  id: s.recipeBookmarks.id,
  url: s.recipeBookmarks.url,
  title: s.recipeBookmarks.title,
  imageUrl: s.recipeBookmarks.imageUrl,
  sourceName: s.recipeSources.name,
  createdAt: s.recipeBookmarks.createdAt,
};
type Row = { id: string; url: string; title: string; imageUrl: string | null; sourceName: string | null; createdAt: Date };

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

const toBookmark = (r: Row): RecipeBookmark => ({
  id: r.id,
  url: r.url,
  title: r.title,
  imageUrl: r.imageUrl,
  siteName: r.sourceName ?? siteOf(r.url),
  createdAt: r.createdAt.toISOString(),
});

async function loadBookmark(db: Database, id: string, principalId: string): Promise<RecipeBookmark | null> {
  const [row] = await db
    .select(columns)
    .from(s.recipeBookmarks)
    .leftJoin(s.recipeSources, eq(s.recipeSources.id, s.recipeBookmarks.sourceId))
    .where(and(eq(s.recipeBookmarks.id, id), eq(s.recipeBookmarks.ownerPrincipalId, principalId)));
  return row ? toBookmark(row) : null;
}

const notBookmarkable = () => new AppError(422, "VALIDATION_FAILED", "Questo link non si salva come segnalibro: aprilo dal resoconto dell'importazione.");

export const bookmarkRoutes = new Hono<AppEnv>()
  .get("/recipe-bookmarks", async (c) => {
    const session = requireAccount(c);
    const { db } = c.get("deps");
    const rows = await db
      .select(columns)
      .from(s.recipeBookmarks)
      .leftJoin(s.recipeSources, eq(s.recipeSources.id, s.recipeBookmarks.sourceId))
      .where(eq(s.recipeBookmarks.ownerPrincipalId, session.principalId))
      .orderBy(desc(s.recipeBookmarks.createdAt), desc(s.recipeBookmarks.id));
    const body: RecipeBookmarkList = { items: rows.map(toBookmark), limit: BookmarkLimits.perPrincipal };
    c.header("Cache-Control", "private, no-store");
    return c.json(body);
  })
  .post("/recipe-bookmarks", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, CreateBookmarkRequest);
    const { db } = c.get("deps");
    const result = await db.transaction(async (tx) => {
      // One at a time per person: the limit and «one per link» hold under concurrency.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`bookmarks:${session.principalId}`}))`);
      // The draft first, then its row, as «Non la voglio» does: of the two, the second sees the first.
      await tx
        .select({ id: s.recipeDrafts.id })
        .from(s.recipeDrafts)
        .where(and(eq(s.recipeDrafts.importItemId, body.importItemId), eq(s.recipeDrafts.ownerPrincipalId, session.principalId)))
        .for("update");
      const [item] = await tx
        .select({
          id: s.importItems.id,
          status: s.importItems.status,
          errorCode: s.importItems.errorCode,
          inputUrl: s.importItems.inputUrl,
          sourceId: s.importItems.sourceId,
          draftId: s.importItems.draftId,
        })
        .from(s.importItems)
        .where(and(eq(s.importItems.id, body.importItemId), eq(s.importItems.ownerPrincipalId, session.principalId)));
      if (!item) throw notFound();
      // Only rows that offer it (§4.2): title only, a site we do not read, a source suspended.
      // A TikTok link that is not a video is UNSUPPORTED_SOURCE with a source: not one of them.
      const code = item.errorCode as (typeof BOOKMARKABLE_ERRORS)[number] | null;
      if (item.status !== "failed" || !code || !BOOKMARKABLE_ERRORS.includes(code) || (code === "UNSUPPORTED_SOURCE" && item.sourceId)) throw notBookmarkable();

      // Title only: the page's canonical address and image, as read. The draft may be gone
      // (retention): then the link as pasted, without an image.
      const [draft] =
        code === "TITLE_ONLY" && item.draftId
          ? await tx
              .select({ id: s.recipeDrafts.id, url: s.recipeDrafts.canonicalUrl, imageUrl: s.recipeDrafts.imageUrl, status: s.recipeDrafts.status })
              .from(s.recipeDrafts)
              .where(and(eq(s.recipeDrafts.id, item.draftId), eq(s.recipeDrafts.ownerPrincipalId, session.principalId)))
          : [];
      const url = draft?.url ?? item.inputUrl;

      const [existing] = await tx
        .select({ id: s.recipeBookmarks.id })
        .from(s.recipeBookmarks)
        .where(and(eq(s.recipeBookmarks.ownerPrincipalId, session.principalId), eq(s.recipeBookmarks.url, url)));
      if (existing) return { id: existing.id, created: false };

      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.recipeBookmarks)
        .where(eq(s.recipeBookmarks.ownerPrincipalId, session.principalId));
      if (n >= BookmarkLimits.perPrincipal) {
        throw new AppError(409, "LIMIT_REACHED", `Hai già ${BookmarkLimits.perPrincipal} segnalibri: completane o togline qualcuno per salvarne altri.`);
      }
      const [inserted] = await tx
        .insert(s.recipeBookmarks)
        .values({
          ownerPrincipalId: session.principalId,
          sourceId: item.sourceId,
          importItemId: item.id,
          url,
          title: body.title,
          imageUrl: draft?.imageUrl ?? null,
        })
        .returning({ id: s.recipeBookmarks.id });
      // The draft only carried title and image for this: it is done.
      if (draft?.status === "ready") {
        await tx.update(s.recipeDrafts).set({ status: "discarded", updatedAt: sql`now()` }).where(eq(s.recipeDrafts.id, draft.id));
      }
      return { id: inserted!.id, created: true };
    });
    return c.json((await loadBookmark(db, result.id, session.principalId))!, result.created ? 201 : 200);
  })
  .get("/recipe-bookmarks/:id", async (c) => {
    const session = requireAccount(c);
    const bookmark = await loadBookmark(c.get("deps").db, uuidParam(c, "id"), session.principalId);
    if (!bookmark) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(bookmark);
  })
  .delete("/recipe-bookmarks/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const deleted = await c
      .get("deps")
      .db.delete(s.recipeBookmarks)
      .where(and(eq(s.recipeBookmarks.id, id), eq(s.recipeBookmarks.ownerPrincipalId, session.principalId)))
      .returning({ id: s.recipeBookmarks.id });
    if (deleted.length === 0) throw notFound();
    return c.body(null, 204);
  });
