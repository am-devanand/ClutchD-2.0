"use client";

/**
 * The ClutchD location sheet.
 *
 * Renders the map in one of two modes:
 *  - `preview` — a fixed-height interactive card on the dashboard.
 *  - `expanded` — a full-screen map with a draggable glass bottom sheet.
 *
 * Expansion can be triggered by the expand control (a real button) or by an
 * upward swipe on the map. Collapse is triggered by the collapse control, an
 * Escape key press, or a downward swipe on the grabber or the sheet header.
 *
 * Gesture handling is deliberately simple and predictable:
 *  - a swipe is measured on `pointermove` and committed on release, because a
 *    touch `pointerup` reports no usable coordinates of its own,
 *  - a swipe only counts after 56px of travel in one direction,
 *  - the map keeps its own drag when the gesture starts on the map body, so
 *    panning the map never accidentally opens the sheet,
 *  - the grabber/header strip and the preview's swipe layer are the only
 *    surfaces that carry the open/close gesture, so a sheet drag never fights
 *    a map pan,
 *  - a gesture that travels less than the threshold, or lasts longer than a
 *    second, does nothing at all.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { coordLabel, type Coords, type GeolocationState } from "@/lib/location";
import type { ProviderMatch } from "@clutchd/contracts";
import { formatDistance } from "@/lib/format";
import { Button, Chip, Spinner } from "@/components/ui";
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CollapseIcon,
  CrosshairIcon,
  ExpandIcon,
  MapIcon,
  PinIcon,
  SearchIcon,
  StarIcon,
  XIcon,
} from "@/components/icons";
import { MapEngine } from "./map-engine";

export type MapMode = "preview" | "expanded";

export interface MapSheetProps {
  mode: MapMode;
  onExpand: () => void;
  onCollapse: () => void;

  center: Coords;
  zoom: number;
  onCenterChange: (coords: Coords) => void;

  service: Coords;
  address: string;
  onAddressChange: (address: string) => void;

  device: Coords | null;
  locationState: GeolocationState;
  onLocate: () => void;
  onConfirm?: () => void;

  providers: readonly ProviderMatch[] | null;
  providersLoading?: boolean;
  selectedProvider?: ProviderMatch | null;
  onProviderSelect?: (provider: ProviderMatch | null) => void;

  /** Preview height in px; ignored when expanded. */
  previewHeight?: number;
  /**
   * True while another surface (the full-screen overlay) owns the map. The
   * preview keeps its card and layout but stops rendering a Leaflet instance,
   * so exactly one interactive map is ever alive.
   */
  suspended?: boolean;
  className?: string;
}

interface SearchResult {
  label: string;
  lat: number;
  lon: number;
}

interface NominatimHit {
  display_name?: string;
  lat?: string;
  lon?: string;
}

/** Normalised search results: OSM place names, plus any known providers. */
function searchProviders(
  query: string,
  providers: readonly ProviderMatch[] | null,
): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return (providers ?? [])
    .filter((provider) => provider.display_name.toLowerCase().includes(q))
    .slice(0, 4)
    .map((provider) => ({
      label: provider.display_name,
      lat: provider.base_lat,
      lon: provider.base_lon,
    }));
}

