import { createHash } from "node:crypto";
import { type NearbyResult, NearbySearch, type NearbyStore, OSM_ATTRIBUTION, type PlaceCandidate } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { areaCell, distanceMeters, type LatLon } from "@boh/domain";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { AppError } from "../http/errors.ts";
import { assertRoomForPrivateStore, lockPrivateStores } from "../pricing/private-stores.ts";
import { pricePayable, productIsFood, READABLE_PROVIDER_STATUSES } from "../pricing/visibility.ts";
import { RateLimiter } from "../security/rate-limit.ts";
import { type Geocoded, OVERPASS_QUERY_VERSION, type OsmClient, type OsmShop, PlacesUnavailableError } from "./osm.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long answers are reused: shops change slowly, places almost never (docs/sources.md). */
export const PLACE_CACHE_TTL = {
  overpassDays: 7,
  nominatimDays: 30,
  /** A place that was not found: a day, so a typo is not asked again and again, nor kept for long. */
  nominatimEmptyDays: 1,
} as const;

/** A typed street or house: kept in this process's memory only, for a day, and at most this many. */
export const PRECISE_MEMORY = { days: 1, max: 500 } as const;

/** Nearest first; the rest is counted as «truncated». */
export const MAX_NEARBY_STORES = 40;

/**
 * Requests that leave for OpenStreetMap, for the whole app (the services' fair-use
 * rules: few requests, no bulk). Cache hits do not count.
 */
export const UPSTREAM_BUDGET = {
  overpass: { name: "osm-overpass", limit: 60, windowMs: 60 * 60_000 },
  nominatim: { name: "osm-nominatim", limit: 120, windowMs: 60 * 60_000 },
};
export type UpstreamBudget = typeof UPSTREAM_BUDGET;
type Budget = UpstreamBudget[keyof UpstreamBudget];

type SearchInput = z.output<typeof NearbySearch>;

const unavailable = () =>
  new AppError(503, "DEPENDENCY_UNAVAILABLE", "La ricerca dei negozi vicini ora non risponde. Riprova tra qualche minuto, oppure aggiungi il negozio a mano.", {
    retryable: true,
  });

/** Words typed for a place, as one cache key: case, spacing and commas or full stops do not matter. */
export function placeKey(text: string): string {
  const normal = text.normalize("NFC").toLowerCase().replace(/[\s,;.]+/g, " ").trim();
  return `nominatim:v2:${createHash("sha256").update(normal).digest("hex")}`;
}

export const shopsKey = (cellKey: string) => `overpass:${OVERPASS_QUERY_VERSION}:${cellKey}`;

interface CacheRow<T> {
  payload: T;
  fetchedAt: Date;
  fresh: boolean;
}

interface CachePolicy<T> {
  days: (payload: T) => number;
  /** False: the answer may say where somebody lives, so it stays in memory only. */
  persist: (payload: T) => boolean;
}

/**
 * When an answer was read, to the day: the cache says what an area holds, not when
 * somebody looked at it (docs/decisions.md, «Negozi vicini»).
 */
const dayOf = (d: Date) => new Date(Math.floor(d.getTime() / DAY_MS) * DAY_MS);

export class PlacesService {
  private readonly db: Database;
  private readonly client: OsmClient;
  private readonly now: () => Date;
  private readonly budget = new RateLimiter(16);
  private readonly budgets: UpstreamBudget;
  /** One lookup per key at a time: two people searching the same area wait for the same answer. */
  private readonly inFlight = new Map<string, Promise<unknown>>();
  /** Typed streets and houses (PRECISE_MEMORY), oldest first. */
  private readonly memory = new Map<string, { payload: unknown; fetchedAt: Date; expiresAt: Date }>();

