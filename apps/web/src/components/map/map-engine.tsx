"use client";

/**
 * A thin, controlled Leaflet wrapper.
 *
 * Leaflet is imperative and touches `window`, so it is imported lazily inside
 * an effect and never server-rendered. This module owns only the map: tiles,
 * markers and viewport sync. Every interaction (search, geolocation, provider
 * data) lives in the parent so the map stays a dumb renderer.
 *
 * Tiles come from OpenStreetMap through a Next.js rewrite (see
 * `next.config.ts`), which keeps the browser on one origin and lets the
 * Playwright suite intercept them deterministically.
 */

import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, LayerGroup, Marker } from "leaflet";
import type { ProviderMatch } from "@clutchd/contracts";
import type { Coords } from "@/lib/location";

export const TILE_URL = "/api/map-tiles/{z}/{x}/{y}.png";
export const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export interface MapEngineProps {
  center: Coords;
  zoom: number;
  /** The confirmed service location marker. */
  servicePoint: Coords;
  /** The customer's device position, when permission was granted. */
  devicePoint?: Coords | null;
  providers?: readonly ProviderMatch[] | null;
  interactive?: boolean;
  /** Fires after a drag or zoom settles, never during the gesture. */
  onCenterChange?: (coords: Coords) => void;
  onProviderSelect?: (provider: ProviderMatch) => void;
  className?: string;
  /** Hidden tiles still count as "failed" for the degraded-tiles notice. */
  onTilesAvailable?: (available: boolean) => void;
}

function pinHtml(kind: "service" | "device" | "provider", tone?: string) {
  const shape = kind === "service" ? "M12 3.5 21 21H3L12 3.5z" : "";
  if (kind === "provider") {
    return `<span class="clutchd-pin clutchd-pin--${tone ?? "garage"}" style="width:30px;height:30px">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20v-5l2-5h12l2 5v5"/><path d="M8 20v-4h8v4"/></svg>
    </span>`;
  }
  if (kind === "device") {
    return `<span class="clutchd-pin clutchd-pin--center" style="width:22px;height:22px">
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="4"/></svg>
    </span>`;
  }
  return `<span style="display:grid;place-items:center;width:34px;height:40px">
    <svg viewBox="0 0 24 24" width="34" height="34" aria-hidden>
      <path d="${shape}" fill="#2563ff" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/>
      <circle cx="12" cy="16.4" r="2.1" fill="#ffffff"/>
    </svg>
  </span>`;
}

