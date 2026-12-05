"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { Vehicle } from "@clutchd/contracts";
import {
  canonicalPlate,
  formatPlateLive,
  fuelTypeLabel,
  fuelTypes,
  isValidIndianPlate,
  labelFor,
  transmissionLabel,
  transmissions,
} from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { parseOdometer, parseVehicleYear } from "@/lib/validation";
import { formatOdometer } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import {
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  SuccessNotice,
} from "@/components/ui";
import { ArrowIcon, CarIcon, DocIcon, GarageIcon, PinIcon, PlusIcon, WrenchIcon } from "@/components/icons";

export default function GaragePage() {
  return (
    <AuthGuard>
      <Garage />
    </AuthGuard>
  );
}

interface VehicleDraft {
  make: string;
  model: string;
  year: string;
  plate: string;
  fuel_type: string;
  transmission: string;
  nickname: string;
  odometer_km: string;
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
};

function Garage() {
  const { t, locale } = useI18n();
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [draft, setDraft] = useState<VehicleDraft>(emptyDraft);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const list = await api.get<Vehicle[]>("/api/v1/vehicles");
      setVehicles(list);
      if (list.length === 0) setShowForm(true);
    } catch (caught) {
      setError(errorMessage(caught, t));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function update<K extends keyof VehicleDraft>(key: K, value: VehicleDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function addVehicle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!draft.make.trim() || !draft.model.trim()) {
      setFormError(t("garage.error.makeModel"));
      return;
    }
    if (!isValidIndianPlate(draft.plate)) {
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
      const created = await api.post<Vehicle>("/api/v1/vehicles", {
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
      });
      setVehicles((current) => [...(current ?? []), created]);
      setDraft(emptyDraft);
      setShowForm(false);
      setNotice(t("garage.added"));
    } catch (caught) {
      setFormError(errorMessage(caught, t));
    } finally {
      setSaving(false);
    }
  }

  async function removeVehicle(vehicle: Vehicle) {
    if (!window.confirm(t("garage.delete.confirm"))) return;
    setRemoving(vehicle.id);
    try {
      await api.del(`/api/v1/vehicles/${vehicle.id}`);
      setVehicles((current) => (current ?? []).filter((item) => item.id !== vehicle.id));
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={t("garage.title")}
        body={t("garage.subtitle")}
        actions={
          <Button variant="primary" onClick={() => setShowForm((value) => !value)}>
            <PlusIcon className="size-4" /> {t("garage.add.title")}
          </Button>
        }
      />

      {notice && <div className="mt-4"><SuccessNotice message={notice} /></div>}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-[#fbf8f1] px-5 py-4">
        <div className="flex items-start gap-3">
          <PinIcon className="mt-0.5 size-5 shrink-0 text-teal" />
          <div>
            <p className="text-sm font-semibold text-ink">{t("garage.physical.title")}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-soft">{t("garage.physical.body")}</p>
          </div>
        </div>
        <Link
          href="/garages"
          className="inline-flex items-center gap-2 text-sm font-semibold text-terracotta hover:underline"
        >
          {t("garage.physical.cta")} <ArrowIcon className="size-4" />
        </Link>
      </div>

      {error && <div className="mt-6"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}

      {showForm && (
        <Card className="mt-6 p-5 sm:p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl">{t("garage.add.title")}</h2>
            <span className="text-xs text-ink-faint">{t("garage.plateHint")}</span>
          </div>
          <form onSubmit={addVehicle} className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" noValidate>
            <Field label={t("garage.make")} htmlFor="make">
              <Input id="make" required value={draft.make} onChange={(event) => update("make", event.target.value)} placeholder={t("garage.placeholder.make")} />
            </Field>
            <Field label={t("garage.model")} htmlFor="model">
              <Input id="model" required value={draft.model} onChange={(event) => update("model", event.target.value)} placeholder={t("garage.placeholder.model")} />
            </Field>
            <Field label={t("garage.plate")} htmlFor="plate">
              <Input
                id="plate"
                required
                value={draft.plate}
                onChange={(event) => update("plate", formatPlateLive(event.target.value).slice(0, 13))}
                placeholder={t("garage.placeholder.plate")}
                autoCapitalize="characters"
                spellCheck={false}
              />
            </Field>
            <Field label={t("garage.year")} htmlFor="year" hint={t("common.optional")}>
              <Input id="year" type="number" min={1950} max={2100} value={draft.year} onChange={(event) => update("year", event.target.value)} placeholder={t("garage.placeholder.year")} />
            </Field>
            <Field label={t("garage.fuel")} htmlFor="fuel" hint={t("common.optional")}>
              <Select id="fuel" value={draft.fuel_type} onChange={(event) => update("fuel_type", event.target.value)}>
                <option value="">—</option>
                {fuelTypes.map((fuel) => (
                  <option key={fuel.id} value={fuel.id}>{labelFor(fuel, locale)}</option>
                ))}
              </Select>
            </Field>
            <Field label={t("garage.transmission")} htmlFor="transmission" hint={t("common.optional")}>
              <Select id="transmission" value={draft.transmission} onChange={(event) => update("transmission", event.target.value)}>
                <option value="">—</option>
                {transmissions.map((option) => (
                  <option key={option.id} value={option.id}>{labelFor(option, locale)}</option>
                ))}
              </Select>
            </Field>
            <Field label={t("garage.nickname")} htmlFor="nickname" hint={t("common.optional")}>
              <Input id="nickname" value={draft.nickname} onChange={(event) => update("nickname", event.target.value)} placeholder={t("garage.placeholder.nickname")} />
            </Field>
            <Field label={t("garage.odometer")} htmlFor="odometer" hint={t("common.optional")}>
              <Input id="odometer" type="number" min={0} value={draft.odometer_km} onChange={(event) => update("odometer_km", event.target.value)} placeholder={t("garage.placeholder.odometer")} />
            </Field>
            <div className="flex items-end gap-2">
              <Button type="submit" loading={saving} className="flex-1">
                {t("garage.add.submit")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => { setShowForm(false); setFormError(null); }}>
                {t("common.cancel")}
              </Button>
            </div>
            {formError && (
              <p role="alert" className="sm:col-span-2 lg:col-span-3 rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-4 py-2.5 text-sm text-terracotta-dark">
                {formError}
              </p>
            )}
          </form>
        </Card>
      )}

      <div className="mt-8">
        {vehicles === null ? (
          error ? null : <LoadingBlock label={t("common.loading")} />
        ) : vehicles.length === 0 ? (
          !showForm && (
            <EmptyState
              title={t("garage.empty.title")}
              body={t("garage.empty.body")}
              action={<Button onClick={() => setShowForm(true)}><PlusIcon className="size-4" /> {t("garage.add.title")}</Button>}
            />
          )
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {vehicles.map((vehicle) => (
              <Card key={vehicle.id} className="p-5 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="grid size-11 place-items-center rounded-xl bg-teal-soft text-teal">
                      <CarIcon className="size-6" />
                    </span>
                    <div>
                      <h2 className="text-xl leading-tight">
                        {vehicle.nickname || `${vehicle.make} ${vehicle.model}`}
                      </h2>
                      <p className="text-xs text-ink-faint">
                        {vehicle.make} {vehicle.model}{vehicle.year ? ` · ${vehicle.year}` : ""}
                      </p>
                    </div>
                  </div>
                  <span className="rounded-lg border border-line bg-paper px-2 py-1 font-mono text-xs font-semibold tracking-wide">
                    {vehicle.plate}
                  </span>
                </div>

                <dl className="mt-5 grid grid-cols-3 gap-2 border-t border-line pt-4 text-xs">
                  <div>
                    <dt className="text-ink-faint">{t("garage.fuel")}</dt>
                    <dd className="mt-0.5 font-semibold">{fuelTypeLabel(vehicle.fuel_type, locale) || "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-faint">{t("garage.transmission")}</dt>
                    <dd className="mt-0.5 font-semibold">{transmissionLabel(vehicle.transmission, locale) || "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-faint">{t("garage.odometer")}</dt>
                    <dd className="mt-0.5 font-semibold">{formatOdometer(vehicle.odometer_km)}</dd>
                  </div>
                </dl>

                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <Link
                    href={`/book?vehicle=${vehicle.id}`}
                    className="inline-flex items-center gap-2 rounded-full bg-terracotta px-4 py-2 text-xs font-semibold text-[#fff8ef] hover:bg-terracotta-dark"
                  >
                    <WrenchIcon className="size-3.5" /> {t("nav.book")}
                  </Link>
                  <Link
                    href="/bookings"
                    className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-xs font-semibold text-ink-soft hover:border-ink/30 hover:text-ink"
                  >
                    <DocIcon className="size-3.5" /> {t("booking.timeline")}
                  </Link>
                  <button
                    type="button"
                    onClick={() => void removeVehicle(vehicle)}
                    disabled={removing === vehicle.id}
                    className="ml-auto text-xs font-semibold text-ink-faint hover:text-terracotta disabled:opacity-50"
                  >
                    {t("common.delete")}
                  </button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      {vehicles && vehicles.length > 0 && (
        <div className="mt-10 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-line bg-[#fbf8f1] px-5 py-4">
          <div className="flex items-center gap-3">
            <GarageIcon className="size-5 text-teal" />
            <p className="text-sm text-ink-soft">
              {vehicles.length}{" "}
              {t(vehicles.length === 1 ? "garage.vehicleCountOne" : "garage.vehicleCount")} ·{" "}
              {t("garage.subtitle")}
            </p>
          </div>
          <Link href="/book" className="inline-flex items-center gap-2 text-sm font-semibold text-terracotta hover:underline">
            {t("nav.book")} <ArrowIcon className="size-4" />
          </Link>
        </div>
      )}
    </div>
  );
}
