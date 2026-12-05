"use client";

/**
 * Vehicles.
 *
 * The add/edit form is the same one the Virtual Garage shipped: the same
 * `formatPlateLive` / `isValidIndianPlate` validation from the domain package,
 * the same `POST /api/v1/vehicles` payload and the same canonical fuel and
 * transmission lists. Only the presentation is new.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { Vehicle } from "@clutchd/contracts";
import {
  canonicalPlate,
  formatPlateLive,
  fuelTypes,
  isValidIndianPlate,
  labelFor,
  transmissions,
} from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { parseOdometer, parseVehicleYear } from "@/lib/validation";
import { nextReminder } from "@/lib/maintenance";
import { CustomerScreen, useAppShell } from "@/components/app/app-shell";
import { VehicleCard } from "@/components/app/cards";
import {
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  Select,
  SkeletonCard,
  SuccessNotice,
} from "@/components/ui";
import { ArrowIcon, CarIcon, PlusIcon, WrenchIcon } from "@/components/icons";

interface VehicleDraft {
  make: string;
  model: string;
  year: string;
  plate: string;
  fuel_type: string;
  transmission: string;
  nickname: string;
  odometer_km: string;
  colour: string;
}

const emptyDraft: VehicleDraft = {
  make: "",
  model: "",
  year: "",
  plate: "",
  fuel_type: "",
  transmission: "",
  nickname: "",
  odometer_km: "",
  colour: "",
};

export default function VehiclesPage() {
  return (
    <CustomerScreen>
      <VehiclesScreen />
    </CustomerScreen>
  );
}

function VehiclesScreen() {
  const { t, locale } = useI18n();
  const shell = useAppShell();

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [draft, setDraft] = useState<VehicleDraft>(emptyDraft);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const vehicles = shell.vehicles;

  // Open the form automatically for a first-time customer, matching the old
  // Virtual Garage behaviour, without stealing focus mid-session.
  useEffect(() => {
    if (vehicles && vehicles.length === 0) setShowForm(true);
  }, [vehicles]);

  const totalReminders = useMemo(
    () =>
      (vehicles ?? []).filter((vehicle) => {
        const reminder = nextReminder(vehicle.odometer_km);
        return reminder?.status === "due" || reminder?.status === "soon";
      }).length,
    [vehicles],
  );

  function update<K extends keyof VehicleDraft>(key: K, value: VehicleDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function startEditing(vehicle: Vehicle) {
    setEditing(vehicle);
    setShowForm(true);
    setFormError(null);
    setDraft({
      make: vehicle.make,
      model: vehicle.model,
      year: vehicle.year ? String(vehicle.year) : "",
      plate: vehicle.plate,
      fuel_type: vehicle.fuel_type ?? "",
      transmission: vehicle.transmission ?? "",
      nickname: vehicle.nickname ?? "",
      odometer_km: vehicle.odometer_km !== null ? String(vehicle.odometer_km) : "",
      colour: vehicle.colour ?? "",
    });
  }

  function resetForm() {
    setDraft(emptyDraft);
    setEditing(null);
    setFormError(null);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!draft.make.trim() || !draft.model.trim()) {
      setFormError(t("garage.error.makeModel"));
      return;
    }
    if (!editing && !isValidIndianPlate(draft.plate)) {
      setFormError(t("garage.error.plate"));
      return;
    }
    const year = parseVehicleYear(draft.year);
    if (!year.ok) {
      setFormError(t("garage.error.year"));
      return;
    }
    const odometer = parseOdometer(draft.odometer_km);
    if (!odometer.ok) {
      setFormError(t("garage.error.odometer"));
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await api.patch<Vehicle>(`/api/v1/vehicles/${editing.id}`, {
          make: draft.make.trim(),
          model: draft.model.trim(),
          year: year.value,
          fuel_type: draft.fuel_type || null,
          transmission: draft.transmission || null,
          nickname: draft.nickname.trim() || null,
          odometer_km: odometer.value,
          colour: draft.colour.trim() || null,
        });
        setNotice(t("vehicles.detail.saved"));
      } else {
        await api.post<Vehicle>("/api/v1/vehicles", {
          make: draft.make.trim(),
          model: draft.model.trim(),
          year: year.value,
          // The input formats as it types ("TN-38-CD-4321"); the API stores and
          // validates the canonical form ("TN38CD4321").
          plate: canonicalPlate(draft.plate),
          fuel_type: draft.fuel_type || null,
          transmission: draft.transmission || null,
          nickname: draft.nickname.trim() || null,
          odometer_km: odometer.value,
          colour: draft.colour.trim() || null,
        });
        setNotice(t("garage.added"));
      }
      shell.reloadVehicles();
      resetForm();
      setShowForm(false);
    } catch (caught) {
      setFormError(errorMessage(caught, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="app-width space-y-4 py-4">
      <header className="flex items-end justify-between gap-3">
        <div>
          <p className="eyebrow">{t("app.nav.vehicles")}</p>
          <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">
            {t("vehicles.title")}
          </h1>
          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">
            {t("vehicles.subtitle")}
          </p>
        </div>
        <Button
          size="sm"
          variant={showForm ? "secondary" : "primary"}
          onClick={() => {
            if (showForm) {
              setShowForm(false);
              resetForm();
            } else {
              setShowForm(true);
            }
          }}
        >
          <PlusIcon className="size-4" /> {t("vehicles.add")}
        </Button>
      </header>

      {notice && <SuccessNotice message={notice} />}

      {totalReminders > 0 && (
        <Card className="flex items-center gap-3 border-warn/25 bg-warn-soft/80 p-3.5">
          <span className="grid size-9 place-items-center rounded-xl bg-white/70 text-warn">
            <WrenchIcon className="size-4" />
          </span>
          <p className="text-[12px] font-medium text-warn">
            {t("home.app.reminders.title")} · {totalReminders}
          </p>
          <Link
            href="/service"
            className="ms-auto inline-flex min-h-8 items-center gap-1 rounded-full bg-warn px-3 text-[11px] font-semibold text-white"
          >
            {t("nav.book")}
          </Link>
        </Card>
      )}

      {showForm && (
        <Card className="animate-rise p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[15px] font-semibold text-ink">
              {editing ? t("vehicles.detail.edit") : t("garage.add.title")}
            </h2>
            <span className="text-[10px] text-ink-faint">{t("garage.plateHint")}</span>
          </div>
          <form onSubmit={save} className="mt-3 grid gap-3 sm:grid-cols-2" noValidate>
            <Field label={t("garage.make")} htmlFor="make">
              <Input
                id="make"
                required
                value={draft.make}
                onChange={(event) => update("make", event.target.value)}
                placeholder={t("garage.placeholder.make")}
              />
            </Field>
            <Field label={t("garage.model")} htmlFor="model">
              <Input
                id="model"
                required
                value={draft.model}
                onChange={(event) => update("model", event.target.value)}
                placeholder={t("garage.placeholder.model")}
              />
            </Field>
            <Field
              label={t("garage.plate")}
              htmlFor="plate"
              hint={editing ? t("vehicles.detail.plate") : undefined}
            >
              <Input
                id="plate"
                required
                value={draft.plate}
                disabled={Boolean(editing)}
                onChange={(event) => update("plate", formatPlateLive(event.target.value).slice(0, 13))}
                placeholder={t("garage.placeholder.plate")}
                autoCapitalize="characters"
                spellCheck={false}
              />
            </Field>
            <Field label={t("garage.year")} htmlFor="year" hint={t("common.optional")}>
              <Input
                id="year"
                type="number"
                min={1950}
                max={2100}
                value={draft.year}
                onChange={(event) => update("year", event.target.value)}
                placeholder={t("garage.placeholder.year")}
              />
            </Field>
            <Field label={t("garage.fuel")} htmlFor="fuel" hint={t("common.optional")}>
              <Select
                id="fuel"
                value={draft.fuel_type}
                onChange={(event) => update("fuel_type", event.target.value)}
              >
                <option value="">—</option>
                {fuelTypes.map((fuel) => (
                  <option key={fuel.id} value={fuel.id}>
                    {labelFor(fuel, locale)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("garage.transmission")} htmlFor="transmission" hint={t("common.optional")}>
              <Select
                id="transmission"
                value={draft.transmission}
                onChange={(event) => update("transmission", event.target.value)}
              >
                <option value="">—</option>
                {transmissions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {labelFor(option, locale)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("garage.nickname")} htmlFor="nickname" hint={t("common.optional")}>
              <Input
                id="nickname"
                value={draft.nickname}
                onChange={(event) => update("nickname", event.target.value)}
                placeholder={t("garage.placeholder.nickname")}
              />
            </Field>
            <Field label={t("garage.odometer")} htmlFor="odometer" hint={t("common.optional")}>
              <Input
                id="odometer"
                type="number"
                min={0}
                value={draft.odometer_km}
                onChange={(event) => update("odometer_km", event.target.value)}
                placeholder={t("garage.placeholder.odometer")}
              />
            </Field>
            <div className="flex items-end gap-2 sm:col-span-2">
              <Button type="submit" loading={saving} className="flex-1">
                {editing ? t("vehicles.detail.save") : t("garage.add.submit")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setShowForm(false);
                  resetForm();
                }}
              >
                {t("common.cancel")}
              </Button>
            </div>
            {formError && (
              <p
                role="alert"
                className="rounded-xl border border-danger/25 bg-danger-soft px-3 py-2 text-[12px] text-danger sm:col-span-2"
              >
                {formError}
              </p>
            )}
          </form>
        </Card>
      )}

      {Boolean(shell.vehiclesError) && !vehicles?.length && (
        <ErrorNotice
          message={t("errors.generic")}
          onRetry={shell.reloadVehicles}
          retryLabel={t("common.retry")}
        />
      )}

      {vehicles === null ? (
        <div className="space-y-3">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : vehicles.length === 0 ? (
        !showForm && (
          <EmptyState
            icon={<CarIcon className="size-6" />}
            title={t("vehicles.empty.title")}
            body={t("vehicles.empty.body")}
            action={
              <Button onClick={() => setShowForm(true)}>
                <PlusIcon className="size-4" /> {t("vehicles.add")}
              </Button>
            }
          />
        )
      ) : (
        <div className="space-y-3">
          {vehicles.map((vehicle) => (
            <VehicleCard
              key={vehicle.id}
              vehicle={vehicle}
              href={`/vehicles/${vehicle.id}`}
              action={
                <>
                  <Link
                    href={`/service?vehicle=${vehicle.id}`}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[linear-gradient(150deg,#2f6dff,#1b48d1)] px-3.5 text-[11px] font-semibold text-white"
                  >
                    <WrenchIcon className="size-3.5" /> {t("vehicles.detail.book")}
                  </Link>
                  <button
                    type="button"
                    onClick={() => startEditing(vehicle)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-[11px] font-semibold text-ink-soft hover:border-electric/40 hover:text-royal"
                  >
                    {t("common.edit")}
                  </button>
                  <Link
                    href={`/vehicles/${vehicle.id}`}
                    className="ms-auto inline-flex min-h-9 items-center gap-1 text-[11px] font-semibold text-electric hover:underline"
                  >
                    {t("common.viewDetails")} <ArrowIcon className="size-3" />
                  </Link>
                </>
              }
            />
          ))}
        </div>
      )}

      <Card tone="surface" className="flex items-center gap-3 p-3.5">
        <span className="grid size-9 place-items-center rounded-xl bg-electric-soft text-electric">
          <CarIcon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-[12px] font-semibold text-ink">
            {vehicles
              ? `${vehicles.length} ${t(
                  vehicles.length === 1
                    ? "garage.vehicleCountOne"
                    : "garage.vehicleCount",
                )}`
              : "—"}
          </p>
          <p className="text-[10.5px] text-ink-faint">{t("garage.subtitle")}</p>
        </div>
      </Card>
    </div>
  );
}
