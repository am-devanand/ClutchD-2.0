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

      map.on("moveend", () => {
        const point = map!.getCenter();
        onCenterChangeRef.current?.({ lat: Number(point.lat.toFixed(6)), lon: Number(point.lng.toFixed(6)) });
      });

      dispose = () => {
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
        if (!cancelled) map?.invalidateSize();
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
    map.setView([center.lat, center.lon], map.getZoom(), { animate: true, duration: 0.45 });
  }, [center.lat, center.lon]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || map.getZoom() === zoom) return;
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
