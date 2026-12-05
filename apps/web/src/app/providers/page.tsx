"use client";

/**
 * Nearby providers.
 *
 * A customer-facing list of the same verified providers the map plots, from
 * `GET /api/v1/providers/search`. Selecting "Book" starts the normal service
 * request — the platform never locks a customer to one workshop.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ProviderMatch } from "@clutchd/contracts";
import { getExpertise, labelFor } from "@clutchd/domain";
import { useI18n } from "@/lib/i18n";
import { formatDistance } from "@/lib/format";
import { CustomerScreen, useAppShell } from "@/components/app/app-shell";
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  SkeletonCard,
} from "@/components/ui";
import {
  ArrowIcon,
  MapIcon,
  PhoneIcon,
  PinIcon,
  ShieldIcon,
  StarIcon,
  WrenchIcon,
} from "@/components/icons";

type KindFilter = "all" | "mechanic" | "physical_garage" | "virtual_garage";

export default function ProvidersPage() {
  return (
    <CustomerScreen>
      <ProvidersScreen />
    </CustomerScreen>
  );
}

function ProvidersScreen() {
  const { t, locale } = useI18n();
  const shell = useAppShell();
  const [items, setItems] = useState<ProviderMatch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<KindFilter>("all");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    setItems(null);
    const params = new URLSearchParams({
      lat: String(shell.center.lat),
      lon: String(shell.center.lon),
      limit: "30",
    });
    if (filter !== "all") params.set("kind", filter);
    fetchProviders(params.toString())
      .then((list) => {
        if (active) setItems(list);
      })
      .catch(() => {
        if (active) {
          setItems([]);
          setError(t("providers.empty.body"));
        }
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shell.center.lat, shell.center.lon, filter, reloadKey]);

  return (
    <div className="app-width space-y-4 py-4">
      <header>
        <p className="eyebrow">{t("app.nav.service")}</p>
        <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">{t("providers.title")}</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
          {t("providers.subtitle")}
        </p>
      </header>

      <Card className="flex items-center gap-2.5 p-3">
        <PinIcon className="size-4 shrink-0 text-electric" />
        <p className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ink-soft">
          {shell.location.address || t("map.chooseLocation")}
        </p>
        <Button size="xs" variant="secondary" onClick={shell.openMap}>
          <MapIcon className="size-3.5" /> {t("home.app.locationChange")}
        </Button>
      </Card>

      {shell.locationState === "denied" && (
        <p role="status" className="rounded-xl border border-warn/25 bg-warn-soft px-3 py-2 text-[11px] text-warn">
          {t("providers.locationError")}
        </p>
      )}

      <div className="snap-row no-scrollbar -mx-4 px-4">
        {(
          [
            ["all", t("common.all")],
            ["mechanic", t("map.kind.mechanic")],
            ["physical_garage", t("map.kind.garage")],
            ["virtual_garage", t("map.kind.virtualGarage")],
          ] as const
        ).map(([value, label]) => (
          <Chip key={value} active={filter === value} onClick={() => setFilter(value)}>
            {label}
          </Chip>
        ))}
      </div>

      {error && (
        <ErrorNotice
          message={error}
          onRetry={() => setReloadKey((value) => value + 1)}
          retryLabel={t("common.retry")}
        />
      )}

      {items === null ? (
        !error && (
          <div className="space-y-3">
            <LoadingBlock label={t("common.loading")} />
            <SkeletonCard lines={1} />
          </div>
        )
      ) : items.length === 0 ? (
        <EmptyState
          icon={<MapIcon className="size-6" />}
          title={t("providers.empty.title")}
          body={t("providers.empty.body")}
          action={
            <Link
              href="/service"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-royal px-4 text-[12px] font-semibold text-white"
            >
              {t("providers.book")} <ArrowIcon className="size-3.5" />
            </Link>
          }
        />
      ) : (
        <>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
            {t("providers.count", { count: items.length })}
          </p>
          <div className="space-y-3">
            {items.map((provider) => (
              <Card key={provider.id} className="p-4" data-testid="provider-card">
                <div className="flex items-start gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#0f3f9e,#0b2a5b)] text-white">
                    {provider.kind === "mechanic" ? (
                      <WrenchIcon className="size-5" />
                    ) : (
                      <MapIcon className="size-5" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-[14px] font-semibold leading-tight text-ink">
                      {provider.display_name}
                    </h2>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-faint">
                      <span className="inline-flex items-center gap-0.5">
                        <StarIcon className="size-3 fill-electric text-electric" />
                        <span className="metric">{provider.rating.toFixed(1)}</span>
                        <span>({provider.rating_count})</span>
                      </span>
                      <span aria-hidden>·</span>
                      <span className="metric">{formatDistance(provider.distance_m)}</span>
                      <span aria-hidden>·</span>
                      <span>{provider.city}</span>
                    </p>
                    <p className="mt-1 line-clamp-1 text-[11px] text-ink-soft">
                      {provider.address_line ?? t("garages.addressMissing")}
                    </p>
                  </div>
                  {provider.verified && (
                    <Badge tone="success" className="shrink-0">
                      <ShieldIcon className="size-2.5" /> {t("providers.verified")}
                    </Badge>
                  )}
                </div>

                {provider.expertise.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {provider.expertise.slice(0, 4).map((id) => {
                      const expertise = getExpertise(id);
                      return (
                        <Badge key={id} tone="neutral" className="px-2 py-0.5 text-[10px]">
                          {expertise ? labelFor(expertise, locale) : id}
                        </Badge>
                      );
                    })}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Link
                    href="/service"
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[linear-gradient(150deg,#2f6dff,#1b48d1)] px-3.5 text-[11px] font-semibold text-white"
                  >
                    <WrenchIcon className="size-3.5" /> {t("providers.book")}
                  </Link>
                  {provider.phone && (
                    <a
                      href={`tel:${provider.phone}`}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[11px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
                    >
                      <PhoneIcon className="size-3.5" /> {t("providers.call")}
                    </a>
                  )}
                  <span className="ms-auto text-[10.5px] text-ink-faint">
                    {providerKindText(provider.kind, t)}
                  </span>
                </div>
              </Card>
            ))}
          </div>
          <p className="pb-2 text-[10.5px] leading-relaxed text-ink-faint">{t("garages.bookNote")}</p>
        </>
      )}
    </div>
  );
}

function providerKindText(
  kind: string,
  t: (key: import("@/locales/en").TranslationKey) => string,
): string {
  if (kind === "mechanic") return t("map.kind.mechanic");
  if (kind === "virtual_garage") return t("map.kind.virtualGarage");
  if (kind === "physical_garage") return t("map.kind.garage");
  return "";
}

async function fetchProviders(query: string): Promise<ProviderMatch[]> {
  const { api, asList } = await import("@/lib/api");
  const list = await api.get<ProviderMatch[]>(
    `/api/v1/providers/search?${query}`,
  );
  return asList<ProviderMatch>(list);
}
