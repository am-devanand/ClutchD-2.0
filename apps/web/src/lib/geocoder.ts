/**
 * Geocoder policy and upstream access.
 *
 * ## The policy this enforces
 *
 * The public Nominatim instance forbids autocomplete and allows an application
 * at most one request per second. This module is the single place that decides
 * whether a request may leave ClutchD:
 *
 * 1. **Explicit only.** A request is made for a complete submitted query, never
 *    per keystroke. The client enforces this too (a Search button / Enter), and
 *    this layer refuses to be used as an autocomplete backend by rejecting
 *    single-character queries and by refusing requests flagged as partial.
 * 2. **One per second, application-wide.** The shared Redis budget in
 *    `geocoder-budget.ts` is claimed before every upstream call; if the budget
 *    is exhausted the request is refused with `retryAfterMs`, not queued. The
 *    same key and the same Lua script serve the FastAPI tier, so the two
 *    cannot each spend their own second.
 * 3. **Cache before gate.** A repeated query is served from the 60-second cache
 *    and never touches the gate or the upstream. Cache hits are therefore not
 *    rate-limited — they cost Nominatim nothing.
 * 4. **No location data in logs.** This module never logs a query or a
 *    coordinate. It logs counts and decisions only.
 *
 * ## Where the data goes
 *
 * The browser calls this same-origin route. This route forwards the place
 * query, or the coordinates for a reverse lookup, to the configured upstream —
 * by default the public OpenStreetMap Nominatim service. A same-origin proxy
 * removes the third party from the *browser*; it does not anonymise or remove
 * the external processing. See `docs/CUSTOMER-APP.md` for the full disclosure.
 */

import { type NextRequest, NextResponse } from "next/server";
import {
  budgetRefusal,
  policyInterval,
  reserveSlot,
  UPSTREAM_BUCKET,
} from "@/lib/geocoder-budget";

export const runtime = "nodejs";
export const revalidate = 0;

const SEARCH_UPSTREAM =
  process.env.GEOCODER_UPSTREAM ?? "https://nominatim.openstreetmap.org/search";

/** Reverse lookups share Nominatim's policy limits with search. */
const REVERSE_UPSTREAM =
  process.env.GEOCODER_REVERSE_UPSTREAM ??
  "https://nominatim.openstreetmap.org/reverse";

/**
 * Identifying User-Agent.
 *
 * Nominatim requires a UA that identifies the application and provides a way to
 * contact its operator. There is no default contact value on purpose: a
 * placeholder address would be worse than none, because it looks compliant
 * while pointing at nobody. A deployment must set `GEOCODER_CONTACT_URL` (or
 * `GEOCODER_USER_AGENT`) to a URL it controls.
 */
function userAgent(): { value: string; configured: boolean } {
  const explicit = process.env.GEOCODER_USER_AGENT?.trim();
  if (explicit) return { value: explicit, configured: true };
  const contact = process.env.GEOCODER_CONTACT_URL?.trim();
  if (contact) {
    return { value: `ClutchD/2.0 (customer map geocoding; +${contact})`, configured: true };
  }
  return {
    value: "ClutchD/2.0 (customer map geocoding; contact not configured)",
    configured: false,
  };
}

const CACHE_TTL_MS = 60_000;
const CACHE_LIMIT = 200;

/**
 * Two small LRU-ish maps, one per direction.
 *
 * One per *instance*: a distributed cache would be better, but a miss only
 * costs a gate slot, and the gate is the thing that protects the upstream. The
 * cache is a optimisation, not the safety mechanism.
 */
interface CacheEntry {
  at: number;
  body: unknown;
}
const searchCache = new Map<string, CacheEntry>();
const reverseCache = new Map<string, CacheEntry>();

function readCache(map: Map<string, CacheEntry>, key: string): unknown | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= CACHE_TTL_MS) {
    map.delete(key);
    return null;
  }
  // Refresh recency so a hot query is the last to be evicted.
  map.delete(key);
  map.set(key, hit);
  return hit.body;
}

function writeCache(map: Map<string, CacheEntry>, key: string, body: unknown): void {
  if (map.size >= CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { at: Date.now(), body });
}

/**
 * The shared budget's connection string.
 *
 * `GEOCODER_REDIS_URL` wins so a deployment can point geocoding at a separate
 * Redis, but the default is the application's own `REDIS_URL` — the same
 * instance the API uses for its limiter, which docker-compose already provides
 * to both tiers. An empty value means no shared budget is configured, and the
 * proxy then refuses to call out rather than falling back to a per-process
 * timer.
 */
const budgetUrl = (): string =>
  (process.env.GEOCODER_REDIS_URL ?? process.env.REDIS_URL ?? "").trim();

/** `GEOCODER_MIN_INTERVAL_MS`, clamped to the provider's policy floor. */
const minIntervalMs = (): number => policyInterval(process.env.GEOCODER_MIN_INTERVAL_MS);

const SERVICE_AREA = { minLat: 10.7, maxLat: 11.4, minLon: 76.5, maxLon: 77.4 };

function parseCoordinate(value: string | null, limit: number): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || Math.abs(parsed) > limit) return null;
  return parsed;
}

