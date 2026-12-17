import type { CaptionRecipeExtraction, ReviewNote } from "@boh/contracts";
import { parseRecipeCaption } from "@boh/domain";
import { z } from "zod";
import type { CaptionAI } from "./caption-ai.ts";
import { buildDraft, type DraftContent, type DraftOrigin } from "./draft.ts";
import type { ExtractedRecipe } from "./jsonld.ts";
import { normalizeHost, type SafeFetcher } from "./safe-fetch.ts";

/**
 * TikTok source (docs/sources.md#tiktok). Only the public oEmbed endpoint is
 * read: caption, author and thumbnail link. Video, audio and thumbnail are never
 * downloaded, and no tiktok.com page is opened: short links are resolved from
 * their redirect alone.
 */

export const TIKTOK_ADAPTER_VERSION = "tiktok-oembed-1";
export const TIKTOK_SOURCE_KEY = "tiktok";
const OEMBED_ENDPOINT = "https://www.tiktok.com/oembed";
const VIDEO_HOSTS = new Set(["www.tiktok.com", "tiktok.com", "m.tiktok.com"]);
const SHORT_HOSTS = new Set(["vm.tiktok.com", "vt.tiktok.com"]);
const VIDEO_PATH = /^\/@([\w.-]{1,64})\/video\/(\d{6,30})\/?$/;
const SHORT_PATH = /^\/(?:t\/)?[\w-]{4,40}\/?$/;

export interface TikTokVideo {
  canonicalUrl: string;
  handle: string;
  videoId: string;
}

/** `https://www.tiktok.com/@user/video/123…` without query, fragment or tracking. */
export function parseTikTokVideoUrl(url: URL): TikTokVideo | null {
  if (url.protocol !== "https:" || !VIDEO_HOSTS.has(normalizeHost(url.hostname))) return null;
  const m = VIDEO_PATH.exec(url.pathname);
  if (!m) return null;
  return { canonicalUrl: `https://www.tiktok.com/@${m[1]}/video/${m[2]}`, handle: m[1]!, videoId: m[2]! };
}

export function isTikTokShortLink(url: URL): boolean {
  const host = normalizeHost(url.hostname);
  if (SHORT_HOSTS.has(host)) return SHORT_PATH.test(url.pathname);
  return host === "www.tiktok.com" && /^\/t\/[\w-]{4,40}\/?$/.test(url.pathname);
}

/** What the import box stores for a TikTok link: the canonical video URL, or the short link without query. */
export function normalizeTikTokInput(url: URL): string | null {
  const video = parseTikTokVideoUrl(url);
  if (video) return video.canonicalUrl;
  if (isTikTokShortLink(url)) return `https://${normalizeHost(url.hostname)}${url.pathname}`;
  return null;
}

export type TikTokFailure = "not_video" | "unavailable" | "blocked" | "busy" | "bad_answer";

