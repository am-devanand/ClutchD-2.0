"use client";

/**
 * The customer's confirmed service point — one value, for the whole session.
 *
 * ## Why this is not a hook inside a screen
 *
 * The map, the booking wizard, the provider list and the header all describe
 * the same place, and a customer who picks a location on Home must still be
 * standing there when they reach Service, Schedule or Providers. State held by
 * a screen's `AppShell` unmounts on every navigation, which silently reset the
 * selection to the default city.
 *
 * This provider is mounted **once**, above the router (`app/layout.tsx`), so:
 *
 * - every customer route reads the same coordinates and address;
 * - a client-side navigation re-renders consumers rather than destroying the
 *   state;
 * - a direct visit to a customer route (a deep link, a refresh) still works:
 *   the provider starts from the default location and the app renders normally.
 *
 * ## What "the same confirmed point" means (the consistency contract)
 *
 * The address and the coordinates must always describe **one place**. The rule
 * is enforced here rather than in the map, because there are three ways a point
 * can change and they must agree:
 *
 * | event | coordinates | address | status |
 * | --- | --- | --- | --- |
 * | pin moved | new | the old label is dropped | `resolving`, then `resolved` / `approximate` |
 * | a search result is chosen | the result's | the result's label | `resolved` (or `approximate` after a manual edit) |
 * | the customer types a landmark | unchanged | the typed text | `resolved`, `manual: true` |
 *
 * Two asynchronous hazards are handled explicitly:
 *
 * 1. **Stale responses.** Every reverse lookup carries the id of the request
 *    that started it; a response whose id is no longer current is discarded, so
 *    two lookups that resolve out of order can never leave the older answer
 *    describing the newer pin.
 * 2. **Resolution in flight at submit time.** `status` is `resolving` until the
 *    address describes the point, and the booking wizard refuses to submit
 *    while it is — no "Finding your address…" string and no new coordinates
 *    with an old address can reach the API.
 *
 * A failed lookup is not a dead end: the pin is still a real place, so the
 * address becomes a clearly labelled approximate one (`map.approxAddress`) and
 * the status is `approximate`. That is an honest label, not a placeholder that
 * looks like a street.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { DEFAULT_ADDRESS, DEFAULT_CITY, LOCATION_STORAGE_KEY } from "@/lib/config";
import { useI18n } from "@/lib/i18n";
import {
  DEFAULT_LOCATION,
  requestDeviceLocation,
  sameCoord,
  type Coords,
  type GeolocationState,
} from "@/lib/location";
import {
  decodeStoredLocation,
  encodeStoredLocation,
} from "@/lib/service-location-storage";
import type { TranslationKey } from "@/locales/en";

/**
 * How well the address describes the coordinates.
 *
 * - `resolved`: the label came from the geocoder for exactly this point.
 * - `manual`: the customer typed it; it is theirs, and it belongs to this point
 *   until the point moves.
 * - `approximate`: the geocoder could not name the point, so the label says so.
 * - `resolving`: a lookup is in flight. The address is stale by definition and
 *   must not be submitted.
 */
export type LocationStatus = "resolved" | "manual" | "approximate" | "resolving";

export interface ServiceLocation {
  lat: number;
  lon: number;
  /** Human label for the point. Never a status string. */
  address: string | null;
  fromDevice: boolean;
  status: LocationStatus;
  /** Where the label came from, for diagnostics and tests. */
  source: "default" | "device" | "geocoder" | "search" | "manual" | "approximate";
}

export const DEFAULT_SERVICE_LOCATION: ServiceLocation = {
  ...DEFAULT_LOCATION,
  address: DEFAULT_ADDRESS,
  fromDevice: false,
  status: "resolved",
  source: "default",
};

/**
 * A location that may be submitted to the booking API.
 *
 * `reason` is a translation key so the UI can explain the refusal in the
 * customer's language instead of showing an English sentence.
 */
