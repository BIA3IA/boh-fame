/** A point on Earth in decimal degrees (WGS 84, as OpenStreetMap). */
export interface LatLon {
  lat: number;
  lon: number;
}

const EARTH_RADIUS_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in whole metres (haversine): enough for «a 350 m». */
export function distanceMeters(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Side of the grid that groups nearby searches: 0.01° is about 1.1 km north–south and
 * 0.8 km east–west in Italy. Every position in a cell shares one OpenStreetMap request,
 * and the services only ever see the cell's centre, never the person's position.
 */
export const AREA_CELL_DEGREES = 0.01;

/** Farthest a point of a cell can be from its centre (half the diagonal at the equator, rounded up). */
export const AREA_CELL_HALF_DIAGONAL_M = 800;

export interface AreaCell {
  /** Stable cache key: "45.47,9.19". */
  key: string;
  center: LatLon;
}

/** The grid cell a position falls in. Longitude wraps at ±180°. */
export function areaCell(p: LatLon): AreaCell {
  const steps = 1 / AREA_CELL_DEGREES;
  const lat = Math.min(90, Math.max(-90, Math.round(p.lat * steps) / steps));
  let lon = Math.round(p.lon * steps) / steps;
  if (lon > 180) lon -= 360;
  if (lon <= -180) lon += 360;
  // toFixed keeps "45.40" and "-0.00" stable; normalise negative zero.
  const fmt = (v: number) => (Object.is(v, -0) ? 0 : v).toFixed(2);
  return { key: `${fmt(lat)},${fmt(lon)}`, center: { lat: Number(fmt(lat)), lon: Number(fmt(lon)) } };
}