export class TikTokError extends Error {
  readonly reason: TikTokFailure;
  readonly retryAfterSeconds: number | null;
  constructor(reason: TikTokFailure, retryAfterSeconds: number | null = null) {
    super(reason);
    this.name = "TikTokError";
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface FetchSettings {
  allowedHosts: readonly string[];
  maxBytes: number;
  timeoutMs: number;
}

function statusFailure(status: number, retryAfter: number | null): TikTokError | null {
  if (status === 401 || status === 403) return new TikTokError("blocked");
  if (status === 429 || status >= 500) return new TikTokError("busy", retryAfter);
  if (status < 200 || status >= 400) return new TikTokError("unavailable");
  return null;
}

/** Follows short-link redirects one hop at a time (each target re-validated), without reading any page. */
export async function resolveTikTokVideo(fetcher: SafeFetcher, input: string, settings: FetchSettings): Promise<TikTokVideo> {
  let url = new URL(input);
  for (let hop = 0; hop <= 3; hop++) {
    const video = parseTikTokVideoUrl(url);
    if (video) return video;
    if (!isTikTokShortLink(url) || hop === 3) throw new TikTokError("not_video");
    const res = await fetcher.fetch(url, { ...settings, maxRedirects: 0, followRedirects: false });
    if (res.location) {
      url = new URL(res.location);
      continue;
    }
    throw statusFailure(res.status, res.retryAfterSeconds) ?? new TikTokError("not_video");
  }
  throw new TikTokError("not_video");
}

/** oEmbed answer (oembed.com). TikTok documents few fields, so every one is optional. */
const OEmbed = z
  .object({
    type: z.string().optional(),
    title: z.string().max(10_000).optional(),
    author_name: z.string().max(200).optional(),
    author_url: z.string().max(500).optional(),
    author_unique_id: z.string().max(100).optional(),
    thumbnail_url: z.string().max(2_000).optional(),
    embed_product_id: z.string().max(40).optional(),
    provider_name: z.string().optional(),
  })
  .loose();
export type OEmbed = z.infer<typeof OEmbed>;

export async function fetchTikTokOEmbed(fetcher: SafeFetcher, video: TikTokVideo, settings: FetchSettings): Promise<OEmbed> {
  const url = new URL(OEMBED_ENDPOINT);
  url.searchParams.set("url", video.canonicalUrl);
  const res = await fetcher.fetch(url, { ...settings, maxRedirects: 0, followRedirects: false });
  const failure = statusFailure(res.status, res.retryAfterSeconds);
  if (failure) throw failure;
  if (res.location || res.status !== 200) throw new TikTokError("unavailable");
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new TikTokError("bad_answer");
  }
  const parsed = OEmbed.safeParse(json);
  if (!parsed.success) throw new TikTokError("bad_answer");
  return parsed.data;
}

const httpsOrNull = (raw: string | undefined, hosts?: (h: string) => boolean): string | null => {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && (!hosts || hosts(normalizeHost(u.hostname))) ? u.href : null;
  } catch {
    return null;
  }
};

const minutesIso = (m: number | null) => (m === null ? null : `PT${m}M`);

export const TIKTOK_ORIGIN: DraftOrigin = {
  methods: { title: "tiktok:caption", steps: "tiktok:caption", ingredients: "tiktok:caption+parseIngredientLine", times: "tiktok:caption" },
  missingIngredients:
    "La didascalia del video non contiene gli ingredienti: probabilmente la ricetta è spiegata solo nel video. Guardalo dal link qui sopra e scrivili tu.",
  missingSteps: "La didascalia non contiene il procedimento: seguilo nel video o scrivilo tu.",
  missingTimes: "La didascalia non indica i tempi: se li sai, scrivili tu (senza totale la ricetta non passa i filtri sul tempo).",
  difficultyNote: false,
};

const AI_ORIGIN: DraftOrigin = {
  ...TIKTOK_ORIGIN,
  methods: { title: "tiktok:caption+ai", steps: "tiktok:caption+ai", ingredients: "tiktok:caption+ai+parseIngredientLine", times: "tiktok:caption+ai" },
};

export interface TikTokDraft {
  draft: DraftContent;
  author: string;
  extraction: "caption" | "ai";
  video: { url: string; authorName: string | null; authorUrl: string | null; caption: string | null; thumbnailUrl: string | null; extraction: "caption" | "ai" };
  oembed: Pick<OEmbed, "title" | "author_name" | "author_url" | "author_unique_id" | "embed_product_id">;
}

