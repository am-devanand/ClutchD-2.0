import { type NextRequest, NextResponse } from "next/server";

/**
 * Server-side place search for the customer map.
 *
 * Nominatim's usage policy forbids browser-side autocomplete calls: they leak
 * the customer's query to a third party, they cannot carry an identifying
 * User-Agent, and they bypass the rate limit. This route keeps the search
 * same-origin, attaches the required UA, limits the query, caches results for a
 * minute and fails soft so the map can fall back to local provider matching.
 *
 * This is a web-tier proxy only: no ClutchD data is read, written or exposed,
 * and no product API contract changes.
 */

export const runtime = "nodejs";
export const revalidate = 0;

const SEARCH_UPSTREAM =
  process.env.GEOCODER_UPSTREAM ?? "https://nominatim.openstreetmap.org/search";

/** Reverse lookups share Nominatim's policy limits with search. */
const REVERSE_UPSTREAM =
  process.env.GEOCODER_REVERSE_UPSTREAM ??
  "https://nominatim.openstreetmap.org/reverse";

/** Nominatim asks for a descriptive UA with a contact URL. */
const USER_AGENT =
  process.env.GEOCODER_USER_AGENT ??
  "ClutchD/2.0 (customer map place search; +https://clutchd.local)";

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 200;
const cache = new Map<string, { at: number; body: unknown }>();
const reverseCache = new Map<string, { at: number; body: unknown }>();

interface PlaceHit {
  display_name?: string;
  lat?: string;
  lon?: string;
}

/**
 * Coordinates are accepted only inside this box (the Coimbatore service area).
 * The proxy is not a general-purpose geocoder for arbitrary world coordinates,
 * and refusing out-of-area input keeps the upstream traffic bounded.
 */
const SERVICE_AREA = { minLat: 10.7, maxLat: 11.4, minLon: 76.5, maxLon: 77.4 };

function parseCoordinate(value: string | null, limit: number): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || Math.abs(parsed) > limit) return null;
  return parsed;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const lat = parseCoordinate(request.nextUrl.searchParams.get("lat"), 90);
  const lon = parseCoordinate(request.nextUrl.searchParams.get("lon"), 180);
  if (lat !== null && lon !== null) {
    return reverse(lat, lon);
  }

  const raw = request.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (raw.length < 2) {
    return NextResponse.json({ results: [] }, { status: 200 });
  }
  // Bound the query: a longer string is not a place, and the upstream limit
  // exists to protect a shared public service.
  const q = raw.slice(0, 120);
  const key = q.toLowerCase();

  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return NextResponse.json(hit.body, {
      headers: { "cache-control": "private, max-age=60" },
    });
  }

  const params = new URLSearchParams({
    q,
    format: "jsonv2",
    limit: "4",
    "accept-language": "en",
  });

  try {
    const response = await fetch(`${SEARCH_UPSTREAM}?${params.toString()}`, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) {
      return NextResponse.json({ results: [], degraded: true }, { status: 200 });
    }
    const rows = (await response.json()) as PlaceHit[];
    const results = (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        label: row.display_name ?? "",
        lat: Number(row.lat),
        lon: Number(row.lon),
      }))
      .filter(
        (row) =>
          row.label.length > 0 &&
          Number.isFinite(row.lat) &&
          Number.isFinite(row.lon),
      );
    const body = { results };

    if (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { at: Date.now(), body });
    return NextResponse.json(body, {
      headers: { "cache-control": "private, max-age=60" },
    });
  } catch {
    // A missing geocoder is not a broken map: the client keeps local matches.
    return NextResponse.json({ results: [], degraded: true }, { status: 200 });
  }
}

/**
 * Coordinates → a human address.
 *
 * The customer's GPS fix is a pair of numbers; a booking needs somewhere a
 * mechanic can drive to. Returning `{ address: null }` is a first-class
 * answer: the caller keeps the coordinates, shows the position for what it is
 * (an un-named pin) and lets the customer type a landmark.
 */
async function reverse(lat: number, lon: number): Promise<NextResponse> {
  if (
    lat < SERVICE_AREA.minLat ||
    lat > SERVICE_AREA.maxLat ||
    lon < SERVICE_AREA.minLon ||
    lon > SERVICE_AREA.maxLon
  ) {
    return NextResponse.json({ address: null, outOfArea: true }, { status: 200 });
  }

  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const hit = reverseCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return NextResponse.json(hit.body, {
      headers: { "cache-control": "private, max-age=60" },
    });
  }

  const params = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    format: "jsonv2",
    zoom: "18",
    "accept-language": "en",
  });

  try {
    const response = await fetch(`${REVERSE_UPSTREAM}?${params.toString()}`, {
      headers: { Accept: "application/json", "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) {
      return NextResponse.json({ address: null, degraded: true }, { status: 200 });
    }
    const place = (await response.json()) as {
      display_name?: string;
      address?: Record<string, string>;
    };
    // Keep it short enough for a one-line label: road, suburb, city.
    const parts = place.address ?? {};
    const label = [
      parts.road ?? parts.pedestrian ?? parts.neighbourhood,
      parts.suburb ?? parts.residential ?? parts.village,
      parts.city ?? parts.town ?? parts.county,
    ]
      .filter(Boolean)
      .join(", ");
    const address = (label || place.display_name || "").slice(0, 160) || null;
    const body = { address };

    if (reverseCache.size >= CACHE_LIMIT) {
      const oldest = reverseCache.keys().next().value;
      if (oldest !== undefined) reverseCache.delete(oldest);
    }
    reverseCache.set(key, { at: Date.now(), body });
    return NextResponse.json(body, {
      headers: { "cache-control": "private, max-age=60" },
    });
  } catch {
    return NextResponse.json({ address: null, degraded: true }, { status: 200 });
  }
}
