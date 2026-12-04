"use client";

/**
 * Nearby-provider loading for the customer app.
 *
 * The only provider source is `GET /api/v1/providers/search`, which returns
 * verified providers ranked by the server. The app never fabricates mechanics,
 * garages or availability: an empty list renders an empty state and a failure
 * renders an error state.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderMatch, ProviderKind } from "@clutchd/contracts";
import { api, asList } from "./api";
import type { Coords } from "./location";

export interface NearbyProvidersOptions {
  /** Filter by provider kind. Omit for every kind. */
  kind?: ProviderKind;
  /** Omit the issue filter for a general "who is nearby" list. */
  issueTag?: string;
  limit?: number;
  enabled?: boolean;
}

export interface NearbyProvidersResult {
  providers: ProviderMatch[] | null;
  error: unknown | null;
  loading: boolean;
  /**
   * Force a refetch — used by "Try again", by a confirmed address change and by
   * a route change. It bypasses the in-flight join below so a forced refresh is
   * never swallowed by a request that was already running.
   */
  reload: () => void;
}

/**
 * Fetch providers around `coords`. Requests are keyed by the rounded centre so
 * a map drag that ends on the same place never refetches, and a slow response
 * for an older centre can never overwrite a newer one.
 */
export function useNearbyProviders(
  coords: Coords | null,
  options: NearbyProvidersOptions = {},
): NearbyProvidersResult {
  const { kind, issueTag, limit = 12, enabled = true } = options;
  const [providers, setProviders] = useState<ProviderMatch[] | null>(null);
  const [error, setError] = useState<unknown | null>(null);
  const [loading, setLoading] = useState(false);
  const [nonce, setNonce] = useState(0);
  const requestId = useRef(0);
  // `lat,lon` of the request currently in flight. The shell mounts several
  // consumers that ask for the same list on the same tick; without this the
  // route-change reload and the first data fetch both hit the endpoint.
  const inFlight = useRef<string | null>(null);

  const lat = coords ? coords.lat.toFixed(4) : null;
  const lon = coords ? coords.lon.toFixed(4) : null;

  useEffect(() => {
    if (!enabled || lat === null || lon === null) return;
    const params = new URLSearchParams({ lat, lon, limit: String(limit) });
    if (kind) params.set("kind", kind);
    if (issueTag) params.set("issue_tag", issueTag);
    const key = params.toString();
    // A duplicate of the request already running for this exact place: keep the
    // existing promise instead of issuing a second round trip.
    if (inFlight.current === key) return;
    inFlight.current = key;

    const current = ++requestId.current;
    setLoading(true);
    setError(null);

    api
      .get<ProviderMatch[]>(`/api/v1/providers/search?${params.toString()}`)
      .then((list) => {
        if (requestId.current !== current) return;
        setProviders(asList<ProviderMatch>(list));
      })
      .catch((caught) => {
        if (requestId.current !== current) return;
        setError(caught);
        setProviders([]);
      })
      .finally(() => {
        if (inFlight.current === key) inFlight.current = null;
        if (requestId.current !== current) return;
        setLoading(false);
      });
  }, [lat, lon, kind, issueTag, limit, enabled, nonce]);

  const reload = useCallback(() => {
    // A forced refresh must reach the network even if a request is running.
    inFlight.current = null;
    setNonce((value) => value + 1);
  }, []);

  return { providers, error, loading, reload };
}

/**
 * A one-shot lookup used by the home screen. Same endpoint, but it does not
 * refetch on every map nudge.
 */
export function useProvidersOnce(coords: Coords, enabled: boolean) {
  const [providers, setProviders] = useState<ProviderMatch[] | null>(null);
  const [error, setError] = useState<unknown | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const params = new URLSearchParams({
      lat: String(coords.lat),
      lon: String(coords.lon),
      limit: "4",
    });
    api
      .get<ProviderMatch[]>(`/api/v1/providers/search?${params.toString()}`)
      .then((list) => {
        if (active) setProviders(asList<ProviderMatch>(list));
      })
      .catch((caught) => {
        if (active) {
          setError(caught);
          setProviders([]);
        }
      });
    return () => {
      active = false;
    };
    // The home summary only refetches when the centre moves meaningfully.
  }, [coords.lat, coords.lon, enabled]);

  return { providers, error };
}
