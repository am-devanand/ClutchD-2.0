"use client";

/**
 * Schedule.
 *
 * Two groups that come straight from `GET /api/v1/bookings?as_role=customer`:
 * appointments with a future `scheduled_at`, and every other booking in the
 * order the server returned. Nothing is rescheduled from here — the API has no
 * reschedule endpoint, so the screen says so and links to the job instead of
 * faking an update.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Booking, Vehicle } from "@clutchd/contracts";
import { bookingStatusLabel } from "@clutchd/domain";
import { api, asList } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { isActiveBooking } from "@/lib/booking";
import { CustomerScreen } from "@/components/app/app-shell";
import { BookingCard } from "@/components/app/cards";
import {
  ButtonLink,
  Card,
  Chip,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  SectionTitle,
  StatusBadge,
} from "@/components/ui";
import { ArrowIcon, CalendarIcon, ClockIcon } from "@/components/icons";

type Filter = "upcoming" | "past";

export default function SchedulePage() {
  return (
    <CustomerScreen>
      <ScheduleScreen />
    </CustomerScreen>
  );
}

function ScheduleScreen() {
  const { t, locale } = useI18n();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);
    Promise.all([
      api.get<Booking[]>("/api/v1/bookings?as_role=customer&limit=50").then(asList<Booking>),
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

  const localeTag = locale === "ta" ? "ta-IN" : "en-IN";
  const now = Date.now();

  const { upcoming, past } = useMemo(() => {
    const all = bookings ?? [];
    const scheduledUpcoming = all
      .filter(
        (booking) =>
          booking.scheduled_at &&
          new Date(booking.scheduled_at).getTime() > now &&
          booking.status !== "cancelled" &&
          booking.status !== "expired",
      )
      .sort(
        (a, b) => new Date(a.scheduled_at!).getTime() - new Date(b.scheduled_at!).getTime(),
      );
    const upcomingIds = new Set(scheduledUpcoming.map((booking) => booking.id));
    const active = all.filter(
      (booking) => isActiveBooking(booking.status) && !upcomingIds.has(booking.id),
    );
    const rest = all.filter(
      (booking) => !upcomingIds.has(booking.id) && !isActiveBooking(booking.status),
    );
    return { upcoming: [...scheduledUpcoming, ...active], past: rest };
  }, [bookings, now]);

  const visible = filter === "upcoming" ? upcoming : past;

  return (
    <div className="app-width space-y-4 py-4">
      <header>
        <p className="eyebrow">{t("app.nav.schedule")}</p>
        <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">{t("schedule.title")}</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{t("schedule.subtitle")}</p>
      </header>

      <div className="flex items-center gap-1.5">
        <Chip active={filter === "upcoming"} onClick={() => setFilter("upcoming")}>
          <CalendarIcon className="size-3.5" /> {t("schedule.upcoming")}
          {upcoming.length > 0 && <span className="metric ms-0.5">({upcoming.length})</span>}
        </Chip>
        <Chip active={filter === "past"} onClick={() => setFilter("past")}>
          <ClockIcon className="size-3.5" /> {t("schedule.past")}
        </Chip>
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
          icon={<CalendarIcon className="size-6" />}
          title={t("schedule.empty.title")}
          body={t("schedule.empty.body")}
          action={
            <ButtonLink href="/service" size="md">
              {t("schedule.empty.cta")} <ArrowIcon className="size-4" />
            </ButtonLink>
          }
        />
      ) : (
        <div className="space-y-3">
          {filter === "upcoming" && upcoming.length > 0 && (
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">
              {t("schedule.activeTitle")}
            </p>
          )}
          {visible.map((booking) => {
            const vehicle = vehicles.find((item) => item.id === booking.vehicle_id) ?? null;
            return (
              <BookingCard
                key={booking.id}
                booking={booking}
                vehicle={vehicle}
                href={`/bookings/${booking.id}`}
                footer={
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-soft">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <ClockIcon className="size-3.5 text-electric" />
                      {booking.scheduled_at
                        ? t("schedule.scheduledFor", {
                            time: formatDateTime(booking.scheduled_at, localeTag),
                          })
                        : t("schedule.requestedAt", {
                            time: formatDateTime(booking.created_at, localeTag),
                          })}
                    </span>
                    <Link
                      href={`/bookings/${booking.id}`}
                      className="ms-auto inline-flex min-h-8 items-center gap-1 font-semibold text-electric hover:underline"
                    >
                      {t("schedule.viewJob")} <ArrowIcon className="size-3" />
                    </Link>
                  </div>
                }
              />
            );
          })}

          {filter === "upcoming" && (
            <Card tone="surface" className="p-3.5">
              <p className="text-[11px] leading-relaxed text-ink-faint">
                {t("schedule.rescheduleUnavailable")}
              </p>
            </Card>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 rounded-2xl border border-line/80 bg-white/60 px-4 py-3">
        <p className="text-[11.5px] font-medium text-ink-soft">{t("schedule.status.title")}</p>
        <div className="flex flex-wrap gap-1.5">
          {(["searching", "assigned", "in_progress", "completed"] as const).map((status) => (
            <StatusBadge key={status} status={status} label={bookingStatusLabel(status, locale)} />
          ))}
        </div>
      </div>

      <Link
        href="/bookings"
        className="flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-white/70 text-[12px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
      >
        {t("schedule.openBookings")} <ArrowIcon className="size-3.5" />
      </Link>
    </div>
  );
}
