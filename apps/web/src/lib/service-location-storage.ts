/**
 * Persisting the confirmed service point.
 *
 * The map's state lives above the router, so moving between screens keeps it.
 * A reload — a pull-to-refresh on a phone, a hard navigation — would not, and
 * losing the point mid-booking is the same defect in a different disguise.
 *
 * Both directions are pure and defensive: a malformed entry must be ignored
 * rather than become `NaN` coordinates on a real booking, and nothing that is
 * still resolving (or is just the default) is worth remembering.
 */

import type { ServiceLocation } from "@/lib/service-location";

/**
 * The persisted shape.
 *
 * Only a point the customer actually chose is worth remembering — restoring a
 * `resolving` point would resurrect a lookup nobody is waiting for, and
 * restoring the default adds nothing the initial state does not already have.
 */
type StoredLocation = {
  lat: number;
  lon: number;
  address: string | null;
  status: Exclude<ServiceLocation["status"], "resolving">;
  source: ServiceLocation["source"];
  fromDevice: boolean;
};

/** Serialise a confirmed point, or `null` when there is nothing to remember. */
export function encodeStoredLocation(location: ServiceLocation): string | null {
  if (location.status === "resolving" || !location.address?.trim()) return null;
  if (location.source === "default") return null;
  const stored: StoredLocation = {
    lat: location.lat,
    lon: location.lon,
    address: location.address,
    status: location.status,
    source: location.source,
    fromDevice: location.fromDevice,
  };
  return JSON.stringify(stored);
}

/**
 * Read a stored point back, defensively.
 *
 * Anything malformed — truncated JSON, a stringified `null`, coordinates that
 * are not finite numbers, a status this build does not know — is treated as
 * "nothing stored". A broken entry must never produce `NaN` coordinates on a
 * real booking.
 */
export function decodeStoredLocation(raw: string | null): ServiceLocation | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Partial<StoredLocation>;
  const { lat, lon } = value;
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  if (value.status !== "resolved" && value.status !== "manual" && value.status !== "approximate") {
    return null;
  }
  const address = typeof value.address === "string" ? value.address.trim() : "";
  if (!address) return null;
  // The source is not load-bearing (the status is), but an entry this build did
  // not write is not trusted: a missing or unknown source means the value was
  // edited or produced by an older schema, so the whole entry is ignored.
  const sources = ["device", "geocoder", "search", "manual", "approximate"] as const;
  const source = sources.find((candidate) => candidate === value.source);
  if (!source) return null;
  return {
    lat,
    lon,
    address,
    fromDevice: value.fromDevice === true,
    status: value.status,
    source,
  };
}
