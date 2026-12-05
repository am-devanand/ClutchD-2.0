"use client";

/**
 * History.
 *
 * Closed bookings with their server-computed invoice amount, payment state and
 * review state. The API is authoritative: a booking without an invoice shows
 * "no invoice issued" and a booking without a review shows "not reviewed yet".
 * Nothing here creates a payment or a review.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Booking, Review, Vehicle } from "@clutchd/contracts";
import { bookingStatusLabel, getIssueTag, getService, labelFor } from "@clutchd/domain";
import { api, asList } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatDate, formatMoney } from "@/lib/format";
import { bookingAmountPaise } from "@/lib/booking";
import { CustomerScreen } from "@/components/app/app-shell";
import { vehicleTitle } from "@/components/app/cards";
import {
  Badge,
  ButtonLink,
  Card,
  Chip,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  Stat,
  StatusBadge,
} from "@/components/ui";
import {
  ArrowIcon,
  CheckIcon,
  ClockIcon,
  DocIcon,
  HistoryIcon,
  StarIcon,
  WrenchIcon,
} from "@/components/icons";

type Filter = "all" | "completed" | "cancelled";

export default function HistoryPage() {
  return (
    <CustomerScreen>
      <HistoryScreen />
    </CustomerScreen>
  );
}

function HistoryScreen() {
  const { t, locale } = useI18n();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [reviews, setReviews] = useState<Record<string, Review | null>>({});
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      api.get<Booking[]>("/api/v1/bookings?as_role=customer&limit=100").then(asList<Booking>),
      api.get<Vehicle[]>("/api/v1/vehicles").then(asList<Vehicle>).catch(() => [] as Vehicle[]),
    ])
      .then(([list, vehicleList]) => {
        if (!active) return;
        setBookings(list);
        setVehicles(vehicleList);
      })
      .catch(() => {
        if (!active) return;
        setBookings([]);
        setError(t("errors.generic"));
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey]);

  const closed = useMemo(
    () =>
      (bookings ?? []).filter(
        (booking) => booking.status === "completed" || booking.status === "cancelled",
      ),
    [bookings],
  );

  // Reviews are optional and only exist for completed jobs. A missing review is
  // an expected 404, so a failure simply leaves the row as "not reviewed".
  useEffect(() => {
    let active = true;
    const completed = closed.filter((booking) => booking.status === "completed");
    if (completed.length === 0) return;
    (async () => {
      const entries = await Promise.all(
        completed.slice(0, 20).map(async (booking) => {
          try {
            const review = await api.get<Review>(`/api/v1/bookings/${booking.id}/review`);
            return [booking.id, review] as const;
          } catch {
            return [booking.id, null] as const;
          }
        }),
      );
      if (active) setReviews(Object.fromEntries(entries));
    })();
    return () => {
      active = false;
    };
  }, [closed]);

  const visible = useMemo(() => {
    if (filter === "all") return closed;
    return closed.filter((booking) => booking.status === filter);
  }, [closed, filter]);

  const spendPaise = useMemo(
    () =>
      closed.reduce((total, booking) => total + (bookingAmountPaise(booking) ?? 0), 0),
    [closed],
  );

  const vehiclesServiced = useMemo(
    () => new Set(closed.map((booking) => booking.vehicle_id)).size,
    [closed],
  );

  const localeTag = locale === "ta" ? "ta-IN" : "en-IN";

  function bookingTitle(booking: Booking) {
    const tag = getIssueTag(booking.issue_tag);
    if (tag) return labelFor(tag, locale);
    const service = getService(booking.service_id);
    if (service) return labelFor(service, locale);
    return t("booking.issue");
  }

  return (
    <div className="app-width space-y-4 py-4">
      <header>
        <p className="eyebrow">{t("app.nav.history")}</p>
        <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">{t("history.title")}</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{t("history.subtitle")}</p>
      </header>

      {closed.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          <Stat label={t("history.summary.total")} value={closed.length} />
          <Stat label={t("history.summary.spent")} value={formatMoney(spendPaise)} />
          <Stat label={t("history.summary.vehicles")} value={vehiclesServiced} />
        </div>
      )}

      <div className="flex items-center gap-1.5">
        {(["all", "completed", "cancelled"] as const).map((value) => (
          <Chip key={value} active={filter === value} onClick={() => setFilter(value)}>
            {value === "all"
              ? t("history.filter.all")
              : value === "completed"
                ? t("history.filter.completed")
                : t("history.filter.cancelled")}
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

      {bookings === null ? (
        !error && <LoadingBlock label={t("common.loading")} />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<HistoryIcon className="size-6" />}
          title={t("history.empty.title")}
          body={t("history.empty.body")}
          action={
            <ButtonLink href="/service">
              {t("nav.book")} <ArrowIcon className="size-4" />
            </ButtonLink>
          }
        />
      ) : (
        <div className="space-y-3">
          {visible.map((booking) => {
            const vehicle = vehicles.find((item) => item.id === booking.vehicle_id) ?? null;
            const amount = bookingAmountPaise(booking);
            const review = reviews[booking.id];
            return (
              <Card key={booking.id} className="p-4" data-testid="history-card">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-[14.5px] font-semibold leading-tight text-ink">
                      {bookingTitle(booking)}
                    </h2>
                    <p className="metric mt-0.5 text-[10.5px] text-ink-faint">
                      #{booking.id.slice(0, 8)} ·{" "}
                      {formatDate(booking.completed_at ?? booking.created_at, localeTag)}
                    </p>
                  </div>
                  <StatusBadge
                    status={booking.status}
                    label={bookingStatusLabel(booking.status, locale)}
                  />
                </div>

                <div className="mt-2.5 grid gap-2 rounded-2xl bg-white/60 p-2.5 text-[11px] sm:grid-cols-2">
                  <div className="flex items-start gap-1.5">
                    <DocIcon className="mt-0.5 size-3.5 shrink-0 text-ink-faint" />
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-faint">{t("history.invoice")}</p>
                      <p className="metric truncate font-semibold text-ink">
                        {amount === null ? t("history.noInvoice") : formatMoney(amount)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-1.5">
                    <StarIcon className="mt-0.5 size-3.5 shrink-0 text-ink-faint" />
                    <div className="min-w-0">
                      <p className="text-[10px] text-ink-faint">{t("history.review")}</p>
                      <p className="truncate font-semibold text-ink">
                        {review
                          ? t("history.rate", { rating: review.rating })
                          : booking.status === "completed"
                            ? t("history.noReview")
                            : "—"}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {vehicle && (
                    <Badge tone="neutral" className="max-w-full">
                      <span className="truncate">{vehicleTitle(vehicle)}</span>
                    </Badge>
                  )}
                  {booking.status === "completed" && !review && (
                    <Badge tone="warning">
                      <ClockIcon className="size-2.5" /> {t("history.noReview")}
                    </Badge>
                  )}
                  {booking.status === "completed" && review && (
                    <Badge tone="success">
                      <CheckIcon className="size-2.5" /> {t("history.review")}
                    </Badge>
                  )}
                  <Link
                    href={`/bookings/${booking.id}`}
                    className="ms-auto inline-flex min-h-9 items-center gap-1.5 rounded-full bg-royal px-3.5 text-[11px] font-semibold text-white"
                  >
                    {t("history.openJob")} <ArrowIcon className="size-3.5" />
                  </Link>
                  {booking.issue_tag && (
                    <Link
                      href={`/service?issue=${booking.issue_tag}`}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[11px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
                    >
                      <WrenchIcon className="size-3.5" /> {t("history.bookAgain")}
                    </Link>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
