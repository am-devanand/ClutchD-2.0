/**
 * Service-area validation shared by the booking wizard and its tests.
 *
 * The API enforces the same inclusive bounding box (`GEOCODER_SERVICE_AREA`,
 * default `10.7,11.4,76.5,77.4`). Checking on the client first gives immediate,
 * local feedback; the server check remains authoritative.
 */

export interface ServiceArea {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

/** Current launch city. Kept identical to the API default. */
export const DEFAULT_SERVICE_AREA: ServiceArea = {
  minLat: 10.7,
  maxLat: 11.4,
  minLon: 76.5,
  maxLon: 77.4,
};

/** Coimbatore city centre, used before permission or a search resolves. */
export const COIMBATORE_CENTRE: LatLon = { lat: 11.0168, lon: 76.9558 };

export function isWithinServiceArea(
  point: LatLon,
  area: ServiceArea = DEFAULT_SERVICE_AREA,
): boolean {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return false;
  return (
    point.lat >= area.minLat &&
    point.lat <= area.maxLat &&
    point.lon >= area.minLon &&
    point.lon <= area.maxLon
  );
}

/**
 * Parses `minLat,maxLat,minLon,maxLon`. Malformed input fails closed to the
 * launch city rather than widening the area silently.
 */
export function parseServiceArea(
  raw: string | null | undefined,
  fallback: ServiceArea = DEFAULT_SERVICE_AREA,
): ServiceArea {
  if (!raw) return fallback;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) {
    return fallback;
  }
  const [minLat, maxLat, minLon, maxLon] = parts as [
    number,
    number,
    number,
    number,
  ];
  if (minLat >= maxLat || minLon >= maxLon) return fallback;
  return { minLat, maxLat, minLon, maxLon };
}

/** Roughly metres between two coordinates, for the wizard's distance copy. */
export function distanceMetres(a: LatLon, b: LatLon): number {
  const earthRadius = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)));
}