export function MapEngine({
  center,
  zoom,
  servicePoint,
  devicePoint,
  providers,
  interactive = true,
  onCenterChange,
  onProviderSelect,
  className = "",
  onTilesAvailable,
}: MapEngineProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const serviceLayer = useRef<LayerGroup | null>(null);
  const deviceMarker = useRef<Marker | null>(null);
  const providerLayer = useRef<LayerGroup | null>(null);
  const centerRef = useRef(center);
  const onCenterChangeRef = useRef(onCenterChange);
  /**
   * The centre a view change requested by the app itself is expected to land on.
   *
   * A move the app requested (`setView` from `center`, a zoom, a relayout) is
   * not the customer moving the pin: the confirmed address still describes that
   * point, and reporting the move back would invalidate a selection the
   * customer just made — or erase the address entirely during the first
   * layout. Matching against the *expected* centre rather than using a boolean
   * flag means a stray or missing `moveend` cannot swallow the next real drag.
   */
  const programmaticCenter = useRef<{ lat: number; lon: number } | null>(null);
  /**
   * True between a customer's own gesture starting and its `moveend`.
   *
   * `moveend` alone does not say *why* the map moved: an animated pan that is
   * interrupted — the overlay closing, a layout change, an animation being
   * cancelled — reports the half-way point, which is not a place the customer
   * chose. A move is only a pin move when a genuine gesture (pointer, touch,
   * wheel or key) started it.
   */
  const userGesture = useRef(false);
  const onProviderSelectRef = useRef(onProviderSelect);
  const onTilesRef = useRef(onTilesAvailable);
  const [ready, setReady] = useState(false);
  const interactiveRef = useRef(interactive);
  const [failedTiles, setFailedTiles] = useState(0);

  centerRef.current = center;
  interactiveRef.current = interactive;
  onCenterChangeRef.current = onCenterChange;
  onProviderSelectRef.current = onProviderSelect;
  onTilesRef.current = onTilesAvailable;

  // ── Create the map once ───────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let map: LeafletMap | null = null;
    // The teardown may run before the async chunk resolves. `dispose()` is
    // captured here so a map created after unmount is still removed instead of
    // leaking, and so `setState` never fires on an unmounted component.
    let dispose: (() => void) | null = null;
    let invalidateTimer: number | undefined;

    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled || !hostRef.current) return;

      map = L.map(hostRef.current, {
        center: [centerRef.current.lat, centerRef.current.lon],
        zoom,
        zoomControl: false,
        attributionControl: true,
        dragging: interactive,
        scrollWheelZoom: false,
        touchZoom: interactive,
        doubleClickZoom: true,
        boxZoom: false,
        keyboard: interactive,
        tapHold: false,
      });

      const tiles = L.tileLayer(TILE_URL, {
        attribution: TILE_ATTRIBUTION,
        maxZoom: 19,
        minZoom: 3,
        crossOrigin: true,
        detectRetina: true,
      });
      tiles.on("tileerror", () => {
        setFailedTiles((count) => {
          const next = count + 1;
          if (next === 4) onTilesRef.current?.(false);
          return next;
        });
      });
      tiles.on("tileload", () => {
        setFailedTiles((count) => (count === 0 ? count : 0));
        onTilesRef.current?.(true);
      });
      tiles.addTo(map);

      // Leaflet is imported asynchronously, so the interactivity effect below
      // can run before the instance exists. Apply the current intent here too.
      const live = interactiveRef.current;
      map.dragging[live ? "enable" : "disable"]();
      map.touchZoom[live ? "enable" : "disable"]();
      map.keyboard[live ? "enable" : "disable"]();

      serviceLayer.current = L.layerGroup().addTo(map);
      providerLayer.current = L.layerGroup().addTo(map);

      // A real gesture — pointer, touch, wheel or key — is what makes a move
      // the customer's own. See `userGesture`.
      const container = map.getContainer();
      const gestureStart = () => {
        userGesture.current = true;
      };
      container.addEventListener("pointerdown", gestureStart, { passive: true });
      container.addEventListener("touchstart", gestureStart, { passive: true });
      container.addEventListener("wheel", gestureStart, { passive: true });
      container.addEventListener("keydown", gestureStart);

      map.on("moveend", () => {
        // Only a move the customer asked for is a pin move; see `userGesture`.
        const point = map!.getCenter();
        const expected = programmaticCenter.current;
        // Swallow the echo of our own recentring/zoom/relayout. The expected
        // centre is kept (not consumed) because one `setView` can emit several
        // `moveend` events — an animated pan plus a relayout, or React's
        // development-mode double effect — and every one of them must be
        // ignored. A gesture that ends more than ~10 m away is the customer's,
        // and falls through to the check below.
        if (
          expected &&
          Math.abs(expected.lat - point.lat) < 1.5e-4 &&
          Math.abs(expected.lon - point.lng) < 1.5e-4
        ) {
          return;
        }
        const fromCustomer = userGesture.current;
        userGesture.current = false;
        programmaticCenter.current = null;
        if (!fromCustomer) return;
        onCenterChangeRef.current?.({ lat: Number(point.lat.toFixed(6)), lon: Number(point.lng.toFixed(6)) });
      });

      dispose = () => {
        container.removeEventListener("pointerdown", gestureStart);
        container.removeEventListener("touchstart", gestureStart);
        container.removeEventListener("wheel", gestureStart);
        container.removeEventListener("keydown", gestureStart);
        try {
          map?.remove();
        } catch {
          // Leaflet can throw while tearing down a map whose container has
          // already been detached by React; that is not a customer-facing error.
        }
      };

      mapRef.current = map;
      setReady(true);
      // The container is sized by a sheet/overlay that may animate open.
      invalidateTimer = window.setTimeout(() => {
        if (cancelled) return;
        // A relayout fires `moveend`; it is not a customer gesture either.
        if (map) {
          const current = map.getCenter();
          programmaticCenter.current = { lat: current.lat, lon: current.lng };
          map.invalidateSize();
        }
      }, 180);
    })();

    return () => {
      cancelled = true;
      if (invalidateTimer !== undefined) window.clearTimeout(invalidateTimer);
      dispose?.();
      mapRef.current = null;
      serviceLayer.current = null;
      providerLayer.current = null;
      deviceMarker.current = null;
      setReady(false);
    };
    // Leaflet instances are created exactly once; every other prop is synced
    // by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Keep interactivity in sync with the expanded state ────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (interactive) {
      map.dragging.enable();
      map.touchZoom.enable();
      map.keyboard.enable();
    } else {
      map.dragging.disable();
      map.touchZoom.disable();
      map.keyboard.disable();
    }
    // `ready` re-runs this once Leaflet has finished loading.
  }, [interactive, ready]);

  // ── External centre changes (recenter / search) ───────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const current = map.getCenter();
    const moved =
      Math.abs(current.lat - center.lat) > 1e-5 || Math.abs(current.lng - center.lon) > 1e-5;
    if (!moved) return;
    programmaticCenter.current = { lat: center.lat, lon: center.lon };
    map.setView([center.lat, center.lon], map.getZoom(), { animate: true, duration: 0.45 });
  }, [center.lat, center.lon]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || map.getZoom() === zoom) return;
    const current = map.getCenter();
    programmaticCenter.current = { lat: current.lat, lon: current.lng };
    map.setZoom(zoom, { animate: true });
  }, [zoom]);

  // ── Markers ───────────────────────────────────────────────────────────
  useEffect(() => {
    const layer = serviceLayer.current;
    if (!layer || !ready) return;
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled) return;
      layer.clearLayers();
      const icon = L.divIcon({
        className: "clutchd-marker",
        html: pinHtml("service"),
        iconSize: [34, 40],
        iconAnchor: [17, 36],
      });
      L.marker([servicePoint.lat, servicePoint.lon], { icon, keyboard: false }).addTo(layer);
    })();
    return () => {
      cancelled = true;
    };
  }, [servicePoint.lat, servicePoint.lon, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled) return;
      if (deviceMarker.current) {
        deviceMarker.current.remove();
        deviceMarker.current = null;
      }
      if (!devicePoint) return;
      const icon = L.divIcon({
        className: "clutchd-marker",
        html: pinHtml("device"),
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      deviceMarker.current = L.marker([devicePoint.lat, devicePoint.lon], {
        icon,
        interactive: false,
        keyboard: false,
      }).addTo(map);
    })();
    return () => {
      cancelled = true;
    };
  }, [devicePoint, ready]);

  useEffect(() => {
    const layer = providerLayer.current;
    if (!layer || !ready) return;
    let cancelled = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (cancelled) return;
      layer.clearLayers();
      for (const provider of providers ?? []) {
        const icon = L.divIcon({
          className: "clutchd-marker",
          html: pinHtml(
            "provider",
            provider.kind === "mechanic" ? "mechanic" : "garage",
          ),
          iconSize: [30, 30],
          iconAnchor: [15, 15],
        });
        const marker = L.marker([provider.base_lat, provider.base_lon], {
          icon,
          title: provider.display_name,
          keyboard: false,
        });
        marker.on("click", () => onProviderSelectRef.current?.(provider));
        marker.addTo(layer);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [providers, ready]);

  return (
    <div className={`relative size-full ${className}`.trim()}>
      <div
        ref={hostRef}
        data-testid="map-canvas"
        role="application"
        aria-label="Service location map"
        className="size-full"
      />
      {failedTiles >= 4 && (
        <p className="pointer-events-none absolute inset-x-3 top-3 rounded-xl bg-royal-deep/85 px-3 py-2 text-center text-[11px] font-medium text-white">
          Map tiles are unavailable right now. The location pin and coordinates still work.
        </p>
      )}
    </div>
  );
}
