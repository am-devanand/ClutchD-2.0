"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Booking, Vehicle } from "@clutchd/contracts";
import { bookingStatusLabel, getIssueTag, getService, labelFor } from "@clutchd/domain";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { api, errorMessage } from "@/lib/api";
import { bookingAmountPaise, vehicleLabel } from "@/lib/booking";
import { formatDate, formatMoney } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import { Card, EmptyState, ErrorNotice, LoadingBlock, PageHeader, StatusBadge } from "@/components/ui";
import { ArrowIcon, CarIcon, GarageIcon, PinIcon, ShieldIcon, SparkIcon, WrenchIcon } from "@/components/icons";

export default function DashboardPage() {
  return (
    <AuthGuard>
      <Dashboard />
    </AuthGuard>
  );
}

function Dashboard() {
  const { user } = useSession();
  const { t, locale } = useI18n();
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const [vehicleList, bookingList] = await Promise.all([
        api.get<Vehicle[]>("/api/v1/vehicles"),
        api.get<Booking[]>("/api/v1/bookings?as_role=customer&limit=5"),
      ]);
      setVehicles(vehicleList);
      setBookings(bookingList);
    } catch (caught) {
      setError(errorMessage(caught, t));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const isAdmin = Boolean(user?.roles?.includes("admin"));
  const cards = [
    {
      href: "/garage",
      title: t("dashboard.card.garage.title"),
      body: t("dashboard.card.garage.body"),
      icon: GarageIcon,
      meta: vehicles === null ? "…" : `${vehicles.length} ${t("garage.vehicleCount")}`,
    },
    {
      href: "/garages",
      title: t("dashboard.card.garages.title"),
      body: t("dashboard.card.garages.body"),
      icon: PinIcon,
      meta: t("nav.garages"),
    },
    {
      href: "/book",
      title: t("dashboard.card.book.title"),
      body: t("dashboard.card.book.body"),
      icon: WrenchIcon,
      meta: t("home.eyebrow"),
    },
    {
      href: "/provider",
      title: t("dashboard.card.provider.title"),
      body: t("dashboard.card.provider.body"),
      icon: SparkIcon,
      meta: user?.roles?.filter((role) => role !== "customer").join(" · ") || t("dashboard.setUp"),
    },
  ];
  if (isAdmin) {
    cards.push({
      href: "/admin",
      title: t("dashboard.card.admin.title"),
      body: t("dashboard.card.admin.body"),
      icon: ShieldIcon,
      meta: t("admin.title"),
    });
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={user ? `${t("dashboard.title")}, ${user.full_name.split(" ")[0]}` : t("dashboard.title")}
        body={t("dashboard.subtitle")}
        actions={
          <Link href="/book" className="inline-flex items-center gap-2 rounded-full bg-terracotta px-5 py-2.5 text-sm font-semibold text-[#fff8ef] hover:bg-terracotta-dark">
            {t("nav.book")} <ArrowIcon className="size-4" />
          </Link>
        }
      />

      {error && <div className="mt-6"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}

      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <Link key={card.href} href={card.href} className="group">
            <Card className="h-full p-5 transition-colors group-hover:border-ink/35">
              <div className="flex items-start justify-between">
                <span className="grid size-10 place-items-center rounded-xl bg-paper-deep text-ink">
                  <card.icon className="size-5" />
                </span>
                <ArrowIcon className="size-4 text-ink-faint transition-transform group-hover:translate-x-1 group-hover:text-ink" />
              </div>
              <h2 className="mt-4 text-xl leading-tight">{card.title}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{card.body}</p>
              <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-faint">{card.meta}</p>
            </Card>
          </Link>
        ))}
      </div>

      <section className="mt-12">
        <div className="flex items-end justify-between gap-4">
          <h2 className="text-2xl">{t("dashboard.recent")}</h2>
          <Link href="/bookings" className="text-sm font-semibold text-terracotta hover:underline">
            {t("bookings.title")} →
          </Link>
        </div>
        <div className="mt-4 space-y-3">
          {bookings === null ? (
            error ? null : <LoadingBlock label={t("common.loading")} />
          ) : bookings.length === 0 ? (
            <EmptyState
              title={t("dashboard.noBookings")}
              action={
                <Link href="/garage" className="inline-flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-semibold text-paper hover:bg-ink-soft">
                  <CarIcon className="size-4" /> {t("nav.garage")}
                </Link>
              }
            />
          ) : (
            bookings.map((booking) => {
              const tag = getIssueTag(booking.issue_tag);
              const service = getService(booking.service_id);
              const title = tag
                ? labelFor(tag, locale)
                : service
                  ? labelFor(service, locale)
                  : t("booking.issue");
              const amount = bookingAmountPaise(booking);
              const vehicle = vehicleLabel(vehicles, booking.vehicle_id);
              return (
                <Link key={booking.id} href={`/bookings/${booking.id}`} className="group block">
                  <Card className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 transition-colors group-hover:border-ink/35">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                        #{booking.id.slice(0, 8)} · {title}
                        <StatusBadge status={booking.status} label={bookingStatusLabel(booking.status, locale)} />
                      </p>
                      <p className="mt-1 text-xs text-ink-faint">
                        {formatDate(booking.created_at, locale === "ta" ? "ta-IN" : "en-IN")} ·{" "}
                        {vehicle ?? booking.address ?? t("home.eyebrow")}
                      </p>
                    </div>
                    <div className="flex items-center gap-4">
                      {amount === null ? (
                        <span className="text-xs font-semibold text-ink-faint">{t("bookings.estimate")}</span>
                      ) : (
                        <span className="font-display text-lg">{formatMoney(amount)}</span>
                      )}
                      <ArrowIcon className="size-4 text-ink-faint transition-transform group-hover:translate-x-1" />
                    </div>
                  </Card>
                </Link>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
