import type { CaptionRecipeExtraction, ReviewNote } from "@boh/contracts";
import { type CaptionLanguage, checkedIngredientLine, hoursInText, LANGUAGE_NAMES_IT, localizeIngredientLine, numbersInText, parseRecipeCaption, unknownNumber } from "@boh/domain";
import { z } from "zod";
import type { AiFailure } from "../ai/provider.ts";
import type { CaptionAI } from "./caption-ai.ts";
import { buildDraft, type DraftContent, type DraftOrigin } from "./draft.ts";
import type { ExtractedRecipe } from "./jsonld.ts";
import { type AllowedHosts, normalizeHost, type SafeFetcher } from "./safe-fetch.ts";
import { storable } from "./text.ts";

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
  allowedHosts: AllowedHosts;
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

/**
 * The same settings, with one deadline for all the requests they are used for: each one reads the
 * time it has left. The job's lease (60 seconds) has to cover TikTok's requests and the AI's.
 */
export function withDeadline(settings: FetchSettings, totalMs: number, clock: () => number = Date.now): FetchSettings {
  const end = clock() + totalMs;
  return {
    ...settings,
    get timeoutMs() {
      return Math.max(1, Math.min(settings.timeoutMs, end - clock()));
    },
  };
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
    /** The embed's markup: its blockquote holds the caption too (the documented answer has no `title`). */
    html: z.string().max(100_000).optional(),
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
  // Clean before anything reads it, the AI included: a text we could not save would be paid for nothing.
  const parsed = OEmbed.safeParse(storable(json));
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

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'",
  agrave: "à", aacute: "á", egrave: "è", eacute: "é", igrave: "ì", iacute: "í", ograve: "ò", oacute: "ó", ugrave: "ù", uacute: "ú",
  Agrave: "À", Egrave: "È", Eacute: "É", Igrave: "Ì", Ograve: "Ò", Ugrave: "Ù", acirc: "â", icirc: "î", Acirc: "Â", Icirc: "Î",
  rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", hellip: "…", ndash: "–", mdash: "—", deg: "°", frac12: "½", frac14: "¼", frac34: "¾",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,7});/giu, (m, e: string) => {
    if (e.startsWith("#x") || e.startsWith("#X")) {
      const cp = Number.parseInt(e.slice(2), 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    if (e.startsWith("#")) {
      const cp = Number.parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The caption written inside the oEmbed `html` (TikTok's embed blockquote): the
 * text of its `<section>` without the author link before it and the «♬ sound» link
 * after it. Hashtag links keep their «#tag» text. Text only: the markup is never
 * stored or shown. null when the markup is not the expected blockquote.
 */
export function captionFromEmbedHtml(html: string | undefined): string | null {
  if (!html) return null;
  const section = /<section\b[^>]*>([\s\S]*?)<\/section>/iu.exec(html.slice(0, 50_000));
  if (!section) return null;
  let body = section[1]!.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/giu, " ");
  let authorDropped = false;
  body = body.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/giu, (whole, attrs: string, inner: string) => {
    const text = inner.replace(/<[^>]*>/g, "").trim();
    // The first link to a profile is the author's name, not part of the caption.
    if (!authorDropped && /\btitle\s*=\s*"@/iu.test(attrs) && text.startsWith("@")) {
      authorDropped = true;
      return " ";
    }
    if (text.startsWith("♬")) return " ";
    return inner;
  });
  // Cleaned once decoded: «&#xD83C;» alone is half an emoji, with its other half it is one.
  const text = storable(
    decodeEntities(
      body
        .replace(/<br\s*\/?>/giu, "\n")
        .replace(/<\/(?:p|div|li)>/giu, "\n")
        .replace(/<[^>]*>/g, ""),
    ),
  )
    .split("\n")
    .map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || null;
}

/**
 * The caption: oEmbed `title`, or the text of the embed when `title` is missing or
 * shorter (TikTok documents an answer without `title`, and a title may lose its
 * line breaks). With the same words, the one with more line breaks wins.
 */
export function pickCaption(title: string | undefined, html: string | undefined): string | null {
  const fromTitle = title?.trim() || null;
  const fromHtml = captionFromEmbedHtml(html);
  if (!fromHtml) return fromTitle;
  if (!fromTitle) return fromHtml;
  const letters = (t: string) => (t.match(/[\p{L}\p{N}]/gu) ?? []).length;
  const lines = (t: string) => t.split("\n").length;
  if (letters(fromHtml) > letters(fromTitle)) return fromHtml;
  if (letters(fromHtml) === letters(fromTitle) && lines(fromHtml) > lines(fromTitle)) return fromHtml;
  return fromTitle;
}

export const TIKTOK_ORIGIN: DraftOrigin = {
  methods: { title: "tiktok:caption", steps: "tiktok:caption", ingredients: "tiktok:caption+parseIngredientLine", times: "tiktok:caption" },
  missingIngredients:
    "Nella didascalia non abbiamo trovato un elenco di ingredienti. Se c'è, portalo nel modulo con «Copia negli ingredienti» sotto la didascalia; se la ricetta è spiegata solo nel video, guardalo dal link qui sopra e scrivili tu.",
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
  /** Set when the AI was asked and could not help: the draft is the one read by rules. */
  aiFailure: AiFailure | null;
  video: { url: string; authorName: string | null; authorUrl: string | null; caption: string | null; thumbnailUrl: string | null; extraction: "caption" | "ai" };
  oembed: Pick<OEmbed, "title" | "author_name" | "author_url" | "author_unique_id" | "embed_product_id">;
}

/**
 * When the AI step may help (if allowed): the heuristic found no real list in a
 * caption with substance, or the caption is not in Italian, to have it translated.
 */
export function captionNeedsAI(caption: string, ingredientCount: number, language: CaptionLanguage | null = null): boolean {
  const substance = caption.replace(/[#@][\p{L}\p{N}_.]+/gu, "").replace(/\s+/g, " ").trim();
  if (substance.length < 40) return false;
  return ingredientCount < 2 || (language !== null && language !== "it");
}

/** «La didascalia è in inglese…»: the review note when nobody translated it. */
export function untranslatedNote(language: CaptionLanguage | string, what: "didascalia" | "video"): ReviewNote {
  const name = LANGUAGE_NAMES_IT[language] ?? `un'altra lingua (${language})`;
  return {
    field: "ingredients",
    level: "warning",
    message:
      what === "didascalia"
        ? `La didascalia è in ${name}: abbiamo letto quantità e unità di misura, ma i nomi degli ingredienti sono rimasti come li ha scritti l'autore. Traducili in italiano, così li riconosciamo nel catalogo e nei costi; anche titolo e passaggi sono da tradurre.`
        : `Il video è in ${name}: le parole sentite sono rimaste in quella lingua. Traduci in italiano i nomi degli ingredienti, così li riconosciamo nel catalogo e nei costi, e controlla i passaggi.`,
  };
}

/** What the review says when the AI could not read the caption: what happened, and what to do (chiavi-ai.md §5). */
const AI_FAILURE_NOTES: Record<AiFailure, string> = {
  key_refused:
    "La tua chiave AI è stata rifiutata da Anthropic, quindi questa bozza viene solo dalle nostre regole. Sostituisci la chiave nelle impostazioni e importa di nuovo il video (questa bozza poi scartala), oppure correggila qui.",
  no_credit:
    "Il credito della tua chiave AI è finito, quindi questa bozza viene solo dalle nostre regole. Ricaricalo nella console di Anthropic e importa di nuovo il video (questa bozza poi scartala), oppure correggila qui.",
  rate_limited:
    "La tua chiave AI ha ricevuto troppe richieste in poco tempo, quindi questa bozza viene solo dalle nostre regole. Importa di nuovo il video tra qualche minuto (questa bozza poi scartala), oppure correggila qui.",
  unreachable:
    "L'AI non ha risposto in tempo, quindi questa bozza viene solo dalle nostre regole. Importa di nuovo il video più tardi (questa bozza poi scartala), oppure correggila qui.",
  declined: "L'AI non ha voluto leggere questa didascalia, quindi questa bozza viene solo dalle nostre regole: completala guardando il video.",
  invalid: "L'AI ha dato una risposta che non possiamo usare, quindi questa bozza viene solo dalle nostre regole: completala guardando il video.",
};

/**
 * The numbers check (import.md §5.3): a number the AI wrote must be in the caption. An invented dose
 * goes and its line stays, invented servings and times go, a passage is only pointed out.
 */
function withoutInventedNumbers(
  ai: CaptionRecipeExtraction,
  caption: string,
  language: CaptionLanguage | null,
  readMinutes: (number | null)[],
): { checked: CaptionRecipeExtraction; notes: ReviewNote[] } {
  const known = numbersInText(caption, language);
  const dropped: string[] = [];
  const ingredients = ai.ingredients.map((i) => {
    const c = checkedIngredientLine(i.text, known);
    if (c.dropped) dropped.push(c.line);
    return { ...i, text: c.line };
  });
  // «1.5 hours» is 90 minutes and «1 ora e 20» is 80: the hours have to be said as hours («3 uova»
  // are not three), the minutes left over have to be there, the sum does not.
  const total = ai.totalMinutes;
  const minutesKnown =
    total === null ||
    known.has(total) ||
    readMinutes.includes(total) ||
    [...hoursInText(caption, language)].some((h) => {
      const rest = total - Math.round(h * 60);
      return rest === 0 || (rest > 0 && rest < 60 && known.has(rest));
    });
  const servingsKnown = ai.servings === null || known.has(ai.servings);
  const steps = ai.steps.flatMap((step, i) => (unknownNumber(step.text, known) === null ? [] : [i + 1]));
  const notes: ReviewNote[] = [];
  if (dropped.length) {
    notes.push({ field: "ingredients", level: "warning", message: `Questa dose non è nel testo: controllala. L'abbiamo tolta da: ${dropped.join("; ")}.`.slice(0, 500) });
  }
  if (!servingsKnown) {
    notes.push({ field: "yield", level: "warning", message: "L'AI ha scritto per quante persone è la ricetta, ma nel testo non c'è: l'abbiamo tolto. Se lo sai, scrivilo tu." });
  }
  if (!minutesKnown) {
    notes.push({ field: "times", level: "warning", message: "L'AI ha scritto un tempo che non è nel testo: l'abbiamo tolto. Se lo sai, scrivilo tu." });
  }
  if (steps.length) {
    notes.push({
      field: "steps",
      level: "warning",
      message: steps.length === 1 ? `Nel passaggio ${steps[0]} c'è un numero che non è nel testo: controllalo.` : `Nei passaggi ${steps.join(", ")} ci sono numeri che non sono nel testo: controllali.`,
    });
  }
  return {
    checked: { ...ai, ingredients, servings: servingsKnown ? ai.servings : null, totalMinutes: minutesKnown ? total : null },
    notes,
  };
}

function fromAI(ai: CaptionRecipeExtraction, language: CaptionLanguage | null): Omit<ExtractedRecipe, "id" | "url" | "author" | "imageUrl" | "description"> {
  const lines: string[] = [];
  let section: string | null = null;
  for (const i of ai.ingredients) {
    if (i.section && i.section !== section) lines.push(`${i.section}:`);
    section = i.section;
    // Ounces and pounds are left to the app's exact conversion (and any English unit the model kept).
    const en = language === "it" ? i.text : localizeIngredientLine(i.text, "en");
    lines.push(language === "ro" ? localizeIngredientLine(en, "ro") : en);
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
 * Builds a normal M2 draft from the oEmbed answer. `ai` is bound to the key of who is
 * importing, and passed only where the source allows sending content to a model.
 */
export async function buildTikTokDraft(video: TikTokVideo, oembed: OEmbed, ai: CaptionAI | null): Promise<TikTokDraft> {
  const caption = pickCaption(oembed.title, oembed.html);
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
  const aiNotes: ReviewNote[] = [];
  let aiFailure: AiFailure | null = null;
  const foreign = parsed.language !== null && parsed.language !== "it" ? parsed.language : null;
  if (ai && caption && captionNeedsAI(caption, parsed.ingredientLines.filter((l) => !l.endsWith(":")).length, parsed.language)) {
    const answer = await ai.extract(caption, parsed.language);
    if (!answer.ok) {
      aiFailure = answer.reason;
      aiNotes.push({ field: "ingredients", level: "warning", message: AI_FAILURE_NOTES[answer.reason] });
    } else if (answer.extraction.isRecipe && answer.extraction.ingredients.length > 0) {
      const { checked, notes } = withoutInventedNumbers(answer.extraction, caption, parsed.language, [parsed.totalMinutes, parsed.prepMinutes, parsed.cookMinutes]);
      fields = { ...fromAI(checked, parsed.language), keywords: parsed.hashtags, title: checked.title ?? parsed.title };
      extraction = "ai";
      aiNotes.push({
        field: "ingredients",
        level: "warning",
        message: foreign
          ? `La didascalia è in ${LANGUAGE_NAMES_IT[foreign]}: un modello AI l'ha tradotta in italiano partendo solo dalla didascalia. Confronta ogni riga con la didascalia originale e con il video prima di salvare.`
          : "Ingredienti e passaggi sono stati riordinati da un modello AI partendo solo dalla didascalia: controllali uno per uno con il video prima di salvare.",
      });
      aiNotes.push(...notes);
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
  notes.push(...aiNotes);
  // Not Italian and nobody translated it: the names stay as written (decision of 20/12/2026).
  if (extraction !== "ai" && foreign && fields.ingredients.length > 0) notes.push(untranslatedNote(foreign, "didascalia"));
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
    aiFailure,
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
