"use client";

/**
 * Customer-facing cards.
 *
 * These are deliberately small, composable and reused across Home, Schedule,
 * Vehicles and History so the same booking looks identical everywhere.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import type { Booking, ProviderMatch, Vehicle } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  fuelTypeLabel,
  getIssueTag,
  getService,
  labelFor,
  transmissionLabel,
} from "@clutchd/domain";
import { useI18n } from "@/lib/i18n";
import { formatDate, formatDateTime, formatDistance, formatMoney, formatOdometer } from "@/lib/format";
import { bookingAmountPaise } from "@/lib/booking";
import { Badge, StatusBadge } from "@/components/ui";
import {
  ArrowIcon,
  BatteryIcon,
  CarIcon,
  ClockIcon,
  DiscIcon,
  MapIcon,
  OilIcon,
  PinIcon,
  ShieldIcon,
  StarIcon,
  ThermoIcon,
  WrenchIcon,
} from "@/components/icons";
import { nextReminder, type MaintenanceReminder } from "@/lib/maintenance";

export function useBookingTitle() {
  const { t, locale } = useI18n();
  return (booking: Booking): string => {
    const tag = getIssueTag(booking.issue_tag);
    if (tag) return labelFor(tag, locale);
    const service = getService(booking.service_id);
    if (service) return labelFor(service, locale);
    return t("booking.issue");
  };
}

export function vehicleTitle(vehicle: Vehicle): string {
  return vehicle.nickname?.trim() || `${vehicle.make} ${vehicle.model}`;
}

/* ── Vehicle ─────────────────────────────────────────────────────────── */

