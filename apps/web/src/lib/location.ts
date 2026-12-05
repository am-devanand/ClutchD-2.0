/**
 * Device location and service-location helpers.
 *
 * The map, the booking flow and the provider list all need the same answer to
 * "where is the customer, and what did they pick?". Keeping it here means the
 * map is the single source of truth and no screen silently invents a point.
 *
 * Nothing here is cached or persisted: a fresh permission result always wins,
 * and a denied permission falls back to the configured city centre so the app
 * stays usable rather than blocking the customer. Remembering a *confirmed*
 * point for the session belongs to `lib/service-location.tsx`, not to these
 * helpers.
 */

import { DEFAULT_CITY, DEFAULT_LAT, DEFAULT_LON } from "./config.ts";

export interface Coords {
  lat: number;
  lon: number;
}

/**
 * The default service point: the configured city centre.
 *
 * The *confirmed* location — with its address, provenance and resolution state
 * — is `ServiceLocation` in `lib/service-location.tsx`, which is mounted above
 * the router so it survives navigation. This file stays the pure, dependency
 * free half (coordinates, geolocation, formatting) that unit tests import.
 */
export const DEFAULT_LOCATION: Coords = {
  lat: DEFAULT_LAT,
  lon: DEFAULT_LON,
};

export type GeolocationState =
  | "idle"
  | "locating"
  | "granted"
  | "denied"
  | "unsupported"
  | "error";

export function roundCoord(value: number): number {
  return Number(value.toFixed(6));
}

export function coordLabel(coords: Coords): string {
  return `${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`;
}

/** Two coordinates are the same place when they agree to ~1 metre. */
export function sameCoord(a: Coords | null, b: Coords | null): boolean {
  if (!a || !b) return false;
  return Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lon - b.lon) < 1e-5;
}

/**
 * Read the device position once. Resolves with `null` and a state reason rather
 * than throwing, so callers can render a permission-denied panel.
 */
export function requestDeviceLocation(): Promise<
  { ok: true; coords: Coords } | { ok: false; state: GeolocationState }
> {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return Promise.resolve({ ok: false, state: "unsupported" });
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          ok: true,
          coords: {
            lat: roundCoord(position.coords.latitude),
            lon: roundCoord(position.coords.longitude),
          },
        }),
      (error) => {
        const state: GeolocationState =
          error.code === error.PERMISSION_DENIED ? "denied" : "error";
        resolve({ ok: false, state });
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
    );
  });
}