export function MapSheet({
  mode,
  onExpand,
  onCollapse,
  center,
  zoom,
  onCenterChange,
  service,
  address,
  onAddressChange,
  device,
  locationState,
  onLocate,
  onConfirm,
  providers,
  providersLoading = false,
  selectedProvider,
  onProviderSelect,
  previewHeight = 200,
  suspended = false,
  className = "",
}: MapSheetProps) {
  const { t } = useI18n();
  const expanded = mode === "expanded";
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addressDraft, setAddressDraft] = useState(address);
  const [editingAddress, setEditingAddress] = useState(false);
  const gestureStart = useRef<{ y: number; ts: number } | null>(null);
  /** Latest pointer position during a swipe; see `onGestureEnd`. */
  const gestureLast = useRef<number | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setAddressDraft(address);
  }, [address]);

  // Lock the page scroll while the full-screen map is open.
  useEffect(() => {
    if (!expanded) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCollapse();
        return;
      }
      if (event.key !== "Tab") return;
      // The overlay is a modal surface over the whole app: keep Tab inside it,
      // so a keyboard user never lands on the page underneath.
      const root = overlayRef.current;
      if (!root) return;
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !root.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, onCollapse]);

  // Move focus into the overlay when it opens, and hand it back to whatever
  // opened it (the "Expand map" control) when it closes.
  useEffect(() => {
    if (!expanded) return;
    // The preview's own expand buttons are the natural place to hand focus back
    // to; `document.activeElement` is not reliable here because the preview
    // unmounts while the overlay is open.
    const opener =
      document.querySelector<HTMLElement>("[data-map-opener]") ??
      (document.activeElement as HTMLElement | null);
    const root = overlayRef.current;
    if (root) {
      const target =
        root.querySelector<HTMLElement>("[data-map-initial-focus]") ??
        root.querySelector<HTMLElement>("button");
      target?.focus();
    }
    return () => {
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, [expanded]);

  const runSearch = useCallback(
    async (raw: string) => {
      const q = raw.trim();
      if (q.length < 2) {
        setResults([]);
        return;
      }
      setSearching(true);
      setSearchError(null);
      // Known providers are local and instant; place names come from the
      // same-origin geocoder proxy (see `app/api/geocode/route.ts`) so the
      // customer's query never goes straight to a third party.
      const local = searchProviders(q, providers);
      try {
        const response = await fetch(
          `/api/geocode?q=${encodeURIComponent(q)}`,
          { headers: { Accept: "application/json" } },
        );
        if (!response.ok) throw new Error("search_failed");
        const payload = (await response.json()) as {
          results?: NominatimHit[];
          degraded?: boolean;
        };
        const hits = Array.isArray(payload.results) ? payload.results : [];
        const remote: SearchResult[] = hits
          .map((hit) => ({
            label: hit.display_name ?? "",
            lat: Number(hit.lat),
            lon: Number(hit.lon),
          }))
          .filter((hit) => hit.label && Number.isFinite(hit.lat) && Number.isFinite(hit.lon));
        setResults([...local, ...remote].slice(0, 6));
        setSearchError(payload.degraded ? t("map.searchError") : null);
      } catch {
        // A network failure must not wipe the local matches or throw.
        setResults(local);
        setSearchError(t("map.searchError"));
      } finally {
        setSearching(false);
      }
    },
    [providers, t],
  );

  function chooseResult(result: SearchResult) {
    onCenterChange({ lat: result.lat, lon: result.lon });
    onAddressChange(result.label.split(",").slice(0, 3).join(", "));
    setQuery("");
    setResults([]);
    setEditingAddress(false);
  }

  function useMyLocation() {
    onLocate();
    setEditingAddress(false);
  }

  function saveAddress() {
    const value = addressDraft.trim();
    if (value) onAddressChange(value);
    setEditingAddress(false);
  }

  // ── Swipe gestures (touch + pen) ──────────────────────────────────────
  //
  // `pointerdown` starts the record; every `pointermove` updates the latest
  // point; release decides. Reading `clientY` from `pointerup` is not reliable
  // for touch — browsers may report 0 there — which made a real swipe silently
  // do nothing.
  const SWIPE_COMMIT_PX = 56;
  const SWIPE_MAX_MS = 900;

  function onGestureStart(event: React.PointerEvent) {
    if (event.pointerType === "mouse") return;
    gestureStart.current = { y: event.clientY, ts: Date.now() };
    gestureLast.current = event.clientY;
  }

  function onGestureMove(event: React.PointerEvent) {
    if (event.pointerType === "mouse") return;
    if (gestureStart.current) gestureLast.current = event.clientY;
  }

  function onGestureEnd(event: React.PointerEvent) {
    if (event.pointerType === "mouse") return;
    const start = gestureStart.current;
    gestureStart.current = null;
    if (!start) return;
    // Prefer the tracked move position; fall back to the release point.
    const end = gestureLast.current ?? event.clientY;
    gestureLast.current = null;
    const dy = end - start.y;
    const dt = Date.now() - start.ts;
    if (dt > SWIPE_MAX_MS) return;
    if (dy <= -SWIPE_COMMIT_PX && !expanded) onExpand();
    if (dy >= SWIPE_COMMIT_PX && expanded) onCollapse();
  }

  const permissionNotice =
    locationState === "denied"
      ? t("map.permissionDenied")
      : locationState === "unsupported"
        ? t("map.permissionUnsupported")
        : locationState === "error"
          ? t("map.locationError")
          : null;

  const mapBlock = (
    <MapEngine
      center={center}
      zoom={zoom}
      servicePoint={service}
      devicePoint={device}
      providers={providers}
      interactive={expanded}
      onCenterChange={onCenterChange}
      onProviderSelect={(provider) => onProviderSelect?.(provider)}
      className={expanded ? "" : "pointer-events-none"}
    />
  );

  // ── Preview mode ─────────────────────────────────────────────────────
  if (!expanded) {
    return (
      <section
        aria-labelledby={titleId}
        className={`relative overflow-hidden rounded-[var(--radius-card)] border border-white/70 bg-white/60 shadow-[var(--shadow-float)] backdrop-blur-md ${className}`.trim()}
      >
        {/* `touch-none` dedicates vertical drags on the preview to the expand
            gesture. Without it the browser would scroll the page instead and
            the swipe would never reach the sheet. */}
        <div
          style={{ height: previewHeight }}
          className="relative touch-none"
          onPointerDown={onGestureStart}
          onPointerMove={onGestureMove}
          onPointerUp={onGestureEnd}
          onPointerCancel={() => {
            gestureStart.current = null;
            gestureLast.current = null;
          }}
          data-testid="map-preview"
        >
          <div aria-hidden className="absolute inset-0">
            {suspended ? (
              <div className="size-full bg-[radial-gradient(120%_100%_at_50%_0%,#eaf2ff_0%,#cfe0f8_60%,#b9d0ef_100%)]" />
            ) : (
              mapBlock
            )}
          </div>
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_120%,rgba(7,27,60,0.42),transparent_65%)]"
          />
          <h2 id={titleId} className="sr-only">
            {t("map.previewTitle")}
          </h2>

          <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-3">
            <span className="inline-flex max-w-[74%] items-center gap-1.5 rounded-full bg-white/90 px-3 py-1.5 text-[11px] font-semibold text-royal shadow-sm backdrop-blur">
              <PinIcon className="size-3.5 text-electric" />
              <span className="truncate">{address || t("map.chooseLocation")}</span>
            </span>
            <button
              type="button"
              onClick={onExpand}
              aria-label={t("map.expand")}
              data-map-opener
              className="grid size-10 place-items-center rounded-full bg-white/92 text-royal shadow-[var(--shadow-float)] backdrop-blur transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <ExpandIcon className="size-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={onExpand}
            className="group absolute inset-x-0 bottom-0 flex min-h-14 items-center justify-between gap-3 bg-[linear-gradient(180deg,rgba(7,27,60,0)_0%,rgba(7,27,60,0.72)_45%,rgba(7,27,60,0.9)_100%)] px-4 pb-3.5 pt-9 text-left"
          >
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-[#9fc0ff]">
                <MapIcon className="size-3.5" /> {t("map.previewEyebrow")}
              </span>
              <span className="mt-0.5 block truncate text-sm font-semibold text-white">
                {t("map.swipeHint")}
              </span>
            </span>
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/95 text-royal transition-transform group-hover:-translate-y-0.5">
              <ArrowUpIcon className="size-4" />
            </span>
          </button>
        </div>
      </section>
    );
  }

  // ── Expanded mode ───────────────────────────────────────────────────
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      ref={overlayRef}
      data-testid="map-overlay"
      className="fixed inset-0 z-[70] animate-fade bg-royal-deep"
    >
      <h2 id={titleId} className="sr-only">
        {t("map.expandedTitle")}
      </h2>
      <div className="absolute inset-0">{mapBlock}</div>

      {/* Top controls */}
      <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onCollapse}
          aria-label={t("map.collapse")}
          className="grid size-11 place-items-center rounded-full bg-white/92 text-royal shadow-[var(--shadow-float)] backdrop-blur transition-transform active:scale-95"
        >
          <CollapseIcon className="size-4.5" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="relative">
            <label htmlFor="map-search" className="sr-only">
              {t("map.searchLabel")}
            </label>
            <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
            <input
              id="map-search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                void runSearch(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  if (results[0]) chooseResult(results[0]);
                  else void runSearch(query);
                }
              }}
              placeholder={t("map.searchPlaceholder")}
              className="min-h-11 w-full rounded-full border border-white/70 bg-white/92 pe-10 ps-9 text-sm text-ink shadow-[var(--shadow-float)] backdrop-blur placeholder:text-ink-faint focus:outline-none focus-visible:ring-2 focus-visible:ring-electric/50"
              autoComplete="off"
            />
            {searching ? (
              <Spinner className="absolute end-3 top-1/2 size-4 -translate-y-1/2 text-electric" />
            ) : query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setResults([]);
                }}
                aria-label={t("map.clearSearch")}
                className="absolute end-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-faint hover:text-ink"
              >
                <XIcon className="size-4" />
              </button>
            ) : null}
          </div>

          {results.length > 0 && (
            <ul className="glass-strong max-h-56 overflow-y-auto rounded-2xl p-1.5 text-sm">
              {results.map((result) => (
                <li key={`${result.label}-${result.lat}-${result.lon}`}>
                  <button
                    type="button"
                    onClick={() => chooseResult(result)}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-ink hover:bg-electric-soft/70"
                  >
                    <PinIcon className="size-4 shrink-0 text-electric" />
                    <span className="line-clamp-2 text-[13px]">{result.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {searchError && (
            <p className="rounded-full bg-white/90 px-3 py-1.5 text-[11px] font-medium text-warn shadow">
              {searchError}
            </p>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2" aria-hidden />

      {/* Draggable glass bottom sheet */}
      <div
        data-testid="map-sheet"
        className="animate-sheet absolute inset-x-0 bottom-0 mx-auto max-w-2xl rounded-t-[var(--radius-sheet)] border border-white/70 bg-white/78 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-24px_60px_-20px_rgba(7,27,60,0.5)] backdrop-blur-xl"
      >
        <div
          role="button"
          tabIndex={0}
          aria-label={t("map.collapse")}
          onClick={onCollapse}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onCollapse();
            }
          }}
          onPointerDown={onGestureStart}
          onPointerMove={onGestureMove}
          onPointerUp={onGestureEnd}
          onPointerCancel={() => {
            gestureStart.current = null;
            gestureLast.current = null;
          }}
          className="mx-auto flex w-full touch-none cursor-grab flex-col items-center gap-1 pt-2.5"
        >
          <span className="h-1.5 w-11 rounded-full bg-ink/20" aria-hidden />
          <ChevronDownIcon className="size-4 text-ink-faint" aria-hidden />
        </div>

        <div className="max-h-[58vh] overflow-y-auto overscroll-contain px-4 pb-2 pt-1">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-electric-soft text-electric">
              <PinIcon className="size-4.5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-ink-faint">
                {t("map.serviceLocation")}
              </p>
              {editingAddress ? (
                <div className="mt-1 flex items-center gap-2">
                  <label htmlFor="map-address" className="sr-only">
                    {t("book.address")}
                  </label>
                  <input
                    id="map-address"
                    value={addressDraft}
                    onChange={(event) => setAddressDraft(event.target.value)}
                    placeholder={t("book.placeholder.address")}
                    className="min-h-10 w-full rounded-xl border border-line-strong bg-white px-3 text-sm focus:border-electric focus:outline-none"
                  />
                  <Button
                    size="sm"
                    onClick={saveAddress}
                    type="button"
                    aria-label={t("common.save")}
                  >
                    <CheckIcon className="size-4" />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingAddress(true)}
                  className="mt-0.5 block max-w-full truncate text-left text-[15px] font-semibold text-ink underline-offset-4 hover:underline"
                >
                  {address || t("map.chooseLocation")}
                </button>
              )}
              <p className="metric mt-0.5 text-[11px] text-ink-faint">
                {coordLabel(service)}
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={useMyLocation}
              loading={locationState === "locating"}
            >
              <CrosshairIcon className="size-4" /> {t("map.useMyLocation")}
            </Button>
            <Chip
              active={Boolean(device)}
              onClick={() => {
                if (device) onCenterChange(device);
              }}
              className="pointer-events-auto"
            >
              {device ? t("map.gpsActive") : t("map.gpsIdle")}
            </Chip>
          </div>

          {permissionNotice && (
            <p
              role="status"
              className="mt-3 rounded-xl border border-warn/25 bg-warn-soft px-3 py-2 text-[12px] leading-relaxed text-warn"
            >
              {permissionNotice}
            </p>
          )}

          <div className="mt-4 flex items-center justify-between gap-2">
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-ink-faint">
              {t("map.nearby")}
            </p>
            {providersLoading && <Spinner className="size-3.5 text-electric" />}
          </div>

          <ul className="mt-2 space-y-2" data-testid="map-provider-list">
            {(providers ?? []).length === 0 && !providersLoading ? (
              <li className="rounded-xl border border-dashed border-line-strong bg-white/50 px-3 py-4 text-center text-[12px] text-ink-faint">
                {t("map.noNearby")}
              </li>
            ) : (
              (providers ?? []).map((provider) => {
                const active = selectedProvider?.id === provider.id;
                return (
                  <li key={provider.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onProviderSelect?.(active ? null : provider);
                        if (!active) {
                          onCenterChange({ lat: provider.base_lat, lon: provider.base_lon });
                        }
                      }}
                      aria-pressed={active}
                      className={`flex w-full items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? "border-electric/40 bg-electric-soft/70"
                          : "border-line/80 bg-white/70 hover:border-electric/30"
                      }`}
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-royal text-white">
                        <MapIcon className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-ink">
                          {provider.display_name}
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-faint">
                          <span className="metric">{formatDistance(provider.distance_m)}</span>
                          <span aria-hidden>·</span>
                          <span>{providerKindText(provider.kind, t)}</span>
                          <span aria-hidden>·</span>
                          <span className="inline-flex items-center gap-0.5">
                            <StarIcon className="size-3 fill-electric text-electric" />
                            <span className="metric">{provider.rating.toFixed(1)}</span>
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          <p className="mt-3 flex items-center gap-2 text-[11px] text-ink-faint">
            <CrosshairIcon className="size-3.5" /> {t("map.dragHint")}
          </p>

          {onConfirm && (
            <Button type="button" size="lg" onClick={onConfirm} className="mt-3 w-full">
              <CheckIcon className="size-4" /> {t("map.confirm")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Provider kinds must always render through the canonical taxonomy label.
 * Falling back to `humanise(kind)` would print a raw `physical_garage` on a
 * Tamil screen, so an unknown kind renders an empty string instead.
 */
function providerKindText(
  kind: string,
  t: (key: import("@/locales/en").TranslationKey) => string,
): string {
  if (kind === "mechanic") return t("map.kind.mechanic");
  if (kind === "virtual_garage") return t("map.kind.virtualGarage");
  if (kind === "physical_garage") return t("map.kind.garage");
  return "";
}
