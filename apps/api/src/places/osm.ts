import type { Coordinates, PlaceCandidate, ShopKind } from "@boh/contracts";
import { type AreaCell, recognizeChain } from "@boh/domain";
import { z } from "zod";
import { type SafeFetcher, SafeFetchError } from "../import/safe-fetch.ts";

/**
 * OpenStreetMap services for «Negozi vicini» (docs/sources.md, «OpenStreetMap»):
 * Overpass for the shops of an area, Nominatim for a typed place or CAP. Only the
 * API server calls them, through the safe HTTP client, never the browser.
 */

/** The shop kinds we ask for: supermarkets, and village «alimentari» (often the only shop). */
export const SHOP_KINDS: readonly ShopKind[] = ["supermarket", "convenience"];

/** Shops of one area cell, the farthest search radius plus the cell's half diagonal. */
export const OVERPASS_RADIUS_M = 5_000 + 800;

/** A shop as we keep it in the cache: tags already read, nothing personal. */
export interface OsmShop {
  osmId: string;
  name: string;
  brand: string | null;
  chain: string | null;
  kind: ShopKind;
  address: string | null;
  city: string | null;
  postalCode: string | null;
  lat: number;
  lon: number;
}

export class PlacesUnavailableError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`OpenStreetMap non disponibile: ${reason}`);
    this.reason = reason;
    this.name = "PlacesUnavailableError";
  }
}

// ---------------------------------------------------------------------------
// Overpass
// ---------------------------------------------------------------------------

/** Overpass QL for the shops around a point. `qt` sorts by area, which is cheaper than by id. */
export function overpassQuery(center: Coordinates, radiusM: number = OVERPASS_RADIUS_M): string {
  const kinds = SHOP_KINDS.join("|");
  return `[out:json][timeout:20];nwr["shop"~"^(${kinds})$"](around:${Math.round(radiusM)},${center.lat.toFixed(5)},${center.lon.toFixed(5)});out center tags qt;`;
}

const Point = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) });
const OverpassElement = z.object({
  type: z.enum(["node", "way", "relation"]),
  id: z.int().positive(),
  lat: z.number().nullish(),
  lon: z.number().nullish(),
  center: Point.nullish(),
  tags: z.record(z.string(), z.string()).nullish(),
});
const OverpassAnswer = z.object({
  elements: z.array(z.unknown()),
  remark: z.string().nullish(),
});

const clip = (v: string | undefined, max: number): string | null => {
  const t = v?.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

/** A postcode as tagged, if it looks like one (Italian CAP are five digits; other countries vary). */
const postcode = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t && /^[A-Za-z0-9 -]{3,10}$/.test(t) ? t : null;
};

/** One element of an Overpass answer, or null when it is not a shop we can show. */
export function mapOverpassElement(raw: unknown): OsmShop | null {
  const parsed = OverpassElement.safeParse(raw);
  if (!parsed.success) return null;
  const el = parsed.data;
  const tags = el.tags ?? {};
  const kind = SHOP_KINDS.find((k) => k === tags.shop);
  if (!kind) return null;
  const point = el.type === "node" && el.lat != null && el.lon != null ? { lat: el.lat, lon: el.lon } : el.center;
  if (!point || !Point.safeParse(point).success) return null;

  const brand = clip(tags.brand, 80);
  const chain = recognizeChain({ brand, brandWikidata: tags["brand:wikidata"], name: tags.name });
  const street = clip(tags["addr:street"] ?? tags["contact:street"] ?? tags["addr:place"], 120);
  const number = clip(tags["addr:housenumber"] ?? tags["contact:housenumber"], 20);
  const address = street ? (number ? `${street} ${number}` : street) : null;
  const named = clip(tags.name, 120) ?? brand ?? chain;
  // A shop with neither a name nor an address cannot be told apart from its neighbours.
  if (!named && !address) return null;
  return {
    osmId: `${el.type}/${el.id}`,
    name: named ?? (kind === "supermarket" ? "Supermercato" : "Alimentari"),
    brand: brand ?? chain,
    chain,
    kind,
    address,
    city: clip(tags["addr:city"] ?? tags["contact:city"], 80),
    postalCode: postcode(tags["addr:postcode"] ?? tags["contact:postcode"]),
    lat: Math.round(point.lat * 1e6) / 1e6,
    lon: Math.round(point.lon * 1e6) / 1e6,
  };
}

/**
 * The shops of an Overpass answer, each once. A `remark` with a runtime error or a
 * timeout means a partial answer: it is refused, so it never goes into the cache.
 */
export function parseOverpass(json: unknown): OsmShop[] {
  const answer = OverpassAnswer.safeParse(json);
  if (!answer.success) throw new PlacesUnavailableError("overpass_shape");
  if (answer.data.remark && /error|timed out|timeout/i.test(answer.data.remark)) throw new PlacesUnavailableError("overpass_remark");
  const seen = new Set<string>();
  const shops: OsmShop[] = [];
  for (const raw of answer.data.elements) {
    const shop = mapOverpassElement(raw);
    if (!shop || seen.has(shop.osmId)) continue;
    seen.add(shop.osmId);
    shops.push(shop);
  }
  return shops;
}

// ---------------------------------------------------------------------------
// Nominatim
// ---------------------------------------------------------------------------

/** How many places a typed search offers: the first and up to four «Intendevi…». */
export const MAX_PLACES = 5;