  constructor(options: { db: Database; client: OsmClient; now?: () => Date; budget?: UpstreamBudget }) {
    this.db = options.db;
    this.client = options.client;
    this.now = options.now ?? (() => new Date());
    this.budgets = options.budget ?? UPSTREAM_BUDGET;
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
    const [mine, priced] = await Promise.all([this.myContexts(shown.map((x) => x.shop.osmId), principalId), this.pricedChains()]);
    await this.fillPositions(shown.flatMap((x) => (mine.has(x.shop.osmId) ? [x.shop] : [])));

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
          hasPrices: shop.chain !== null && priced.has(shop.chain),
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

      // The same lock and cap as manual stores; under the lock, choosing twice at once makes one context.
      await lockPrivateStores(tx, principalId);
      const [existing] = await tx
        .select({ id: s.salesContexts.id })
        .from(s.salesContexts)
        .where(and(eq(s.salesContexts.ownerPrincipalId, principalId), eq(s.salesContexts.storeId, storeId)));
      if (existing) return { contextId: existing.id, created: false };
      await assertRoomForPrivateStore(tx, principalId);
      const [manual] = await tx.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, "manual"));
      if (!manual) throw new Error("Registro fonti mancante: esegui il seed");
      const [ctx] = await tx
        .insert(s.salesContexts)
        .values({
          // Prices written here are the person's own; the chain's list, if any, is read beside them.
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
    const values = { name: shop.name, address: shop.address, city: shop.city, postalCode: shop.postalCode, retailerId, latitude: shop.lat, longitude: shop.lon };
    const [row] = await tx
      .insert(s.stores)
      .values({ ...values, osmId: shop.osmId })
      .onConflictDoUpdate({ target: s.stores.osmId, targetWhere: isNotNull(s.stores.osmId), set: { ...values, updatedAt: this.now() } })
      .returning({ id: s.stores.id });
    return row!.id;
  }

  /** Shops chosen before we kept where they are. */
  private async fillPositions(shops: OsmShop[]): Promise<void> {
    if (shops.length === 0) return;
    const missing = await this.db
      .select({ id: s.stores.id, osmId: s.stores.osmId })
      .from(s.stores)
      .where(and(inArray(s.stores.osmId, shops.map((x) => x.osmId)), isNull(s.stores.latitude)));
    for (const { id, osmId } of missing) {
      const shop = shops.find((x) => x.osmId === osmId)!;
      await this.db.update(s.stores).set({ latitude: shop.lat, longitude: shop.lon }).where(eq(s.stores.id, id));
    }
  }

  /** The chains whose price list has something to buy today: a food, at a price or an offer not over. Nearby shops are for accounts, like the lists. */
  private async pricedChains(): Promise<Set<string>> {
    const rows = await this.db
      .select({ chain: s.retailers.name })
      .from(s.salesContexts)
      .innerJoin(s.retailers, eq(s.retailers.id, s.salesContexts.retailerId))
      .innerJoin(s.priceProviders, eq(s.priceProviders.id, s.salesContexts.providerId))
      .where(
        and(
          inArray(s.priceProviders.status, [...READABLE_PROVIDER_STATUSES]),
          sql`exists (select 1 from ${s.priceObservations} inner join ${s.products} on ${s.products.id} = ${s.priceObservations.productId}
            where ${s.priceObservations.contextId} = ${s.salesContexts.id} and ${pricePayable(this.now())} and ${productIsFood(null)})`,
        ),
      );
    return new Set(rows.map((r) => r.chain));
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
    return this.cached<Geocoded>(
      placeKey(text),
      "nominatim",
      {
        days: (found) => (found.places.length ? PLACE_CACHE_TTL.nominatimDays : PLACE_CACHE_TTL.nominatimEmptyDays),
        persist: (found) => !found.precise,
      },
      this.budgets.nominatim,
      () => this.client.geocode(text),
    ).then((r) => r.payload.places);
  }

  private shops(cell: ReturnType<typeof areaCell>): Promise<CacheRow<OsmShop[]>> {
    return this.cached(
      shopsKey(cell.key),
      "overpass",
      { days: () => PLACE_CACHE_TTL.overpassDays, persist: () => true },
      this.budgets.overpass,
      () => this.client.shopsAround(cell),
    );
  }

  /**
   * Cache first. A fresh copy is used as is; otherwise one request goes out, and if it
   * fails an expired copy is still better than nothing (it says when it was read). One
   * lookup per key at a time, the cache read included, so a burst costs one request.
   */
  private cached<T>(key: string, kind: "overpass" | "nominatim", policy: CachePolicy<T>, budget: Budget, fetch: () => Promise<T>): Promise<CacheRow<T>> {
    const pending = this.inFlight.get(key) as Promise<CacheRow<T>> | undefined;
    if (pending) return pending;
    const work = this.lookup(key, kind, policy, budget, fetch).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, work);
    return work;
  }

  private async lookup<T>(key: string, kind: "overpass" | "nominatim", policy: CachePolicy<T>, budget: Budget, fetch: () => Promise<T>): Promise<CacheRow<T>> {
    const now = this.now();
    const remembered = this.memory.get(key);
    if (remembered && remembered.expiresAt > now) return { payload: remembered.payload as T, fetchedAt: remembered.fetchedAt, fresh: true };
    const [row] = await this.db.select().from(s.placeCache).where(eq(s.placeCache.key, key));
    if (row && row.expiresAt > now) return { payload: row.payload as T, fetchedAt: row.fetchedAt, fresh: true };

    try {
      if (!this.budget.hit(budget, "global", now.getTime()).ok) throw new PlacesUnavailableError("budget");
      const payload = await fetch();
      const fetchedAt = dayOf(this.now());
      if (policy.persist(payload)) {
        const expiresAt = new Date(fetchedAt.getTime() + policy.days(payload) * DAY_MS);
        await this.db
          .insert(s.placeCache)
          .values({ key, kind, payload, fetchedAt, expiresAt })
          .onConflictDoUpdate({ target: s.placeCache.key, set: { payload, fetchedAt, expiresAt } });
      } else {
        this.remember(key, payload, fetchedAt, new Date(this.now().getTime() + PRECISE_MEMORY.days * DAY_MS));
      }
      return { payload, fetchedAt, fresh: true };
    } catch (err) {
      if (!(err instanceof PlacesUnavailableError)) throw err;
      if (row) return { payload: row.payload as T, fetchedAt: row.fetchedAt, fresh: false };
      throw unavailable();
    }
  }

  private remember(key: string, payload: unknown, fetchedAt: Date, expiresAt: Date) {
    this.memory.delete(key);
    this.memory.set(key, { payload, fetchedAt, expiresAt });
    while (this.memory.size > PRECISE_MEMORY.max) this.memory.delete(this.memory.keys().next().value!);
  }
}