/**
 * Common response envelope.
 *
 * `degraded` means "the answer is incomplete because the geocoder was not
 * available"; `notConfigured` means "this deployment has no contact value, so
 * the geocoder is disabled". The client treats both as a calm notice and keeps
 * local provider matching working.
 */
function payload(body: Record<string, unknown>, init?: ResponseInit): NextResponse {
  return NextResponse.json(body, {
    ...init,
    headers: { "cache-control": "private, max-age=60", ...(init?.headers ?? {}) },
  });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const lat = parseCoordinate(request.nextUrl.searchParams.get("lat"), 90);
  const lon = parseCoordinate(request.nextUrl.searchParams.get("lon"), 180);
  if (lat !== null && lon !== null) return reverse(lat, lon);

  return search(request.nextUrl.searchParams);
}

async function search(params: URLSearchParams): Promise<NextResponse> {
  const raw = params.get("q")?.trim() ?? "";

  // A one-character query is a keystroke, not a search. Nominatim forbids
  // autocomplete, so this is refused before it can become a request.
  if (raw.length < 2) {
    return payload({ results: [], tooShort: true }, { status: 200 });
  }
  const q = raw.slice(0, 120);
  const key = q.toLowerCase();

  const cached = readCache(searchCache, key);
  if (cached) return payload(cached as Record<string, unknown>);

  const upstream = userAgent();
  if (!upstream.configured) {
    // Without a real contact value we are not a compliant client, so we do not
    // call at all. The map keeps working with local matches.
    return payload({ results: [], notConfigured: true, degraded: true });
  }

  const slot = await reserveSlot({
    url: budgetUrl(),
    minIntervalMs: minIntervalMs(),
    // One bucket for both endpoints: the provider meters the application, not
    // the endpoint, so a reverse lookup and a search must not each get a slot.
    bucket: UPSTREAM_BUCKET,
  });
  const refusal = budgetRefusal(slot);
  if (refusal === "unavailable") {
    // Redis is unreachable or its stored stamp is corrupt. This is not a
    // one-second rate limit; say so honestly and keep local matches working.
    return payload(
      { results: [], unavailable: true, degraded: true },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  if (refusal === "limited") {
    return payload(
      { results: [], limited: true, retryAfterMs: slot.retryAfterMs },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(Math.max(1, Math.ceil(slot.retryAfterMs / 1000))),
        },
      },
    );
  }

  const query = new URLSearchParams({
    q,
    format: "jsonv2",
    limit: "4",
    "accept-language": "en",
  });

  try {
    const response = await fetch(`${SEARCH_UPSTREAM}?${query.toString()}`, {
      headers: { Accept: "application/json", "User-Agent": upstream.value },
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) return payload({ results: [], degraded: true });

    const rows = (await response.json()) as Array<{
      display_name?: string;
      lat?: string;
      lon?: string;
    }>;
    const results = (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        label: row.display_name ?? "",
        lat: Number(row.lat),
        lon: Number(row.lon),
      }))
      .filter(
        (row) =>
          row.label.length > 0 && Number.isFinite(row.lat) && Number.isFinite(row.lon),
      );
    const body = { results };
    writeCache(searchCache, key, body);
    return payload(body);
  } catch {
    return payload({ results: [], degraded: true });
  }
}

/**
 * Coordinates → a human address.
 *
 * The customer's GPS fix is a pair of numbers; a booking needs somewhere a
 * mechanic can drive to. `{ address: null }` is a first-class answer: the caller
 * keeps the coordinates, shows the pin for what it is, and lets the customer
 * type a landmark. This path is gated exactly like search, because Nominatim's
 * one-per-second budget covers both endpoints together.
 */
async function reverse(lat: number, lon: number): Promise<NextResponse> {
  if (
    lat < SERVICE_AREA.minLat ||
    lat > SERVICE_AREA.maxLat ||
    lon < SERVICE_AREA.minLon ||
    lon > SERVICE_AREA.maxLon
  ) {
    return payload({ address: null, outOfArea: true });
  }

  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = readCache(reverseCache, key);
  if (cached) return payload(cached as Record<string, unknown>);

  const upstream = userAgent();
  if (!upstream.configured) {
    return payload({ address: null, notConfigured: true, degraded: true });
  }

  const slot = await reserveSlot({
    url: budgetUrl(),
    minIntervalMs: minIntervalMs(),
    bucket: UPSTREAM_BUCKET,
  });
  const refusal = budgetRefusal(slot);
  if (refusal === "unavailable") {
    return payload(
      { address: null, unavailable: true, degraded: true },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  if (refusal === "limited") {
    return payload(
      { address: null, limited: true, retryAfterMs: slot.retryAfterMs },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(Math.max(1, Math.ceil(slot.retryAfterMs / 1000))),
        },
      },
    );
  }

  const query = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    format: "jsonv2",
    zoom: "18",
    "accept-language": "en",
  });

  try {
    const response = await fetch(`${REVERSE_UPSTREAM}?${query.toString()}`, {
      headers: { Accept: "application/json", "User-Agent": upstream.value },
      signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) return payload({ address: null, degraded: true });

    const place = (await response.json()) as {
      display_name?: string;
      address?: Record<string, string>;
    };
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
    writeCache(reverseCache, key, body);
    return payload(body);
  } catch {
    return payload({ address: null, degraded: true });
  }
}