export type LocationReadiness =
  | { ready: true; location: ServiceLocation }
  | { ready: false; reason: TranslationKey; busy: boolean };

export interface ServiceLocationContextValue {
  location: ServiceLocation;
  center: Coords;
  device: Coords | null;
  locationState: GeolocationState;
  /**
   * True while a lookup is in flight for the *current* point.
   *
   * Derived from the location rather than counted, so a superseded request can
   * never leave a later point looking busy.
   */
  resolving: boolean;
  /** Whether the current point may be submitted as a booking address. */
  readiness: LocationReadiness;

  /** The map pin moved. Existing confirmations are invalidated. */
  movePin: (coords: Coords, options?: { zoomToPoint?: boolean }) => void;
  /** A suggestion was chosen: coordinates *and* label arrive together. */
  selectPlace: (place: { lat: number; lon: number; label: string }) => void;
  /** The customer typed the address themselves. */
  setManualAddress: (address: string) => void;
  /** A confirmed point restored from storage on a later visit. */
  restore: (location: ServiceLocation) => void;

  /** Fetch a GPS fix, then resolve its address. */
  locateDevice: () => Promise<Coords | null>;
  /** Re-resolve the current point (used by "try again"). */
  retryAddress: () => void;

  /** True once the customer has expressed a location of their own. */
  touched: boolean;
  reset: () => void;
}

const ServiceLocationContext = createContext<ServiceLocationContextValue | null>(null);

export function useServiceLocation(): ServiceLocationContextValue {
  const context = useContext(ServiceLocationContext);
  if (!context) {
    throw new Error("useServiceLocation must be used inside ServiceLocationProvider");
  }
  return context;
}

/** A reverse lookup's answer: a real label, or an honest approximation. */
type ReverseResult = { address: string; approximate: boolean } | null;