/** When the heuristic finds no real list but the caption has substance, the AI step may help (if allowed). */
export function captionNeedsAI(caption: string, ingredientCount: number): boolean {
  const substance = caption.replace(/[#@][\p{L}\p{N}_.]+/gu, "").replace(/\s+/g, " ").trim();
  return ingredientCount < 2 && substance.length >= 40;
}

function fromAI(ai: CaptionRecipeExtraction): Omit<ExtractedRecipe, "id" | "url" | "author" | "imageUrl" | "description"> {
  const lines: string[] = [];
  let section: string | null = null;
  for (const i of ai.ingredients) {
    if (i.section && i.section !== section) lines.push(`${i.section}:`);
    section = i.section;
    lines.push(i.text);
  }
  return {
    title: ai.title,
    yieldCandidates: ai.servings ? [`${ai.servings} persone`] : [],
    prepTime: null,
    cookTime: null,
    totalTime: minutesIso(ai.totalMinutes),
    ingredients: lines,
    steps: ai.steps.map((s) => ({ section: s.section, text: s.text })),
    categories: [],
    cuisines: [],
    keywords: [],
    diets: [],
  };
}

/**
 * Builds a normal M2 draft from the oEmbed answer. `ai` is passed only when the
 * deploy has a key AND the source allows sending content to a model.
 */
export async function buildTikTokDraft(video: TikTokVideo, oembed: OEmbed, ai: CaptionAI | null): Promise<TikTokDraft> {
  const caption = oembed.title?.trim() || null;
  const handle = (oembed.author_unique_id || video.handle).replace(/^@/, "");
  const author = `@${handle}`.slice(0, 160);
  const parsed = parseRecipeCaption(caption);

  let fields: Omit<ExtractedRecipe, "id" | "url" | "author" | "imageUrl" | "description"> = {
    title: parsed.title,
    yieldCandidates: parsed.yieldRaw ? [parsed.yieldRaw] : [],
    prepTime: minutesIso(parsed.prepMinutes),
    cookTime: minutesIso(parsed.cookMinutes),
    totalTime: minutesIso(parsed.totalMinutes),
    ingredients: parsed.ingredientLines,
    steps: parsed.steps,
    categories: [],
    cuisines: [],
    keywords: parsed.hashtags,
    diets: [],
  };
  let extraction: "caption" | "ai" = "caption";
  let aiNote: ReviewNote | null = null;
  if (ai && caption && captionNeedsAI(caption, parsed.ingredientLines.filter((l) => !l.endsWith(":")).length)) {
    const result = await ai.extract(caption);
    if (result?.isRecipe && result.ingredients.length > 0) {
      fields = { ...fromAI(result), keywords: parsed.hashtags, title: result.title ?? parsed.title };
      extraction = "ai";
      aiNote = {
        field: "ingredients",
        level: "warning",
        message: "Ingredienti e passaggi sono stati riordinati da un modello AI partendo solo dalla didascalia: controllali uno per uno con il video prima di salvare.",
      };
    }
  }

  const fallbackTitle = `Ricetta di ${author}`;
  const draft = buildDraft(
    { id: video.videoId, url: video.canonicalUrl, author, imageUrl: null, description: null, ...fields, title: fields.title ?? fallbackTitle },
    extraction === "ai" ? AI_ORIGIN : TIKTOK_ORIGIN,
  );
  const notes: ReviewNote[] = [
    {
      field: "ingredients",
      level: "info",
      message: caption
        ? "Ricetta letta dalla didascalia del video: confrontala con il video, che resta sempre a un clic."
        : "TikTok non ci ha dato la didascalia di questo video: guarda il video e scrivi tu la ricetta.",
    },
  ];
  if (aiNote) notes.push(aiNote);
  if (!fields.title) notes.push({ field: "title", level: "warning", message: `Il titolo «${fallbackTitle}» è provvisorio: dagli un nome tuo.` });
  // The heuristic said "nel video": say it plainly, on top of the generic "no ingredients" note.
  if (parsed.recipeInVideo && draft.recipe.ingredients.length === 0) {
    notes.push({ field: "steps", level: "info", message: "La didascalia rimanda al video per la ricetta: il link resta qui sopra mentre la scrivi." });
  }
  draft.notes = [...notes, ...draft.notes.filter((n) => n.field !== "title" || fields.title)];

  return {
    draft,
    author,
    extraction,
    video: {
      url: video.canonicalUrl,
      authorName: oembed.author_name?.slice(0, 200) ?? null,
      authorUrl: httpsOrNull(oembed.author_url, (h) => VIDEO_HOSTS.has(h)) ?? `https://www.tiktok.com/@${handle}`,
      caption,
      // Shown on the review screen only, from TikTok's CDN; never stored in the recipe (it expires) nor downloaded.
      thumbnailUrl: httpsOrNull(oembed.thumbnail_url),
      extraction,
    },
    oembed: {
      title: caption ?? undefined,
      author_name: oembed.author_name,
      author_url: oembed.author_url,
      author_unique_id: oembed.author_unique_id,
      embed_product_id: oembed.embed_product_id,
    },
  };
}
