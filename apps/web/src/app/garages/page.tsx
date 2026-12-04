"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { ProviderMatch } from "@clutchd/contracts";
import { api, errorMessage } from "@/lib/api";
import { DEFAULT_CITY, DEFAULT_LAT, DEFAULT_LON } from "@/lib/config";
import { useI18n } from "@/lib/i18n";
import { formatDistance } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  PageHeader,
} from "@/components/ui";
import { ArrowIcon, CheckIcon, PinIcon, StarIcon, WrenchIcon } from "@/components/icons";

export default function GaragesPage() {
  return (
    <AuthGuard>
      <Garages />
    </AuthGuard>
  );
}

function Garages() {
  const { t } = useI18n();
  const [items, setItems] = useState<ProviderMatch[] | null>(null);
  // Keep the raw failure, not a translated string. The message is produced
  // during render so switching language updates an error that is already on
  // screen without refetching or reloading the page.
  const [error, setError] = useState<unknown | null>(null);
  const [coords, setCoords] = useState({ lat: DEFAULT_LAT, lon: DEFAULT_LON });
  const [locating, setLocating] = useState(false);
  const [locationNotice, setLocationNotice] = useState<string | null>(null);

  const load = useCallback(async (lat: number, lon: number) => {
    setError(null);
    try {
      const list = await api.get<ProviderMatch[]>(
        `/api/v1/providers/search?lat=${lat}&lon=${lon}&kind=physical_garage&limit=30`,
      );
      setItems(list);
    } catch (caught) {
      setError(caught);
    }
  }, []);

  const errorText = error ? errorMessage(error, t) : null;

  useEffect(() => {
    void load(coords.lat, coords.lon);
  }, [coords, load]);

  function useCurrentLocation() {
    if (!navigator.geolocation) {
      setLocationNotice(t("book.locationUnsupported"));
      return;
    }
    setLocating(true);
    setLocationNotice(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCoords({
          lat: Number(position.coords.latitude.toFixed(6)),
          lon: Number(position.coords.longitude.toFixed(6)),
        });
        setLocating(false);
      },
      () => {
        setLocationNotice(t("garages.locationError"));
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={t("garages.title")}
        body={t("garages.subtitle")}
        actions={
          <Button variant="secondary" onClick={useCurrentLocation} loading={locating}>
            <PinIcon className="size-4" /> {t("garages.useLocation")}
          </Button>
        }
      />

      {locationNotice && (
        <div
          role="status"
          className="mt-5 rounded-2xl border border-[#c9973c]/35 bg-[#f6e9cd] px-4 py-3 text-sm text-[#7a5410]"
        >
          {locationNotice}
        </div>
      )}

      {errorText && (
        <div className="mt-6">
          <ErrorNotice
            message={errorText}
            onRetry={() => void load(coords.lat, coords.lon)}
            retryLabel={t("common.retry")}
          />
        </div>
      )}

      {items === null && !error ? (
        <div className="mt-8">
          <LoadingBlock label={t("common.loading")} />
        </div>
      ) : items && items.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            title={t("garages.empty.title")}
            body={t("garages.empty.body")}
            action={
              <Link
                href="/book"
                className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper hover:bg-ink-soft"
              >
                {t("garages.book")} <ArrowIcon className="size-4" />
              </Link>
            }
          />
        </div>
      ) : items ? (
        <>
          <p className="mt-5 text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">
            {t("garages.count", { count: items.length })}
          </p>
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            {items.map((provider) => (
              <Card key={provider.id} className="flex h-full flex-col p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl leading-tight">{provider.display_name}</h2>
                    <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-faint">
                      <span className="inline-flex items-center gap-1">
                        <StarIcon className="size-3.5 fill-terracotta text-terracotta" />
                        {provider.rating.toFixed(1)} · {provider.rating_count}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <PinIcon className="size-3.5" />
                        {formatDistance(provider.distance_m)}
                      </span>
                      <span>{provider.city}</span>
                    </p>
                  </div>
                  <Badge tone="success">
                    <CheckIcon className="size-3" /> {t("garages.verified")}
                  </Badge>
                </div>

                <p className="mt-3 text-sm text-ink-soft">
                  {provider.address_line ?? t("garages.addressMissing")}
                </p>
                {provider.description && (
                  <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-ink-soft">
                    {provider.description}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap items-center gap-2 pt-5">
                  <Link
                    href="/book"
                    className="inline-flex items-center gap-2 rounded-full bg-terracotta px-4 py-2 text-xs font-semibold text-[#fff8ef] hover:bg-terracotta-dark"
                  >
                    <WrenchIcon className="size-3.5" /> {t("garages.book")}
                  </Link>
                  {provider.phone && (
                    <a
                      href={`tel:${provider.phone}`}
                      className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-xs font-semibold text-ink-soft hover:border-ink/30 hover:text-ink"
                    >
                      {t("garages.call")}
                    </a>
                  )}
                </div>
              </Card>
            ))}
          </div>
          <p className="mt-6 text-xs leading-relaxed text-ink-faint">{t("garages.bookNote")}</p>
        </>
      ) : null}
    </div>
  );
}