export function ServiceLocationProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();

  const [location, setLocation] = useState<ServiceLocation>(DEFAULT_SERVICE_LOCATION);
  const [center, setCenter] = useState<Coords>(DEFAULT_LOCATION);
  const [device, setDevice] = useState<Coords | null>(null);
  const [locationState, setLocationState] = useState<GeolocationState>("idle");
  const [touched, setTouched] = useState(false);
  /** `touched` for the once-only mount effect, which must not capture it. */
  const touchedRef = useRef(touched);
  touchedRef.current = touched;

  /**
   * The id of the newest reverse lookup. A response is only applied when its id
   * is still the newest — this is what makes out-of-order resolution safe.
   */
  const requestId = useRef(0);
  /** The coordinates a lookup is allowed to answer for. */
  const pendingFor = useRef<{ lat: number; lon: number } | null>(null);
  /** Latest location, for callbacks that must not capture a stale value. */
  const locationRef = useRef(location);
  locationRef.current = location;

  /**
   * Resolve an address for exactly these coordinates.
   *
   * Returns `null` when a newer request has superseded this one, which the
   * caller must treat as "no answer" rather than as a failure.
   */
  const resolve = useCallback(
    async (coords: Coords): Promise<ReverseResult | "superseded"> => {
      const id = ++requestId.current;
      pendingFor.current = coords;
      try {
        const response = await fetch(`/api/geocode?lat=${coords.lat}&lon=${coords.lon}`, {
          headers: { Accept: "application/json" },
        });
        if (requestId.current !== id) return "superseded";
        if (!response.ok) return null;
        const payload = (await response.json()) as { address?: string | null };
        const label = payload.address?.trim();
        return label ? { address: label, approximate: false } : null;
      } catch {
        return requestId.current === id ? null : "superseded";
      } finally {
        if (requestId.current === id) pendingFor.current = null;
      }
    },
    [],
  );

  /**
   * Move the pin and re-resolve. The previous address is dropped immediately:
   * keeping it would pair an old label with new coordinates, which is exactly
   * the defect this provider exists to prevent.
   */
  const applyMove = useCallback(
    (coords: Coords, source: ServiceLocation["source"]) => {
      setCenter({ lat: coords.lat, lon: coords.lon });
      setLocation({
        lat: coords.lat,
        lon: coords.lon,
        address: null,
        fromDevice: false,
        status: "resolving",
        source,
      });
      setTouched(true);
      void (async () => {
        const result = await resolve(coords);
        if (result === "superseded") return;
        setLocation((current) => {
          // A newer move, a search selection or a manual entry won the race.
          if (current.status !== "resolving" || !sameCoord(current, coords)) return current;
          return {
            ...current,
            address: result ? result.address : t("map.approxAddress", { city: DEFAULT_CITY }),
            status: result && !result.approximate ? "resolved" : "approximate",
            source: result ? "geocoder" : "approximate",
          };
        });
      })();
    },
    [resolve, t],
  );

  const movePin = useCallback((coords: Coords) => applyMove(coords, "geocoder"), [applyMove]);

  /** A suggestion carries its own coordinates *and* label: no lookup needed. */
  const selectPlace = useCallback(
    (place: { lat: number; lon: number; label: string }) => {
      requestId.current += 1;
      pendingFor.current = null;
      const address = place.label.trim() || null;
      setCenter({ lat: place.lat, lon: place.lon });
      setLocation({
        lat: place.lat,
        lon: place.lon,
        address,
        fromDevice: false,
        status: address ? "resolved" : "resolving",
        source: "search",
      });
      setTouched(true);
      if (!address) {
        // A row with no usable label is not a place we can book against; keep
        // the pin exact and ask the geocoder to name it.
        const id = requestId.current + 1;
        requestId.current = id;
        void (async () => {
          const result = await resolve({ lat: place.lat, lon: place.lon });
          if (result === "superseded") return;
          if (requestId.current !== id) return;
          setLocation((current) =>
            current.status === "resolving" && sameCoord(current, place)
              ? {
                  ...current,
                  address: result ? result.address : t("map.approxAddress", { city: DEFAULT_CITY }),
                  status: "approximate",
                  source: "approximate",
                }
              : current,
          );
        })();
      }
    },
    [resolve, t],
  );

  /**
   * A landmark the customer typed. It belongs to the current coordinates until
   * they change, so it is `manual` (submittable) rather than a guess.
   */
  const setManualAddress = useCallback((address: string) => {
    const value = address.trim();
    if (!value) return;
    // A manual label is the customer's own answer: an in-flight geocoder
    // response for the same point must not overwrite it.
    requestId.current += 1;
    pendingFor.current = null;
    setLocation((current) => ({
      ...current,
      address: value,
      status: "manual",
      source: "manual",
    }));
    setTouched(true);
  }, []);

  const restore = useCallback((next: ServiceLocation) => {
    requestId.current += 1;
    pendingFor.current = null;
    setLocation(next);
    setCenter({ lat: next.lat, lon: next.lon });
    setTouched(true);
  }, []);

  const locateDevice = useCallback(async (): Promise<Coords | null> => {
    setLocationState("locating");
    const result = await requestDeviceLocation();
    if (!result.ok) {
      setLocationState(result.state);
      return null;
    }
    setDevice(result.coords);
    setLocationState("granted");
    applyMove(result.coords, "device");
    return result.coords;
  }, [applyMove]);

  const retryAddress = useCallback(() => {
    const current = locationRef.current;
    applyMove({ lat: current.lat, lon: current.lon }, current.source);
  }, [applyMove]);

  const reset = useCallback(() => {
    requestId.current += 1;
    pendingFor.current = null;
    setLocation(DEFAULT_SERVICE_LOCATION);
    setCenter(DEFAULT_LOCATION);
    setTouched(false);
    try {
      window.sessionStorage.removeItem(LOCATION_STORAGE_KEY);
    } catch {
      // Storage unavailable; the in-memory reset still happened.
    }
  }, []);

  /** The stored point has been read; the silent GPS fix must wait for it. */
  const [hydrated, setHydrated] = useState(false);

  /**
   * Remember the confirmed point for the session.
   *
   * Moving between screens is client-side and keeps this state, but a reload —
   * a pull-to-refresh on a phone, or a hard navigation — would otherwise send
   * the customer back to the default city mid-booking. Session storage is the
   * right scope: the point is not an account preference, and it should not
   * outlive the browser session on a borrowed phone.
   *
   * The write is deliberately silent: storage can be disabled (private modes,
   * strict settings) and a failure must not disturb the map.
   */
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = decodeStoredLocation(window.sessionStorage.getItem(LOCATION_STORAGE_KEY));
      if (stored) {
        setLocation(stored);
        setCenter({ lat: stored.lat, lon: stored.lon });
        setTouched(true);
      }
    } catch {
      // Storage unavailable: start from the default point.
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated || typeof window === "undefined") return;
    try {
      const encoded = encodeStoredLocation(location);
      if (encoded) window.sessionStorage.setItem(LOCATION_STORAGE_KEY, encoded);
      else window.sessionStorage.removeItem(LOCATION_STORAGE_KEY);
    } catch {
      // Not fatal: the point simply will not survive a reload.
    }
  }, [hydrated, location]);

  /**
   * One silent fix per session, and only while the customer has not chosen a
   * place of their own. A denial is a rendered notice, never a modal, and it
   * never repeats on navigation.
   */
  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    (async () => {
      setLocationState("locating");
      const result = await requestDeviceLocation();
      if (!active) return;
      if (!result.ok) {
        setLocationState(result.state);
        return;
      }
      setDevice(result.coords);
      setLocationState("granted");
      setCenter((current) =>
        sameCoord(current, DEFAULT_LOCATION) ? result.coords : current,
      );
      // `touched` is a ref-free check by design: the first fix only claims an
      // untouched location, and this effect runs once.
      if (!touchedRef.current) {
        applyMove(result.coords, "device");
      }
    })();
    return () => {
      active = false;
    };
    // Runs once per session, after a stored point has been read, so a
    // restored selection is never overwritten by the GPS fix. Later changes
    // come from the map controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  /**
   * "Resolving" describes the *current* point, not any request in flight.
   *
   * A lookup started for a pin the customer has since left is irrelevant: its
   * response is discarded by request id, and it must not put the new pin into a
   * waiting state (or disable the booking button) after the customer has
   * already chosen a place.
   */
  const resolving = location.status === "resolving";

  const readiness = useMemo<LocationReadiness>(() => {
    const address = location.address?.trim() ?? "";
    if (location.status === "resolving") {
      return { ready: false, reason: "map.locationResolving", busy: true };
    }
    if (!address) {
      return { ready: false, reason: "map.locationNeeded", busy: false };
    }
    // `approximate` is submittable: the pin is exact and the label says it is
    // approximate, which is honest. It is the customer's call to add a landmark.
    return { ready: true, location };
  }, [location]);

  const value = useMemo<ServiceLocationContextValue>(
    () => ({
      location,
      center,
      device,
      locationState,
      resolving,
      readiness,
      movePin,
      selectPlace,
      setManualAddress,
      restore,
      locateDevice,
      retryAddress,
      touched,
      reset,
    }),
    [
      location,
      center,
      device,
      locationState,
      resolving,
      readiness,
      movePin,
      selectPlace,
      setManualAddress,
      restore,
      locateDevice,
      retryAddress,
      touched,
      reset,
    ],
  );

  return (
    <ServiceLocationContext.Provider value={value}>{children}</ServiceLocationContext.Provider>
  );
}

/** A coords-only view for components that only need the pin. */
export function useServiceCenter(): Coords {
  const { center } = useServiceLocation();
  return center;
}
