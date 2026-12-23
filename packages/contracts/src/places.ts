import { z } from "zod";
import { Id, Timestamp } from "./primitives.ts";

/**
 * Supermarkets near a position or a typed place (docs/decisions.md, «Negozi vicini»,
 * 18/12/2026). The server asks OpenStreetMap (Overpass, Nominatim), caches the
 * answers and never keeps the caller's position: only the store they choose.
 */

/** Search radius in km: three steps, so the same area always hits the same cache. */
export const NEARBY_RADII_KM = [1, 2, 5] as const;
export const RadiusKm = z.union([z.literal(1), z.literal(2), z.literal(5)]);
export type RadiusKm = z.infer<typeof RadiusKm>;

export const Coordinates = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
export type Coordinates = z.infer<typeof Coordinates>;

/** An OpenStreetMap element: `node/123`, `way/456` or `relation/789`. */
export const OsmId = z.string().regex(/^(node|way|relation)\/\d{1,15}$/, "Identificativo OpenStreetMap non valido");
export type OsmId = z.infer<typeof OsmId>;

/** The kinds of shop we look for: supermarkets, and the «alimentari» of a village. */
export const ShopKind = z.enum(["supermarket", "convenience"]);
export type ShopKind = z.infer<typeof ShopKind>;

/**
 * POST /nearby-stores/search. Exactly one of `position` (from the browser, after the
 * person pressed «Usa la mia posizione») and `place` (a comune, an address or a CAP).
 * `label` names a position that came from an earlier place search («Intendevi…»).
 */
export const NearbySearch = z
  .object({
    radiusKm: RadiusKm.default(2),
    position: Coordinates.nullable().default(null),
    place: z.string().trim().min(2, "Scrivi almeno due lettere").max(120).nullable().default(null),
    label: z.string().trim().min(1).max(160).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if ((v.position === null) === (v.place === null))
      ctx.addIssue({ code: "custom", path: ["place"], message: "Indica una posizione oppure un luogo" });
    if (v.label !== null && v.position === null)
      ctx.addIssue({ code: "custom", path: ["label"], message: "Il nome vale solo con una posizione" });
  });
export type NearbySearch = z.input<typeof NearbySearch>;

/** A place a typed search could mean, with its centre (other matches of «Intendevi…»). */
export const PlaceCandidate = z.object({
  label: z.string(),
  position: Coordinates,
});
export type PlaceCandidate = z.infer<typeof PlaceCandidate>;

export const NearbyStore = z.object({
  osmId: OsmId,
  name: z.string(),
  /** Brand as tagged on OpenStreetMap (`brand`), else the chain recognised from the name. */
  brand: z.string().nullable(),
  /** One of the main Italian chains, when recognised (Esselunga, Conad, Coop…). */
  chain: z.string().nullable(),
  kind: ShopKind,
  /** Street and number. */
  address: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  distanceMeters: z.int().nonnegative(),
  /** We have prices of this chain. Without them the shop is only shown: nothing to calculate there. */
  hasPrices: z.boolean(),
  /** The caller's store for this shop, when they already chose it. */
  contextId: Id.nullable(),
});
export type NearbyStore = z.infer<typeof NearbyStore>;

/** Credit required by the ODbL wherever OpenStreetMap data is shown. */
export const OSM_ATTRIBUTION = {
  text: "© OpenStreetMap contributors",
  url: "https://www.openstreetmap.org/copyright",
  licence: "ODbL",
} as const;

export const NearbyResult = z.object({
  origin: z.object({
    kind: z.enum(["position", "place"]),
    /** What the search was centred on, in words; null for a bare position. */
    label: z.string().nullable(),
  }),
  /** Other places the typed words could mean (at most four). */
  alternatives: z.array(PlaceCandidate),
  radiusKm: RadiusKm,
  /** Nearest first, at most 40. */
  items: z.array(NearbyStore),
  /** More shops were in the radius than the list shows. */
  truncated: z.boolean(),
  /** When this area was last read from OpenStreetMap (answers are cached for days). */
  dataFetchedAt: Timestamp,
  attribution: z.object({ text: z.string(), url: z.string(), licence: z.string() }),
});
export type NearbyResult = z.infer<typeof NearbyResult>;

/** POST /nearby-stores/choose: makes the shop one of the caller's stores (or finds it). */
export const NearbyChoose = z.object({ osmId: OsmId });
export type NearbyChoose = z.infer<typeof NearbyChoose>;
