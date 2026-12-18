import { createHash } from "node:crypto";
import { type NearbyResult, NearbySearch, type NearbyStore, OSM_ATTRIBUTION, type PlaceCandidate } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { areaCell, distanceMeters, type LatLon } from "@boh/domain";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { AppError } from "../http/errors.ts";
import { RateLimiter } from "../security/rate-limit.ts";
import { type OsmClient, type OsmShop, PlacesUnavailableError } from "./osm.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long answers are reused: shops change slowly, places almost never (docs/sources.md). */
export const PLACE_CACHE_TTL = {
  overpassDays: 7,
  nominatimDays: 30,
  /** A place that was not found: a day, so a typo is not asked again and again, nor kept for long. */
  nominatimEmptyDays: 1,
} as const;

/** Nearest first; the rest is counted as «truncated». */
export const MAX_NEARBY_STORES = 40;

/** Private stores of one person, manual or found nearby (the same cap as manual stores). */
export const MAX_PRIVATE_STORES = 50;

/**
 * Requests that leave for OpenStreetMap, for the whole app (the services' fair-use
 * rules: few requests, no bulk). Cache hits do not count.
 */
export const UPSTREAM_BUDGET = {
  overpass: { name: "osm-overpass", limit: 60, windowMs: 60 * 60_000 },
  nominatim: { name: "osm-nominatim", limit: 120, windowMs: 60 * 60_000 },
} as const;

type SearchInput = z.output<typeof NearbySearch>;

const unavailable = () =>
  new AppError(503, "DEPENDENCY_UNAVAILABLE", "La ricerca dei negozi vicini ora non risponde. Riprova tra qualche minuto, oppure aggiungi il negozio a mano.", {
    retryable: true,
  });

/** Words typed for a place, as one cache key: case, accents of spacing and punctuation do not matter. */
export function placeKey(text: string): string {
  const normal = text.normalize("NFC").toLowerCase().replace(/[\s,;.]+/g, " ").trim();
  return `nominatim:v1:${createHash("sha256").update(normal).digest("hex")}`;
}

export const shopsKey = (cellKey: string) => `overpass:v1:${cellKey}`;

interface CacheRow<T> {
  payload: T;
  fetchedAt: Date;
  fresh: boolean;
}

export class PlacesService {
  private readonly db: Database;
  private readonly client: OsmClient;
  private readonly now: () => Date;
  private readonly budget = new RateLimiter(16);
  /** One request per key at a time: two people searching the same area wait for the same answer. */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(options: { db: Database; client: OsmClient; now?: () => Date }) {
    this.db = options.db;
    this.client = options.client;
    this.now = options.now ?? (() => new Date());
  }

  async search(input: SearchInput, principalId: string): Promise<NearbyResult> {
    let center: LatLon;
    let origin: NearbyResult["origin"];
    let alternatives: PlaceCandidate[] = [];
    if (input.place !== null) {
      const places = await this.places(input.place);
      const [best, ...rest] = places;
      if (!best) {
        throw new AppError(422, "VALIDATION_FAILED", "Non troviamo questo posto. Prova con il nome del comune o con il CAP.", {
          fieldErrors: { place: ["Posto non trovato"] },
        });
      }
      center = best.position;
      origin = { kind: "place", label: best.label };
      alternatives = rest;
    } else {
      // The person's position: used for the distances of this answer, never stored or logged.
      center = input.position!;
      origin = input.label ? { kind: "place", label: input.label } : { kind: "position", label: null };
    }

    const cell = areaCell(center);
    const shops = await this.shops(cell);
    const radiusM = input.radiusKm * 1000;
    const near = shops.payload
      .map((shop) => ({ shop, distance: distanceMeters(center, shop) }))
      .filter((x) => x.distance <= radiusM)
      .sort((a, b) => a.distance - b.distance || a.shop.name.localeCompare(b.shop.name, "it") || a.shop.osmId.localeCompare(b.shop.osmId));
    const shown = near.slice(0, MAX_NEARBY_STORES);
    const mine = await this.myContexts(shown.map((x) => x.shop.osmId), principalId);

    return {
      origin,
      alternatives,
      radiusKm: input.radiusKm,
      items: shown.map(
        ({ shop, distance }): NearbyStore => ({
          osmId: shop.osmId,
          name: shop.name,
          brand: shop.brand,
          chain: shop.chain,
          kind: shop.kind,
          address: shop.address,
          city: shop.city,
          postalCode: shop.postalCode,
          distanceMeters: distance,
          contextId: mine.get(shop.osmId) ?? null,
        }),
      ),
      truncated: near.length > shown.length,
      dataFetchedAt: shops.fetchedAt.toISOString(),
      attribution: { ...OSM_ATTRIBUTION },
    };
  }

