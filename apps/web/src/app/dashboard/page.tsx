"use client";

/**
 * Customer home.
 *
 * The screen answers four questions in reading order: where am I, is a job
 * running, what do I need, and what is nearby. Every number comes from the API
 * — vehicles, bookings and provider search — and every empty or failed fetch
 * has a state of its own.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Booking } from "@clutchd/contracts";
import { bookingStatusLabel, getIssueTag, issueTags, labelFor } from "@clutchd/domain";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useSession } from "@/lib/session";
import { formatDateTime, formatDistance, formatMoney, formatPaiseRange } from "@/lib/format";
import { bookingAmountPaise, isActiveBooking } from "@/lib/booking";
import { nextReminder } from "@/lib/maintenance";
import { CustomerScreen, AppMapPreview, useAppShell } from "@/components/app/app-shell";
import {
  BookingCard,
  ProviderCard,
  QuickIssueTile,
  VehicleCard,
  vehicleTitle,
} from "@/components/app/cards";
import {
  Badge,
  ButtonLink,
  Card,
  Chip,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  SectionTitle,
  SkeletonCard,
  StatusBadge,
} from "@/components/ui";
import {
  ArrowIcon,
  BellDotIcon,
  CarIcon,
  CheckIcon,
  ClockIcon,
  MapIcon,
  PinIcon,
  PlusIcon,
  ShieldIcon,
  SparkIcon,
  StarIcon,
  WrenchIcon,
} from "@/components/icons";

/** The six most likely problems, in the order customers report them. */
const QUICK_ISSUES = [
  "flat_tire",
  "battery_dead",
  "brake_issue",
  "engine_failure",
  "ac_not_working",
  "oil_leak",
] as const;

export default function HomePage() {
  return (
    <CustomerScreen>
      <HomeScreen />
    </CustomerScreen>
  );
}

