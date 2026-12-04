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

const UPSTREAM =
  process.env.GEOCODER_UPSTREAM ?? "https://nominatim.openstreetmap.org/search";

/** Nominatim asks for a descriptive UA with a contact URL. */
const USER_AGENT =
  process.env.GEOCODER_USER_AGENT ??
  "ClutchD/2.0 (customer map place search; +https://clutchd.local)";

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 200;
const cache = new Map<string, { at: number; body: unknown }>();

interface PlaceHit {
  display_name?: string;
  lat?: string;
  lon?: string;
}

export async function GET(request: NextRequest): Promise<NextResponse> {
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
    const response = await fetch(`${UPSTREAM}?${params.toString()}`, {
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
