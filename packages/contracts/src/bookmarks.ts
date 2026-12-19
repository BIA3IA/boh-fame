import { z } from "zod";
import { Id, Limits, Timestamp } from "./primitives.ts";

/**
 * Bookmarks (docs/algoritmi/import.md §3.3): a link with its title and image, no ingredients
 * and no steps. The last resort of an import («Abbiamo trovato solo titolo e foto») and the
 * answer for sites we do not read («Questo sito non è ancora importabile»). Private to the
 * owner, in «Da completare» among their recipes; never in the catalog, suggestions or wheel.
 */
export const BookmarkLimits = {
  perPrincipal: 200,
} as const;

/**
 * Import outcomes a bookmark can be saved from: a page with only title and image, a site not in
 * the registry (UNSUPPORTED_SOURCE without a source), a source whose imports are suspended.
 */
export const BOOKMARKABLE_ERRORS = ["TITLE_ONLY", "UNSUPPORTED_SOURCE", "SOURCE_DISABLED"] as const;

export const RecipeBookmark = z.object({
  id: Id,
  /** The page, as read (title only) or as pasted (sites we do not read). Never fetched again. */
  url: z.string(),
  title: z.string(),
  /** The source's own address, never downloaded (AGENTS.md); null for sites we do not read. */
  imageUrl: z.string().nullable(),
  /** The registry's name of the source, or the site's host when it is not in the registry. */
  siteName: z.string(),
  createdAt: Timestamp,
});
export type RecipeBookmark = z.infer<typeof RecipeBookmark>;

export const RecipeBookmarkList = z.object({
  items: z.array(RecipeBookmark),
  /** How many one can keep (BookmarkLimits.perPrincipal). */
  limit: z.int().positive(),
});
export type RecipeBookmarkList = z.infer<typeof RecipeBookmarkList>;

/**
 * POST /recipe-bookmarks: «Salva come segnalibro» on a row of the import report. Link, image and
 * source come from the import item, never from the request; the title is the one found on the
 * page or the one written by the owner. Saving the same link again returns the bookmark it has.
 */
export const CreateBookmarkRequest = z
  .object({
    importItemId: Id,
    title: z.string().trim().min(1, "Scrivi un titolo").max(Limits.title),
  })
  .strict();
export type CreateBookmarkRequest = z.input<typeof CreateBookmarkRequest>;