  /**
   * Makes a nearby shop one of the caller's stores: one public store row per OSM shop
   * (the place is public data), and a private sales context per person, whose prices
   * are theirs. Choosing it again finds the same context.
   */
  async choose(osmId: string, principalId: string): Promise<{ contextId: string; created: boolean }> {
    const shop = await this.cachedShop(osmId);
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`osm-store:${osmId}`}))`);
      let storeId: string;
      if (shop) {
        storeId = await this.upsertStore(tx, shop);
      } else {
        // No longer in any cached answer, but somebody chose it before: the store row is enough.
        const [row] = await tx.select({ id: s.stores.id }).from(s.stores).where(eq(s.stores.osmId, osmId));
        if (!row) throw new AppError(404, "NOT_FOUND", "Questo negozio non è più nell'elenco: cerca di nuovo i negozi vicini.");
        storeId = row.id;
      }

      // The same lock as manual stores: the cap is checked once per person at a time.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stores:${principalId}`}))`);
      const [existing] = await tx
        .select({ id: s.salesContexts.id })
        .from(s.salesContexts)
        .where(and(eq(s.salesContexts.ownerPrincipalId, principalId), eq(s.salesContexts.storeId, storeId)));
      if (existing) return { contextId: existing.id, created: false };

      const [{ n } = { n: 0 }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.salesContexts)
        .where(and(eq(s.salesContexts.ownerPrincipalId, principalId), eq(s.salesContexts.scope, "private")));
      if (n >= MAX_PRIVATE_STORES) {
        throw new AppError(409, "LIMIT_REACHED", `Hai già ${MAX_PRIVATE_STORES} negozi tuoi: non possiamo aggiungerne altri.`);
      }
      const [manual] = await tx.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, "manual"));
      if (!manual) throw new Error("Registro fonti mancante: esegui il seed");
      const [ctx] = await tx
        .insert(s.salesContexts)
        .values({
          // Prices here are the person's own: no chain source is active (docs/sources.md).
          providerId: manual.id,
          storeId,
          channel: "physical",
          fulfillment: "in_store",
          scope: "private",
          ownerPrincipalId: principalId,
          dataMode: "manual",
        })
        .returning({ id: s.salesContexts.id });
      return { contextId: ctx!.id, created: true };
    });
  }

  // -------------------------------------------------------------------------

  private async upsertStore(tx: Tx, shop: OsmShop): Promise<string> {
    const retailerName = shop.chain ?? shop.brand;
    let retailerId: string | null = null;
    if (retailerName) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`retailer:${retailerName}`}))`);
      const [r] = await tx.select({ id: s.retailers.id }).from(s.retailers).where(eq(s.retailers.name, retailerName)).limit(1);
      retailerId = r?.id ?? (await tx.insert(s.retailers).values({ name: retailerName }).returning({ id: s.retailers.id }))[0]!.id;
    }
    const values = { name: shop.name, address: shop.address, city: shop.city, postalCode: shop.postalCode, retailerId };
    const [row] = await tx
      .insert(s.stores)
      .values({ ...values, osmId: shop.osmId })
      .onConflictDoUpdate({ target: s.stores.osmId, targetWhere: isNotNull(s.stores.osmId), set: { ...values, updatedAt: this.now() } })
      .returning({ id: s.stores.id });
    return row!.id;
  }

  /** The caller's own contexts for these shops, by OSM id. */
  private async myContexts(osmIds: string[], principalId: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (osmIds.length === 0) return out;
    const rows = await this.db
      .select({ osmId: s.stores.osmId, contextId: s.salesContexts.id })
      .from(s.salesContexts)
      .innerJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
      .where(and(eq(s.salesContexts.ownerPrincipalId, principalId), inArray(s.stores.osmId, osmIds)));
    for (const r of rows) if (r.osmId) out.set(r.osmId, r.contextId);
    return out;
  }

  /** The freshest cached copy of one shop, from any area that listed it. */
  private async cachedShop(osmId: string): Promise<OsmShop | null> {
    const rows = await this.db
      .select({ payload: s.placeCache.payload })
      .from(s.placeCache)
      .where(and(eq(s.placeCache.kind, "overpass"), sql`${s.placeCache.payload} @> ${JSON.stringify([{ osmId }])}::jsonb`))
      .orderBy(desc(s.placeCache.fetchedAt))
      .limit(1);
    const shops = rows[0]?.payload as OsmShop[] | undefined;
    return shops?.find((x) => x.osmId === osmId) ?? null;
  }

  private places(text: string): Promise<PlaceCandidate[]> {
    return this.cached(
      placeKey(text),
      "nominatim",
      (found) => (found.length ? PLACE_CACHE_TTL.nominatimDays : PLACE_CACHE_TTL.nominatimEmptyDays),
      UPSTREAM_BUDGET.nominatim,
      () => this.client.geocode(text),
    ).then((r) => r.payload);
  }

  private shops(cell: ReturnType<typeof areaCell>): Promise<CacheRow<OsmShop[]>> {
    return this.cached(shopsKey(cell.key), "overpass", () => PLACE_CACHE_TTL.overpassDays, UPSTREAM_BUDGET.overpass, () => this.client.shopsAround(cell));
  }

  /**
   * Cache first. A fresh row is used as is; otherwise one request goes out, and if it
   * fails an expired row is still better than nothing (it says when it was read).
   */
  private async cached<T>(
    key: string,
    kind: "overpass" | "nominatim",
    ttlDays: (payload: T) => number,
    budget: (typeof UPSTREAM_BUDGET)[keyof typeof UPSTREAM_BUDGET],
    fetch: () => Promise<T>,
  ): Promise<CacheRow<T>> {
    const now = this.now();
    const [row] = await this.db.select().from(s.placeCache).where(eq(s.placeCache.key, key));
    if (row && row.expiresAt > now) return { payload: row.payload as T, fetchedAt: row.fetchedAt, fresh: true };

    const pending = this.inFlight.get(key) as Promise<CacheRow<T>> | undefined;
    if (pending) return pending;
    const work = (async (): Promise<CacheRow<T>> => {
      try {
        if (!this.budget.hit(budget, "global", now.getTime()).ok) throw new PlacesUnavailableError("budget");
        const payload = await fetch();
        const fetchedAt = this.now();
        const expiresAt = new Date(fetchedAt.getTime() + ttlDays(payload) * DAY_MS);
        await this.db
          .insert(s.placeCache)
          .values({ key, kind, payload, fetchedAt, expiresAt })
          .onConflictDoUpdate({ target: s.placeCache.key, set: { payload, fetchedAt, expiresAt } });
        return { payload, fetchedAt, fresh: true };
      } catch (err) {
        if (!(err instanceof PlacesUnavailableError)) throw err;
        if (row) return { payload: row.payload as T, fetchedAt: row.fetchedAt, fresh: false };
        throw unavailable();
      }
    })();
    this.inFlight.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(key);
    }
  }
}