export function VehicleCard({
  vehicle,
  href,
  compact = false,
  action,
}: {
  vehicle: Vehicle;
  href: string;
  compact?: boolean;
  action?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const reminder = nextReminder(vehicle.odometer_km);

  return (
    <article
      className="glass-strong relative overflow-hidden rounded-[var(--radius-card)] p-4"
      data-testid="vehicle-card"
    >
      <span
        aria-hidden
        className="pointer-events-none absolute -right-10 -top-12 size-32 rounded-full bg-[radial-gradient(circle,rgba(37,99,255,0.18),transparent_70%)]"
      />
      <div className="flex items-start gap-3">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#e6efff,#cddcff)] text-royal">
          <CarIcon className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[15px] font-semibold leading-tight text-ink">
            {vehicleTitle(vehicle)}
          </h3>
          <p className="mt-0.5 truncate text-[11px] text-ink-faint">
            {vehicle.make} {vehicle.model}
            {vehicle.year ? ` · ${vehicle.year}` : ""}
          </p>
          <p className="metric mt-1.5 inline-flex rounded-md border border-line-strong/70 bg-white/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-ink-soft">
            {vehicle.plate}
          </p>
        </div>
        <Link
          href={href}
          aria-label={`${vehicleTitle(vehicle)} — ${t("common.viewDetails")}`}
          className="grid size-8 shrink-0 place-items-center rounded-full text-ink-faint transition-colors hover:bg-royal/5 hover:text-royal"
        >
          <ArrowIcon className="size-4" />
        </Link>
      </div>

      {!compact && (
        <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-line/70 pt-3 text-[11px]">
          <div>
            <dt className="text-ink-faint">{t("vehicles.detail.fuel")}</dt>
            <dd className="mt-0.5 font-semibold text-ink">
              {fuelTypeLabel(vehicle.fuel_type, locale) || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-ink-faint">{t("vehicles.detail.transmission")}</dt>
            <dd className="mt-0.5 font-semibold text-ink">
              {transmissionLabel(vehicle.transmission, locale) || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-ink-faint">{t("vehicles.detail.odometer")}</dt>
            <dd className="metric mt-0.5 font-semibold text-ink">
              {formatOdometer(vehicle.odometer_km)}
            </dd>
          </div>
        </dl>
      )}

      {reminder && (
        <p className="mt-3 flex items-center gap-1.5 rounded-xl bg-electric-soft/60 px-2.5 py-1.5 text-[11px] font-medium text-royal">
          <WrenchIcon className="size-3.5" />
          {reminder.status === "due"
            ? t("home.app.reminders.due", { km: formatOdometer(reminder.dueAtKm) })
            : t("home.app.reminders.next", { km: formatOdometer(reminder.dueAtKm) })}
          <ReminderBadge status={reminder.status} />
        </p>
      )}

      {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
    </article>
  );
}

const reminderTone: Record<MaintenanceReminder["status"], "success" | "warning" | "danger" | "neutral"> = {
  ok: "success",
  soon: "warning",
  due: "danger",
  unknown: "neutral",
};

export function ReminderBadge({ status }: { status: MaintenanceReminder["status"] }) {
  const { t } = useI18n();
  const label =
    status === "due"
      ? t("home.app.reminders.due", { km: "" }).trim()
      : status === "soon"
        ? t("home.app.reminders.hint")
        : status === "ok"
          ? t("history.filter.all")
          : "—";
  // Keep the badge text short and unambiguous rather than echoing a template.
  const text = status === "due" ? "Due" : status === "soon" ? "Soon" : status === "ok" ? "OK" : "—";
  return (
    <Badge tone={reminderTone[status]} className="ms-auto px-1.5 py-0.5 text-[9px]">
      {text}
      <span className="sr-only">{label}</span>
    </Badge>
  );
}

/* ── Booking ─────────────────────────────────────────────────────────── */

export function BookingCard({
  booking,
  vehicle,
  href,
  footer,
}: {
  booking: Booking;
  vehicle?: Vehicle | null;
  href: string;
  footer?: ReactNode;
}) {
  const { t, locale } = useI18n();
  const title = useBookingTitle()(booking);
  const amount = bookingAmountPaise(booking);
  const localeTag = locale === "ta" ? "ta-IN" : "en-IN";

  return (
    <article
      className="glass-strong rounded-[var(--radius-card)] p-4"
      data-testid="booking-card"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold leading-tight text-ink">{title}</h3>
          <p className="metric mt-0.5 text-[11px] text-ink-faint">#{booking.id.slice(0, 8)}</p>
        </div>
        <StatusBadge status={booking.status} label={bookingStatusLabel(booking.status, locale)} />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-soft">
        <span className="inline-flex items-center gap-1">
          <ClockIcon className="size-3.5 text-ink-faint" />
          {booking.scheduled_at
            ? formatDateTime(booking.scheduled_at, localeTag)
            : formatDate(booking.created_at, localeTag)}
        </span>
        {vehicle && (
          <span className="inline-flex items-center gap-1">
            <CarIcon className="size-3.5 text-ink-faint" />
            {vehicleTitle(vehicle)}
          </span>
        )}
        {booking.address && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <PinIcon className="size-3.5 shrink-0 text-ink-faint" />
            <span className="truncate">{booking.address}</span>
          </span>
        )}
      </div>

      <div className="mt-3 flex items-end justify-between gap-3 border-t border-line/70 pt-2.5">
        <div>
          {amount === null ? (
            <p className="text-[11px] font-semibold text-ink-faint">{t("bookings.estimate")}</p>
          ) : (
            <p className="metric text-lg font-semibold text-ink">{formatMoney(amount)}</p>
          )}
          <p className="text-[10px] text-ink-faint">{booking.currency}</p>
        </div>
        <Link
          href={href}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-royal px-3.5 text-[12px] font-semibold text-white transition-colors hover:bg-royal-deep"
        >
          {t("common.viewDetails")} <ArrowIcon className="size-3.5" />
        </Link>
      </div>

      {footer && <div className="mt-3">{footer}</div>}
    </article>
  );
}

/* ── Provider ────────────────────────────────────────────────────────── */

export function ProviderCard({
  provider,
  onCall,
}: {
  provider: ProviderMatch;
  onCall?: boolean;
}) {
  const { t } = useI18n();
  return (
    <article className="glass-strong flex items-start gap-3 rounded-[var(--radius-card)] p-3.5">
      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[linear-gradient(150deg,#0f3f9e,#0b2a5b)] text-white">
        {provider.kind === "mechanic" ? <WrenchIcon className="size-5" /> : <MapIcon className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-[13px] font-semibold leading-tight text-ink">
          {provider.display_name}
        </h3>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-ink-faint">
          <span className="inline-flex items-center gap-0.5">
            <StarIcon className="size-3 fill-electric text-electric" />
            <span className="metric">{provider.rating.toFixed(1)}</span>
          </span>
          <span aria-hidden>·</span>
          <span className="metric">{formatDistance(provider.distance_m)}</span>
          <span aria-hidden>·</span>
          <span>{provider.city}</span>
        </p>
        {provider.verified && (
          <Badge tone="success" className="mt-1.5 px-1.5 py-0.5 text-[9px]">
            <ShieldIcon className="size-2.5" /> {t("providers.verified")}
          </Badge>
        )}
      </div>
      {onCall && provider.phone && (
        <a
          href={`tel:${provider.phone}`}
          className="inline-flex min-h-9 shrink-0 items-center rounded-full border border-line-strong px-3 text-[11px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
        >
          {t("providers.call")}
        </a>
      )}
    </article>
  );
}

/* ── Issue category ──────────────────────────────────────────────────── */

const ISSUE_ICONS = {
  flat_tire: DiscIcon,
  brake_issue: DiscIcon,
  battery_dead: BatteryIcon,
  oil_leak: OilIcon,
  overheating: ThermoIcon,
  engine_failure: WrenchIcon,
  electrical: BatteryIcon,
  ac_not_working: ThermoIcon,
  transmission: WrenchIcon,
  starting_issue: BatteryIcon,
  noise: WrenchIcon,
  other: WrenchIcon,
} as const;

export function issueIcon(id: string) {
  return ISSUE_ICONS[id as keyof typeof ISSUE_ICONS] ?? WrenchIcon;
}

export function QuickIssueTile({
  id,
  label,
  estimate,
  href,
}: {
  id: string;
  label: string;
  estimate?: string;
  href: string;
}) {
  const Icon = issueIcon(id);
  return (
    <Link
      href={href}
      // `h-full` so a two-row grid gives every tile the same height regardless
      // of whether its label wraps.
      className="glass-strong flex h-full w-[7.6rem] flex-col gap-2 rounded-2xl p-3 transition-transform duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.98]"
    >
      <span className="grid size-9 place-items-center rounded-xl bg-electric-soft text-electric">
        <Icon className="size-5" />
      </span>
      <span className="line-clamp-2 text-[12px] font-semibold leading-tight text-ink">{label}</span>
      {estimate && <span className="metric text-[10px] text-ink-faint">{estimate}</span>}
    </Link>
  );
}
