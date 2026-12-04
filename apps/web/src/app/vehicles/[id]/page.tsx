"use client";

/**
 * Vehicle detail.
 *
 * Shows one vehicle, its maintenance reminders and the closed bookings that
 * belong to it. Deleting uses the existing `DELETE /api/v1/vehicles/{id}`
 * endpoint behind a confirmation, exactly like the old Virtual Garage.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import type { Booking } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  fuelTypeLabel,
  transmissionLabel,
} from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatDate, formatOdometer } from "@/lib/format";
import { remindersFor, type MaintenanceReminder } from "@/lib/maintenance";
import { CustomerScreen, useAppShell } from "@/components/app/app-shell";
import { vehicleTitle } from "@/components/app/cards";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  LoadingBlock,
  SkeletonCard,
} from "@/components/ui";
import {
  ArrowIcon,
  CarIcon,
  CheckIcon,
  ChevronLeftIcon,
  ClockIcon,
  DiscIcon,
  OilIcon,
  ShieldIcon,
  WrenchIcon,
} from "@/components/icons";

const REMINDER_ICONS = {
  oil: OilIcon,
  service: WrenchIcon,
  inspection: ShieldIcon,
} as const;

export default function VehicleDetailPage() {
  return (
    <CustomerScreen>
      <VehicleDetail />
    </CustomerScreen>
  );
}

function VehicleDetail() {
  const params = useParams<{ id: string }>();
  const id = String(params.id ?? "");
  const { t, locale } = useI18n();
  const shell = useAppShell();
  const router = useRouter();

  const [bookings, setBookings] = useState<Booking[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const vehicle = (shell.vehicles ?? []).find((item) => item.id === id) ?? null;

  useEffect(() => {
    let active = true;
    api
      .get<Booking[]>("/api/v1/bookings?as_role=customer&limit=100")
      .then((list) => {
        if (active) setBookings(list);
      })
      .catch(() => {
        if (active) setBookings([]);
      });
    return () => {
      active = false;
    };
  }, []);

  const history = useMemo(
    () =>
      (bookings ?? []).filter(
        (booking) =>
          booking.vehicle_id === id &&
          (booking.status === "completed" || booking.status === "cancelled"),
      ),
    [bookings, id],
  );

  async function remove() {
    if (!vehicle) return;
    if (!window.confirm(t("garage.delete.confirm"))) return;
    setRemoving(true);
    setError(null);
    try {
      await api.del(`/api/v1/vehicles/${vehicle.id}`);
      shell.reloadVehicles();
      router.push("/vehicles");
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setRemoving(false);
    }
  }

  if (shell.vehicles === null) {
    return (
      <div className="app-width space-y-3 py-4">
        <LoadingBlock label={t("common.loading")} />
        <SkeletonCard />
      </div>
    );
  }

  if (!vehicle) {
    return (
      <div className="app-width py-6">
        <EmptyState
          icon={<CarIcon className="size-6" />}
          title={t("vehicles.detail.notFound")}
          action={
            <Link
              href="/vehicles"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-royal px-4 text-[12px] font-semibold text-white"
            >
              {t("vehicles.detail.back")}
            </Link>
          }
        />
      </div>
    );
  }

  const reminders = remindersFor(vehicle.odometer_km);

  return (
    <div className="app-width space-y-4 py-4">
      <Link
        href="/vehicles"
        className="inline-flex min-h-9 items-center gap-1 text-[12px] font-semibold text-ink-soft hover:text-royal"
      >
        <ChevronLeftIcon className="size-4" /> {t("vehicles.detail.back")}
      </Link>

      <Card tone="royal" className="relative overflow-hidden p-5">
        <span
          aria-hidden
          className="pointer-events-none absolute -right-10 -top-12 size-36 rounded-full border border-white/15"
        />
        <div className="flex items-start gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-white/12 text-white">
            <CarIcon className="size-6" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold leading-tight text-white">
              {vehicleTitle(vehicle)}
            </h1>
            <p className="mt-0.5 truncate text-[12px] text-[#b9cdff]">
              {vehicle.make} {vehicle.model}
              {vehicle.year ? ` · ${vehicle.year}` : ""}
            </p>
            <p className="metric mt-2 inline-flex rounded-lg border border-white/25 bg-white/10 px-2 py-1 font-mono text-[11px] font-semibold tracking-wider text-white">
              {vehicle.plate}
            </p>
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-white/15 pt-3 text-[11px]">
          <div>
            <dt className="text-[#a9c1f5]">{t("vehicles.detail.fuel")}</dt>
            <dd className="mt-0.5 font-semibold text-white">
              {fuelTypeLabel(vehicle.fuel_type, locale) || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[#a9c1f5]">{t("vehicles.detail.transmission")}</dt>
            <dd className="mt-0.5 font-semibold text-white">
              {transmissionLabel(vehicle.transmission, locale) || "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[#a9c1f5]">{t("vehicles.detail.odometer")}</dt>
            <dd className="metric mt-0.5 font-semibold text-white">
              {formatOdometer(vehicle.odometer_km)}
            </dd>
          </div>
        </dl>
      </Card>

      {error && <ErrorNotice message={error} />}

      <div className="flex flex-wrap gap-2">
        <Link
          href={`/service?vehicle=${vehicle.id}`}
          className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-[linear-gradient(150deg,#2f6dff,#1b48d1)] px-4 text-[12px] font-semibold text-white"
        >
          <WrenchIcon className="size-4" /> {t("vehicles.detail.book")}
        </Link>
        <Link
          href="/vehicles"
          className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-white/70 px-4 text-[12px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
        >
          {t("vehicles.detail.edit")}
        </Link>
      </div>

      <section className="space-y-2.5">
        <h2 className="text-[14px] font-semibold text-ink">{t("vehicles.detail.reminders")}</h2>
        {vehicle.odometer_km === null ? (
          <Card tone="surface" className="p-3.5">
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              {t("vehicles.detail.reminderEmpty")}
            </p>
          </Card>
        ) : (
          <div className="grid gap-2">
            {reminders.map((reminder) => (
              <ReminderRow key={reminder.id} reminder={reminder} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2.5">
        <h2 className="text-[14px] font-semibold text-ink">{t("vehicles.detail.history")}</h2>
        {bookings === null ? (
          <SkeletonCard lines={1} />
        ) : history.length === 0 ? (
          <Card tone="surface" className="p-3.5">
            <p className="text-[11.5px] leading-relaxed text-ink-faint">
              {t("vehicles.detail.historyEmpty")}
            </p>
          </Card>
        ) : (
          <div className="space-y-2">
            {history.map((booking) => (
              <Link
                key={booking.id}
                href={`/bookings/${booking.id}`}
                className="flex items-center gap-3 rounded-2xl border border-line/80 bg-white/65 px-3 py-2.5 transition-colors hover:border-electric/30"
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-electric-soft text-electric">
                  {booking.status === "completed" ? (
                    <CheckIcon className="size-4" />
                  ) : (
                    <ClockIcon className="size-4" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold text-ink">
                    #{booking.id.slice(0, 8)}
                  </p>
                  <p className="metric text-[10.5px] text-ink-faint">
                    {formatDate(booking.created_at, locale === "ta" ? "ta-IN" : "en-IN")}
                  </p>
                </div>
                <Badge tone={booking.status === "completed" ? "success" : "danger"}>
                  {bookingStatusLabel(booking.status, locale)}
                </Badge>
                <ArrowIcon className="size-3.5 text-ink-faint" />
              </Link>
            ))}
          </div>
        )}
      </section>

      <Button
        type="button"
        variant="danger"
        size="sm"
        onClick={() => void remove()}
        loading={removing}
        className="w-full"
      >
        {t("vehicles.detail.remove")}
      </Button>
    </div>
  );
}

function ReminderRow({ reminder }: { reminder: MaintenanceReminder }) {
  const { t } = useI18n();
  const Icon = REMINDER_ICONS[reminder.id];
  const tone =
    reminder.status === "due" ? "danger" : reminder.status === "soon" ? "warning" : "success";
  const km = reminder.dueAtKm?.toLocaleString("en-IN") ?? "—";

  return (
    <div className="flex items-center gap-3 rounded-2xl border border-line/80 bg-white/65 px-3 py-2.5">
      <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-electric-soft text-electric">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-semibold text-ink">
          {t(`vehicles.reminder.${reminder.id}` as "vehicles.reminder.oil")}
        </p>
        <p className="metric text-[10.5px] text-ink-faint">
          {reminder.status === "due"
            ? t("home.app.reminders.due", { km: `${km} km` })
            : t("home.app.reminders.next", { km: `${km} km` })}
        </p>
      </div>
      <Badge tone={tone} className="shrink-0">
        <DiscIcon className="size-2.5" />
        {reminder.status === "due" ? "Due" : reminder.status === "soon" ? "Soon" : "OK"}
      </Badge>
    </div>
  );
}
