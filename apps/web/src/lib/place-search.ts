/**
 * Customer map place search — the pure half.
 *
 * The rule this module exists to enforce: **typing never causes a network
 * request.** Keystrokes only filter providers ClutchD already has in memory; a
 * remote lookup happens for a complete, explicitly submitted query
 * (Search button or Enter), because the public geocoder behind
 * `/api/geocode` forbids autocomplete.
 *
 * Everything here is pure so it can be unit tested without React or a DOM.
 */

import type { ProviderMatch } from "@clutchd/contracts";

export interface PlaceResult {
  label: string;
  lat: number;
  lon: number;
  /** Where the row came from, so the UI can order and label it honestly. */
  source: "provider" | "place";
}

/** Minimum length for a remote query; shorter is a keystroke, not a search. */
export const MIN_REMOTE_QUERY = 2;

/**
 * Match providers already on screen.
 *
 * Case-insensitive substring match on the display name, capped at four rows.
 * This is what makes typing feel instant without asking anyone's servers
 * anything.
 */
export function matchLocalProviders(
  query: string,
  providers: readonly ProviderMatch[] | null,
): PlaceResult[] {
  const q = query.trim().toLowerCase();
  if (q.length < MIN_REMOTE_QUERY) return [];
  return (providers ?? [])
    .filter((provider) => provider.display_name.toLowerCase().includes(q))
    .slice(0, 4)
    .map((provider) => ({
      label: provider.display_name,
      lat: provider.base_lat,
      lon: provider.base_lon,
      source: "provider" as const,
    }));
}

export interface RemoteSearchPayload {
  results?: Array<{ display_name?: string; lat?: string; lon?: string }>;
  degraded?: boolean;
  /** The shared budget or the provider is unavailable (HTTP 503/degraded). */
  unavailable?: boolean;
  limited?: boolean;
  notConfigured?: boolean;
  tooShort?: boolean;
  retryAfterMs?: number;
}

/** States the search box can be in, exhaustively. */
export type SearchStatus =
  | "idle"
  | "typing"
  | "searching"
  | "results"
  | "empty"
  | "limited"
  | "degraded";

export interface SearchOutcome {
  places: PlaceResult[];
  status: SearchStatus;
  /** Seconds the caller should wait before searching again, when limited. */
  retryAfterSeconds: number;
}

/**
 * Interpret a `/api/geocode` response.
 *
 * Kept pure so the four honest states are assertable: a rate-limited answer, a
 * deployment with no geocoder configured, a query that found nothing, and a
 * placeholder-only result. "Empty" and "the geocoder was unavailable" are
 * deliberately different states — conflating them would tell a customer there
 * is nowhere near them when in fact nobody was asked.
 */
export function interpretSearchResponse(
  payload: RemoteSearchPayload,
  local: PlaceResult[],
): SearchOutcome {
  const places: PlaceResult[] = (payload.results ?? [])
    .map((row) => ({
      label: row.display_name ?? "",
      lat: Number(row.lat),
      lon: Number(row.lon),
      source: "place" as const,
    }))
    .filter((row) => row.label && Number.isFinite(row.lat) && Number.isFinite(row.lon));

  const merged = [...local, ...places].slice(0, 8);

  if (payload.limited) {
    return {
      places: merged,
      status: "limited",
      retryAfterSeconds: Math.max(1, Math.ceil((payload.retryAfterMs ?? 1_000) / 1_000)),
    };
  }
  if (payload.notConfigured || payload.unavailable || payload.degraded) {
    return { places: local, status: "degraded", retryAfterSeconds: 0 };
  }
  if (merged.length === 0) {
    // Only an empty answer from somewhere that *answered* is a real "nothing
    // found"; local matches alone still count as results.
    return { places: [], status: payload.tooShort ? "idle" : "empty", retryAfterSeconds: 0 };
  }
  return { places: merged, status: "results", retryAfterSeconds: 0 };
}

/**
 * Should a remote request be attempted at all?
 *
 * Deliberately conservative: a query shorter than `MIN_REMOTE_QUERY`, or one
 * identical to the last successful query, never leaves the browser.
 */
export function shouldQueryRemote(
  query: string,
  lastSearched: string,
  options: { limited: boolean; retryAfterSeconds: number } = {
    limited: false,
    retryAfterSeconds: 0,
  },
): boolean {
  const q = query.trim();
  if (q.length < MIN_REMOTE_QUERY) return false;
  if (q.toLowerCase() === lastSearched.trim().toLowerCase()) return false;
  if (options.limited && options.retryAfterSeconds > 0) return false;
  return true;
}
