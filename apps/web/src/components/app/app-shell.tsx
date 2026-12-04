"use client";

/**
 * The customer application shell.
 *
 * Every customer screen renders inside `AppShell`, which owns the pieces that
 * must survive navigation:
 *
 *  - the premium header (greeting, location, notifications, language, account),
 *  - the shared service location (chosen on the map, used by booking),
 *  - the full-screen map overlay, so expanding the map from Home and Service
 *    behaves identically,
 *  - the floating navigation and the PRO control.
 *
 * The map is mounted at the shell level for the same reason: one Leaflet
 * instance, one location, no duplicated fetch logic per screen.
 */

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import type { ProviderMatch, Vehicle } from "@clutchd/contracts";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { AuthGuard } from "@/components/auth-guard";
import { DEFAULT_CITY } from "@/lib/config";
import {
  DEFAULT_LOCATION,
  requestDeviceLocation,
  sameCoord,
  type Coords,
  type GeolocationState,
  type ServiceLocation,
} from "@/lib/location";
import { useNearbyProviders } from "@/lib/providers";
import { greetingKey } from "@/lib/app-nav";
import { MapSheet } from "@/components/map/map-sheet";
import { AppNav } from "@/components/app/app-nav";
import { LoadingBlock } from "@/components/ui";
import { PinIcon, UserIcon } from "@/components/icons";

export interface AppShellContextValue {
  vehicles: Vehicle[] | null;
  vehiclesError: unknown | null;
  reloadVehicles: () => void;

  location: ServiceLocation;
  setLocation: (next: ServiceLocation) => void;

  center: Coords;
  setCenter: (next: Coords) => void;

  device: Coords | null;
  locationState: GeolocationState;
  locateDevice: () => Promise<Coords | null>;

  providers: ProviderMatch[] | null;
  providersLoading: boolean;
  providersError: unknown | null;
  reloadProviders: () => void;

  openMap: () => void;
  closeMap: () => void;
  mapMode: "closed" | "expanded";
}

const AppShellContext = createContext<AppShellContextValue | null>(null);

export function useAppShell(): AppShellContextValue {
  const context = useContext(AppShellContext);
  if (!context) throw new Error("useAppShell must be used inside AppShell");
  return context;
}