/** A five-digit CAP goes to the structured `postalcode` search; anything else is free text. */
export function nominatimUrl(base: string, text: string): URL {
  const url = new URL(base);
  const q = text.replace(/\s+/g, " ").trim();
  if (/^\d{5}$/.test(q)) url.searchParams.set("postalcode", q);
  else url.searchParams.set("q", q);
  url.searchParams.set("countrycodes", "it");
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", String(MAX_PLACES));
  url.searchParams.set("accept-language", "it");
  return url;
}

const NominatimPlace = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  name: z.string().nullish(),
  display_name: z.string().nullish(),
  address: z.record(z.string(), z.string()).nullish(),
});

/** «Roccaverano, Asti», «20121, Milano»: the place, its town, its province. */
export function placeLabel(p: z.infer<typeof NominatimPlace>): string | null {
  const a = p.address ?? {};
  const primary = (p.name?.trim() || p.display_name?.split(",")[0]?.trim()) ?? "";
  if (!primary) return null;
  const parts = [primary];
  const town = a.city ?? a.town ?? a.village ?? a.municipality ?? a.hamlet;
  for (const extra of [town, a.county]) {
    const t = extra?.trim();
    if (t && !parts.some((x) => x.toLowerCase() === t.toLowerCase())) parts.push(t);
  }
  return parts.join(", ").slice(0, 160);
}

/** Places of a Nominatim answer, best first, without two with the same label. */
export function parseNominatim(json: unknown): PlaceCandidate[] {
  if (!Array.isArray(json)) throw new PlacesUnavailableError("nominatim_shape");
  const out: PlaceCandidate[] = [];
  for (const raw of json) {
    const parsed = NominatimPlace.safeParse(raw);
    if (!parsed.success) continue;
    const label = placeLabel(parsed.data);
    if (!label || out.some((c) => c.label === label)) continue;
    out.push({ label, position: { lat: Math.round(parsed.data.lat * 1e6) / 1e6, lon: Math.round(parsed.data.lon * 1e6) / 1e6 } });
    if (out.length === MAX_PLACES) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

/**
 * Names the app and its public address so the services' operators can find us; no
 * personal data, no browser imitation (Nominatim refuses stock library agents).
 */
export const placesUserAgent = (appOrigin: string) => `BohFame/0.4 (+${appOrigin}; ricettario privato: cerca i negozi vicini su richiesta di chi lo usa)`;

/** Nominatim: an absolute maximum of one request per second for the whole app. */
export const NOMINATIM_MIN_INTERVAL_MS = 1_100;

export interface OsmClientOptions {
  fetcher: SafeFetcher;
  overpassUrls: readonly string[];
  nominatimUrl: string;
  /** Tests: a clock and a sleep that do not wait. */
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class OsmClient {
  private readonly fetcher: SafeFetcher;
  private readonly overpassUrls: readonly string[];
  private readonly nominatimBase: string;
  private readonly nowMs: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextNominatimAt = 0;

  constructor(options: OsmClientOptions) {
    this.fetcher = options.fetcher;
    this.overpassUrls = options.overpassUrls;
    this.nominatimBase = options.nominatimUrl;
    this.nowMs = options.nowMs ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Shops of an area cell; each endpoint in turn until one answers well. */
  async shopsAround(cell: AreaCell): Promise<OsmShop[]> {
    const query = overpassQuery(cell.center);
    let last = "overpass_none";
    for (const endpoint of this.overpassUrls) {
      const url = new URL(endpoint);
      url.searchParams.set("data", query);
      try {
        const res = await this.fetcher.fetch(url, {
          allowedHosts: [url.hostname],
          maxBytes: 4 * 1024 * 1024,
          timeoutMs: 25_000,
          idleTimeoutMs: 20_000,
          maxRedirects: 1,
          accept: "application/json",
        });
        if (res.status !== 200) {
          last = `overpass_http_${res.status}`;
          continue;
        }
        return parseOverpass(JSON.parse(res.body));
      } catch (err) {
        if (err instanceof SafeFetchError) last = `overpass_${err.reason}`;
        else if (err instanceof PlacesUnavailableError) last = err.reason;
        else if (err instanceof SyntaxError) last = "overpass_json";
        else throw err;
      }
    }
    throw new PlacesUnavailableError(last);
  }

  /** Places a typed text may mean, best first (Italy only). */
  async geocode(text: string): Promise<PlaceCandidate[]> {
    await this.nominatimSlot();
    const url = nominatimUrl(this.nominatimBase, text);
    try {
      const res = await this.fetcher.fetch(url, {
        allowedHosts: [url.hostname],
        maxBytes: 512 * 1024,
        timeoutMs: 10_000,
        maxRedirects: 1,
        accept: "application/json",
      });
      if (res.status !== 200) throw new PlacesUnavailableError(`nominatim_http_${res.status}`);
      return parseNominatim(JSON.parse(res.body));
    } catch (err) {
      if (err instanceof PlacesUnavailableError) throw err;
      if (err instanceof SafeFetchError) throw new PlacesUnavailableError(`nominatim_${err.reason}`);
      if (err instanceof SyntaxError) throw new PlacesUnavailableError("nominatim_json");
      throw err;
    }
  }

  /** Waits for the next free second: requests leave one at a time, however many people search. */
  private async nominatimSlot() {
    const now = this.nowMs();
    const at = Math.max(now, this.nextNominatimAt);
    this.nextNominatimAt = at + NOMINATIM_MIN_INTERVAL_MS;
    if (at > now) await this.sleep(at - now);
  }
}