function HomeScreen() {
  const { t, locale } = useI18n();
  const { user } = useSession();
  const shell = useAppShell();
  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [bookingsError, setBookingsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .get<Booking[]>("/api/v1/bookings?as_role=customer&limit=20")
      .then((list) => {
        if (active) setBookings(list);
      })
      .catch(() => {
        if (active) {
          setBookings([]);
          setBookingsError(t("errors.generic"));
        }
      });
    return () => {
      active = false;
    };
    // Fetched once per mount; the visible tab poller is not needed on Home.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeJob = useMemo(
    () => (bookings ?? []).find((booking) => isActiveBooking(booking.status)) ?? null,
    [bookings],
  );

  const upcoming = useMemo(() => {
    const now = Date.now();
    return (bookings ?? [])
      .filter(
        (booking) =>
          booking.scheduled_at &&
          new Date(booking.scheduled_at).getTime() > now &&
          booking.status !== "cancelled" &&
          booking.status !== "expired",
      )
      .sort(
        (a, b) =>
          new Date(a.scheduled_at!).getTime() - new Date(b.scheduled_at!).getTime(),
      )[0] ?? null;
  }, [bookings]);

  // A failed garage fetch must never masquerade as an empty garage: an empty
  // list means "no vehicles", a non-empty error means "we could not ask".
  const garageFailed = Boolean(shell.vehiclesError) && (shell.vehicles?.length ?? 0) === 0;
  const nearbyFailed = Boolean(shell.providersError) && (shell.providers?.length ?? 0) === 0;
  const primaryVehicle = shell.vehicles?.[0] ?? null;
  const reminder = nextReminder(primaryVehicle?.odometer_km ?? null);
  const nearby = (shell.providers ?? []).slice(0, 3);
  const issueLabel = useIssueLabel();

  return (
    <div className="app-width space-y-5 py-4">
      {/* Location + map preview */}
      <section aria-labelledby="home-location" className="animate-rise space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <h1 id="home-location" className="text-[17px] font-semibold leading-tight text-ink">
            {t("home.app.location")}
          </h1>
          <button
            type="button"
            onClick={shell.openMap}
            className="inline-flex min-h-8 items-center gap-1 rounded-full bg-white/70 px-2.5 text-[11px] font-semibold text-royal ring-1 ring-line-strong/60 transition-colors hover:bg-white"
          >
            <MapIcon className="size-3.5" /> {t("map.expand")}
          </button>
        </div>
        <AppMapPreview height={186} />
      </section>

      {/* Live job */}
      {activeJob && (
        <Link href={`/bookings/${activeJob.id}`} className="block">
          <Card tone="royal" className="animate-rise flex items-center gap-3 p-4">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-white/12 text-white">
              <WrenchIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="eyebrow-inverse">{t("home.app.activeJob.title")}</p>
              <p className="mt-0.5 truncate text-[15px] font-semibold text-white">
                {issueLabel(activeJob)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#b9cdff]">
                {bookingStatusLabel(activeJob.status, locale)} ·{" "}
                {formatDateTime(activeJob.created_at, locale === "ta" ? "ta-IN" : "en-IN")}
              </p>
            </div>
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white text-royal">
              <ArrowIcon className="size-4" />
            </span>
          </Card>
        </Link>
      )}

      {/* Service request hero */}
      <section aria-labelledby="home-request" className="animate-rise">
        <Card tone="electric" className="relative overflow-hidden p-5">
          <span
            aria-hidden
            className="pointer-events-none absolute -right-8 -top-10 size-32 rounded-full border border-white/20"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute -bottom-14 -left-6 size-36 rounded-full border border-white/15"
          />
          <div className="flex items-center gap-2">
            <SparkIcon className="size-4 text-[#cfe0ff]" />
            <p className="eyebrow-inverse">{t("brand.tagline")}</p>
          </div>
          <h2 id="home-request" className="mt-2 max-w-[19rem] text-xl font-semibold leading-snug text-white">
            {t("home.app.request.title")}
          </h2>
          <p className="mt-1.5 max-w-[22rem] text-[12.5px] leading-relaxed text-[#dbe7ff]">
            {t("home.app.request.body")}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Link
              href="/service"
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-white px-4 text-[13px] font-semibold text-royal shadow-[0_10px_24px_-14px_rgba(4,20,50,0.9)] transition-transform active:scale-[0.98]"
            >
              <WrenchIcon className="size-4" /> {t("home.app.request.cta")}
            </Link>
            <Link
              href="/providers"
              className="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/45 px-4 text-[13px] font-semibold text-white/95 transition-colors hover:bg-white/10"
            >
              <PinIcon className="size-4" /> {t("home.app.nearby.title")}
            </Link>
          </div>
        </Card>
      </section>

      {/* Quick categories */}
      <section aria-label={t("home.app.categories.title")} className="space-y-2.5">
        <SectionTitle
          title={t("home.app.categories.title")}
          hint={t("home.app.categories.hint")}
          action={
            <Link
              href="/service"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
            >
              {t("common.all")} <ArrowIcon className="size-3" />
            </Link>
          }
        />
        <div className="snap-row no-scrollbar -mx-4 px-4">
          {QUICK_ISSUES.map((id) => {
            const tag = getIssueTag(id);
            if (!tag) return null;
            return (
              <QuickIssueTile
                key={id}
                id={id}
                label={labelFor(tag, locale)}
                estimate={formatPaiseRange(tag.estimate_paise.min, tag.estimate_paise.max)}
                href={`/service?issue=${id}`}
              />
            );
          })}
        </div>
      </section>

      {/* Vehicle summary */}
      <section aria-label={t("home.app.vehicle.title")} className="space-y-2.5">
        <SectionTitle
          title={t("home.app.vehicle.title")}
          hint={
            shell.vehicles === null
              ? undefined
              : `${shell.vehicles.length} ${t("garage.vehicleCount")}`
          }
          action={
            <Link
              href="/vehicles"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
            >
              {t("common.all")} <ArrowIcon className="size-3" />
            </Link>
          }
        />
        {shell.vehicles === null ? (
          <SkeletonCard />
        ) : garageFailed ? (
          <ErrorNotice
            message={t("errors.generic")}
            onRetry={shell.reloadVehicles}
            retryLabel={t("common.retry")}
          />
        ) : shell.vehicles.length === 0 ? (
          <Card className="flex items-center gap-3 p-4">
            <span className="grid size-11 place-items-center rounded-2xl bg-electric-soft text-electric">
              <CarIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-ink">{t("home.app.vehicle.empty")}</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-ink-faint">
                {t("home.app.vehicle.emptyBody")}
              </p>
            </div>
            <Link
              href="/vehicles"
              className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-royal px-3 text-[11px] font-semibold text-white"
            >
              <PlusIcon className="size-3.5" /> {t("home.app.vehicle.add")}
            </Link>
          </Card>
        ) : (
          <VehicleCard
            vehicle={primaryVehicle!}
            href={`/vehicles/${primaryVehicle!.id}`}
            action={
              <>
                <Link
                  href={`/service?vehicle=${primaryVehicle!.id}`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[linear-gradient(150deg,#2f6dff,#1b48d1)] px-3.5 text-[11px] font-semibold text-white"
                >
                  <WrenchIcon className="size-3.5" /> {t("home.app.vehicle.book")}
                </Link>
                <Link
                  href={`/vehicles/${primaryVehicle!.id}`}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[11px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
                >
                  {t("common.viewDetails")}
                </Link>
              </>
            }
          />
        )}
      </section>

      {/* Reminders + upcoming */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Card className="p-4">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-xl bg-warn-soft text-warn">
              <ShieldIcon className="size-4" />
            </span>
            <div>
              <h3 className="text-[13px] font-semibold text-ink">{t("home.app.reminders.title")}</h3>
              <p className="text-[10px] text-ink-faint">{t("home.app.reminders.hint")}</p>
            </div>
          </div>
          {reminder ? (
            <div className="mt-3">
              <p className="metric text-lg font-semibold text-ink">
                {formatDistance((reminder.remainingKm ?? 0) * 1000)}
              </p>
              <p className="text-[11px] text-ink-soft">
                {t("home.app.reminders.next", { km: `${reminder.dueAtKm?.toLocaleString("en-IN") ?? "—"} km` })}
              </p>
              <Badge
                tone={reminder.status === "due" ? "danger" : reminder.status === "soon" ? "warning" : "success"}
                className="mt-2"
              >
                {reminder.status === "due"
                  ? t("home.app.reminders.due", { km: "" }).trim()
                  : reminder.status === "soon"
                    ? t("home.app.reminders.hint")
                    : t("home.garage.upToDate")}
              </Badge>
            </div>
          ) : (
            <p className="mt-3 text-[11px] leading-relaxed text-ink-faint">
              {t("home.app.reminders.empty")}
            </p>
          )}
        </Card>

        <Card className="p-4">
          <div className="flex items-center gap-2">
            <span className="grid size-8 place-items-center rounded-xl bg-electric-soft text-electric">
              <ClockIcon className="size-4" />
            </span>
            <h3 className="text-[13px] font-semibold text-ink">{t("home.app.upcoming.title")}</h3>
          </div>
          {bookings === null ? (
            <div className="mt-3 space-y-2">
              <span className="shimmer block h-3 w-2/3 rounded" />
              <span className="shimmer block h-3 w-1/2 rounded" />
            </div>
          ) : upcoming ? (
            <div className="mt-3">
              <p className="text-[12px] font-semibold text-ink">{issueLabel(upcoming)}</p>
              <p className="mt-0.5 text-[11px] text-ink-soft">
                {t("schedule.scheduledFor", {
                  time: formatDateTime(upcoming.scheduled_at, locale === "ta" ? "ta-IN" : "en-IN"),
                })}
              </p>
              <Link
                href={`/bookings/${upcoming.id}`}
                className="mt-2 inline-flex min-h-8 items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
              >
                {t("schedule.viewJob")} <ArrowIcon className="size-3" />
              </Link>
            </div>
          ) : (
            <div className="mt-3">
              <p className="text-[11px] leading-relaxed text-ink-faint">
                {t("home.app.upcoming.empty")}
              </p>
              <Link
                href="/schedule"
                className="mt-2 inline-flex min-h-8 items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
              >
                {t("home.app.upcoming.book")} <ArrowIcon className="size-3" />
              </Link>
            </div>
          )}
        </Card>
      </div>

      {/* Nearby providers */}
      <section aria-label={t("home.app.nearby.title")} className="space-y-2.5">
        <SectionTitle
          title={t("home.app.nearby.title")}
          hint={t("home.app.nearby.hint")}
          action={
            <Link
              href="/providers"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
            >
              {t("home.app.nearby.viewAll")} <ArrowIcon className="size-3" />
            </Link>
          }
        />
        {shell.providers === null ? (
          <div className="space-y-2">
            <SkeletonCard lines={1} />
          </div>
        ) : nearbyFailed ? (
          <ErrorNotice
            message={t("home.app.nearby.error")}
            onRetry={shell.reloadProviders}
            retryLabel={t("common.retry")}
          />
        ) : nearby.length === 0 ? (
          <Card className="px-4 py-6 text-center text-[12px] text-ink-faint">
            {t("home.app.nearby.empty")}
          </Card>
        ) : (
          <div className="space-y-2">
            {nearby.map((provider) => (
              <ProviderCard key={provider.id} provider={provider} onCall />
            ))}
          </div>
        )}
      </section>

      {/* Trust strip */}
      <Card tone="surface" className="p-4">
        <h2 className="text-[13px] font-semibold text-ink">{t("home.app.trust.title")}</h2>
        <ul className="mt-2.5 space-y-2 text-[11.5px] text-ink-soft">
          {[t("home.app.trust.pricing"), t("home.app.trust.kyc"), t("home.app.trust.payment")].map(
            (item) => (
              <li key={item} className="flex items-start gap-2">
                <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-ok" />
                {item}
              </li>
            ),
          )}
        </ul>
      </Card>

      <p className="pb-2 text-center text-[10.5px] text-ink-faint">{t("home.app.footerNote")}</p>
    </div>
  );
}

function useIssueLabel() {
  const { t, locale } = useI18n();
  return (booking: Booking): string => {
    const tag = getIssueTag(booking.issue_tag);
    if (tag) return labelFor(tag, locale);
    return booking.description?.slice(0, 48) || t("booking.issue");
  };
}