export function AppShell({
  children,
  showHeader = true,
}: {
  children: React.ReactNode;
  showHeader?: boolean;
}) {
  const { t, locale, setLocale } = useI18n();
  const { user } = useSession();
  const pathname = usePathname() ?? "";
  const router = useRouter();

  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [vehiclesError, setVehiclesError] = useState<unknown | null>(null);
  const [vehicleNonce, setVehicleNonce] = useState(0);

  const [location, setLocation] = useState<ServiceLocation>(DEFAULT_LOCATION);
  const [center, setCenter] = useState<Coords>(DEFAULT_LOCATION);
  const [device, setDevice] = useState<Coords | null>(null);
  const [locationState, setLocationState] = useState<GeolocationState>("idle");
  const [mapMode, setMapMode] = useState<"closed" | "expanded">("closed");
  const [selectedProvider, setSelectedProvider] = useState<ProviderMatch | null>(null);

  // The home summary and the expanded map read the same list. Fetching it even
  // while the map is collapsed keeps Home honest without a second request
  // pattern; the hook only refetches when the rounded centre actually moves.
  const nearby = useNearbyProviders(center, { limit: 12, enabled: Boolean(user) });

  useEffect(() => {
    if (!user) return;
    let active = true;
    setVehiclesError(null);
    api
      .get<Vehicle[]>("/api/v1/vehicles")
      .then((list) => {
        if (active) setVehicles(list);
      })
      .catch((error) => {
        if (active) {
          setVehiclesError(error);
          setVehicles([]);
        }
      });
    return () => {
      active = false;
    };
  }, [user, vehicleNonce]);

  const reloadVehicles = useCallback(() => setVehicleNonce((value) => value + 1), []);

  const locateDevice = useCallback(async () => {
    setLocationState("locating");
    const result = await requestDeviceLocation();
    if (!result.ok) {
      setLocationState(result.state);
      return null;
    }
    setDevice(result.coords);
    setLocationState("granted");
    setCenter(result.coords);
    setLocation({
      lat: result.coords.lat,
      lon: result.coords.lon,
      address: t("map.gpsActive"),
      fromDevice: true,
    });
    return result.coords;
  }, [t]);

  // One silent location attempt on first mount. A denial is rendered as a
  // notice, never as a blocking modal, and never repeats on every route.
  useEffect(() => {
    let active = true;
    (async () => {
      setLocationState("locating");
      const result = await requestDeviceLocation();
      if (!active) return;
      if (result.ok) {
        setDevice(result.coords);
        setLocationState("granted");
        setCenter((current) =>
          sameCoord(current, DEFAULT_LOCATION) ? result.coords : current,
        );
        setLocation((current) =>
          sameCoord(current, DEFAULT_LOCATION)
            ? {
                lat: result.coords.lat,
                lon: result.coords.lon,
                address: t("map.gpsActive"),
                fromDevice: true,
              }
            : current,
        );
      } else {
        setLocationState(result.state);
      }
    })();
    return () => {
      active = false;
    };
    // Runs once per session; later moves come from the map controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A client-side navigation re-renders the shell rather than remounting it. The
  // near side of the map may have changed while the customer was elsewhere, so
  // refresh the provider list (deduplicated by centre) on each route change.
  useEffect(() => {
    nearby.reload();
    // `nearby.reload` is stable; the path is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  const openMap = useCallback(() => setMapMode("expanded"), []);
  const closeMap = useCallback(() => setMapMode("closed"), []);

  // Keep the confirmed point following the map pin when the customer has not
  // typed an address of their own.
  const handleCenterChange = useCallback(
    (next: Coords) => {
      setCenter(next);
      setLocation((current) =>
        current.fromDevice || sameCoord(current, DEFAULT_LOCATION)
          ? { lat: next.lat, lon: next.lon, address: current.address, fromDevice: false }
          : { ...current, lat: next.lat, lon: next.lon },
      );
    },
    [],
  );

  const value = useMemo<AppShellContextValue>(
    () => ({
      vehicles,
      vehiclesError,
      reloadVehicles,
      location,
      setLocation,
      center,
      setCenter,
      device,
      locationState,
      locateDevice,
      providers: nearby.providers,
      providersLoading: nearby.loading,
      providersError: nearby.error,
      reloadProviders: nearby.reload,
      openMap,
      closeMap,
      mapMode,
    }),
    [
      vehicles,
      vehiclesError,
      reloadVehicles,
      location,
      center,
      device,
      locationState,
      locateDevice,
      nearby.providers,
      nearby.loading,
      nearby.error,
      nearby.reload,
      openMap,
      closeMap,
      mapMode,
    ],
  );

  return (
    <AppShellContext.Provider value={value}>
      <div className="flex min-h-dvh flex-col">
        {showHeader && (
          <AppHeader
            onOpenMap={openMap}
            locationLabel={location.address ?? DEFAULT_CITY}
            locale={locale}
            setLocale={setLocale}
            userName={user?.full_name ?? null}
          />
        )}
        <main className="flex-1 app-bottom-space">{children}</main>
        {mapMode === "expanded" ? null : <AppNav />}
      </div>

      {mapMode === "expanded" && (
        <MapSheet
          mode="expanded"
          onExpand={openMap}
          onCollapse={() => {
            closeMap();
            setSelectedProvider(null);
          }}
          center={center}
          zoom={15}
          onCenterChange={handleCenterChange}
          service={{ lat: location.lat, lon: location.lon }}
          address={location.address ?? ""}
          onAddressChange={(address) => setLocation((current) => ({ ...current, address }))}
          device={device}
          locationState={locationState}
          onLocate={() => void locateDevice()}
          onConfirm={() => {
            closeMap();
            router.push("/service");
          }}
          providers={nearby.providers}
          providersLoading={nearby.loading}
          selectedProvider={selectedProvider}
          onProviderSelect={setSelectedProvider}
        />
      )}
    </AppShellContext.Provider>
  );
}

/**
 * A panel-level error boundary.
 *
 * A render failure in one card (an unexpected shape from a slow API, a browser
 * API that throws) must never blank the whole application. The boundary keeps
 * the header, the navigation and every sibling section mounted, and reports the
 * failure instead of pretending the section is empty.
 */
export class PanelBoundary extends Component<
  { children: ReactNode; fallbackTitle: string; fallbackRetry: string; onRetry?: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Console-only: the browser suite fails the test on an unexpected error, so
    // this stays visible to a developer without leaking details to the user.
    console.error("ClutchD panel failed", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="rounded-[var(--radius-card)] border border-danger/25 bg-danger-soft px-4 py-3 text-sm text-danger"
      >
        <p className="font-semibold">{this.props.fallbackTitle}</p>
        {this.props.onRetry && (
          <button
            type="button"
            onClick={() => {
              this.setState({ failed: false });
              this.props.onRetry?.();
            }}
            className="mt-1.5 font-semibold underline underline-offset-2"
          >
            {this.props.fallbackRetry}
          </button>
        )}
      </div>
    );
  }
}

/**
 * Wraps a customer screen in the shell. `AuthGuard` is reused unchanged, so
 * the existing redirect-to-login-with-return-path behaviour is preserved.
 */
export function CustomerScreen({
  children,
  showHeader = true,
}: {
  children: React.ReactNode;
  showHeader?: boolean;
}) {
  const { loading } = useSession();
  const { t } = useI18n();

  return (
    <AuthGuard>
      {loading ? (
        <div className="app-width py-10">
          <LoadingBlock label={t("common.loading")} />
        </div>
      ) : (
        <AppShell showHeader={showHeader}>{children}</AppShell>
      )}
    </AuthGuard>
  );
}

function AppHeader({
  onOpenMap,
  locationLabel,
  userName,
  locale,
  setLocale,
}: {
  onOpenMap: () => void;
  locationLabel: string;
  userName: string | null;
  locale: "en" | "ta";
  setLocale: (locale: "en" | "ta") => void;
}) {
  const { t } = useI18n();
  const hour = new Date().getHours();
  const greeting = t(greetingKey(hour));
  const firstName = userName?.trim().split(" ")[0] ?? null;

  return (
    <header className="safe-top sticky top-0 z-40 border-b border-white/60 bg-[linear-gradient(180deg,rgba(247,250,255,0.94),rgba(247,250,255,0.78))] backdrop-blur-xl">
      <div className="app-width flex items-center gap-3 py-2.5">
        <Link
          href="/dashboard"
          aria-label={t("brand.name")}
          className="grid size-10 shrink-0 place-items-center rounded-2xl royal-panel text-[15px] font-bold tracking-tight text-white"
        >
          C
        </Link>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] font-semibold text-ink-faint">
            {firstName ? `${greeting}, ${firstName}` : greeting}
          </p>
          <button
            type="button"
            onClick={onOpenMap}
            className="group mt-0.5 flex min-h-8 max-w-full items-center gap-1 rounded-full text-left focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label={`${t("home.app.location")}: ${locationLabel}. ${t("home.app.locationChange")}`}
            data-testid="header-location"
          >
            <PinIcon className="size-3.5 shrink-0 text-electric" />
            <span className="truncate text-[13px] font-semibold text-royal">{locationLabel}</span>
            <span className="text-[11px] font-semibold text-electric opacity-80 group-hover:underline">
              {t("home.app.locationChange")}
            </span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setLocale(locale === "en" ? "ta" : "en")}
            aria-label={t("locale.label")}
            className="inline-flex min-h-9 items-center rounded-full border border-line-strong/70 bg-white/80 px-2.5 text-[11px] font-bold text-ink-soft transition-colors hover:text-royal focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {locale === "en" ? "EN" : "த"}
          </button>
          <Link
            href="/account"
            aria-label={t("account.title")}
            className="grid size-9 place-items-center rounded-full border border-line-strong/70 bg-white/80 text-ink-soft transition-colors hover:text-royal focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            <UserIcon className="size-4" />
          </Link>
        </div>
      </div>
    </header>
  );
}

/** The dashboard map preview. Rendered by the customer screens on demand. */
export function AppMapPreview({
  height = 190,
  onConfirm,
}: {
  height?: number;
  onConfirm?: () => void;
}) {
  const shell = useAppShell();

  return (
    <MapSheet
      mode="preview"
      onExpand={() => shell.openMap()}
      onCollapse={shell.closeMap}
      center={shell.center}
      zoom={14}
      onCenterChange={shell.setCenter}
      service={{ lat: shell.location.lat, lon: shell.location.lon }}
      address={shell.location.address ?? DEFAULT_CITY}
      onAddressChange={(address) => shell.setLocation({ ...shell.location, address })}
      device={shell.device}
      locationState={shell.locationState}
      onLocate={() => void shell.locateDevice()}
      onConfirm={onConfirm}
      providers={null}
      previewHeight={height}
      suspended={shell.mapMode === "expanded"}
    />
  );
}
