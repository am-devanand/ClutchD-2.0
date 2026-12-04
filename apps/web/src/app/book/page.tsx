"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Booking, Vehicle } from "@clutchd/contracts";
import { estimateForIssue, getIssueTag, issueTags, labelFor, serviceCategories } from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { DEFAULT_CITY, DEFAULT_LAT, DEFAULT_LON } from "@/lib/config";
import { formatPaiseRange } from "@/lib/format";
import { isPastDateTime, parseCoordinate } from "@/lib/validation";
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
  Textarea,
} from "@/components/ui";
import { ArrowIcon, CheckIcon, ClockIcon, PinIcon, SparkIcon, WrenchIcon } from "@/components/icons";

export default function BookPage() {
  return (
    <AuthGuard>
      <Book />
    </AuthGuard>
  );
}

function Book() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [locating, setLocating] = useState(false);

  const [vehicleId, setVehicleId] = useState("");
  const [issueTag, setIssueTag] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [lat, setLat] = useState(String(DEFAULT_LAT));
  const [lon, setLon] = useState(String(DEFAULT_LON));
  const [scheduledAt, setScheduledAt] = useState("");

  async function load() {
    setLoadError(null);
    try {
      const list = await api.get<Vehicle[]>("/api/v1/vehicles");
      setVehicles(list);
    } catch (caught) {
      setLoadError(errorMessage(caught, t));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const issue = params.get("issue");
    if (issue && getIssueTag(issue)) setIssueTag(issue);
    const vehicle = params.get("vehicle");
    if (vehicle) setVehicleId(vehicle);
  }, []);

  useEffect(() => {
    if (!vehicles || vehicles.length === 0) return;
    setVehicleId((current) =>
      current && vehicles.some((vehicle) => vehicle.id === current)
        ? current
        : vehicles[0]!.id,
    );
  }, [vehicles]);

  const estimate = useMemo(() => estimateForIssue(issueTag), [issueTag]);
  const selectedIssue = getIssueTag(issueTag);

  function useCurrentLocation() {
    if (!navigator.geolocation) {
      setSubmitError(t("book.locationUnsupported"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLat(position.coords.latitude.toFixed(6));
        setLon(position.coords.longitude.toFixed(6));
        setLocating(false);
      },
      () => {
        setSubmitError(t("book.locationDenied"));
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    if (!vehicleId || !vehicles?.some((vehicle) => vehicle.id === vehicleId)) {
      setSubmitError(t("book.error.vehicle"));
      return;
    }
    if (!issueTag && !serviceId && description.trim().length < 4) {
      setSubmitError(t("book.error.issue"));
      return;
    }
    const latitude = parseCoordinate(lat, "lat");
    const longitude = parseCoordinate(lon, "lon");
    if (latitude === null || longitude === null) {
      setSubmitError(t("book.error.location"));
      return;
    }
    if (isPastDateTime(scheduledAt)) {
      setSubmitError(t("book.error.schedule"));
      return;
    }

    setSubmitting(true);
    try {
      const booking = await api.post<Booking>("/api/v1/bookings", {
        vehicle_id: vehicleId,
        issue_tag: issueTag || null,
        service_id: serviceId || null,
        description: description.trim() || null,
        lat: latitude,
        lon: longitude,
        address: address.trim() || null,
        scheduled_at: scheduledAt ? new Date(scheduledAt).toISOString() : null,
      });
      router.push(`/bookings/${booking.id}?created=1`);
    } catch (caught) {
      setSubmitError(errorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={t("book.title")}
        body={t("book.subtitle")}
      />

      {loadError && <div className="mt-6"><ErrorNotice message={loadError} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}

      {vehicles === null ? (
        loadError ? null : <div className="mt-8"><LoadingBlock label={t("common.loading")} /></div>
      ) : vehicles.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            title={t("book.noVehicles")}
            body={t("garage.empty.body")}
            action={
              <Link href="/garage" className="inline-flex items-center gap-2 rounded-full bg-terracotta px-5 py-2.5 text-sm font-semibold text-[#fff8ef] hover:bg-terracotta-dark">
                {t("garage.add.title")} <ArrowIcon className="size-4" />
              </Link>
            }
          />
        </div>
      ) : (
        <form onSubmit={submit} className="mt-8 grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="space-y-5">
            <Card className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-xl"><WrenchIcon className="size-5 text-terracotta" /> {t("book.issue")}</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field label={t("book.vehicle")} htmlFor="vehicle">
                  <Select id="vehicle" value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} required>
                    {vehicles.map((vehicle) => (
                      <option key={vehicle.id} value={vehicle.id}>
                        {vehicle.nickname || `${vehicle.make} ${vehicle.model}`} · {vehicle.plate}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("book.issue")} htmlFor="issue" hint={t("book.estimateNote")}>
                  <Select id="issue" value={issueTag} onChange={(event) => { setIssueTag(event.target.value); setServiceId(""); }}>
                    <option value="">—</option>
                    {issueTags.map((tag) => (
                      <option key={tag.id} value={tag.id}>{labelFor(tag, locale)}</option>
                    ))}
                  </Select>
                </Field>
                <Field label={t("book.service")} htmlFor="service">
                  <Select id="service" value={serviceId} onChange={(event) => { setServiceId(event.target.value); setIssueTag(""); }}>
                    <option value="">—</option>
                    {serviceCategories.map((category) => (
                      <optgroup key={category.id} label={labelFor(category, locale)}>
                        {category.services.map((service) => (
                          <option key={service.id} value={service.id}>{labelFor(service, locale)}</option>
                        ))}
                      </optgroup>
                    ))}
                  </Select>
                </Field>
                <Field label={t("book.schedule")} htmlFor="schedule">
                  <Input id="schedule" type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} />
                </Field>
              </div>
              <div className="mt-4">
                <Field label={t("book.description")} htmlFor="description">
                  <Textarea
                    id="description"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder={t("book.descriptionPlaceholder")}
                    maxLength={2000}
                  />
                </Field>
              </div>
            </Card>

            <Card className="p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="flex items-center gap-2 text-xl"><PinIcon className="size-5 text-teal" /> {t("book.location")}</h2>
                <Button type="button" variant="secondary" size="sm" onClick={useCurrentLocation} loading={locating}>
                  {t("book.useLocation")}
                </Button>
              </div>
              <p className="mt-1 text-xs text-ink-faint">{t("book.locationHint")}</p>
              <Link href="/garages" className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-terracotta hover:underline">
                {t("garage.physical.cta")} <ArrowIcon className="size-3.5" />
              </Link>
              <div className="mt-4 grid gap-4 sm:grid-cols-3">
                <Field label={t("book.latitude")} htmlFor="lat" hint={t("common.required")}>
                  <Input id="lat" inputMode="decimal" value={lat} onChange={(event) => setLat(event.target.value)} required />
                </Field>
                <Field label={t("book.longitude")} htmlFor="lon" hint={t("common.required")}>
                  <Input id="lon" inputMode="decimal" value={lon} onChange={(event) => setLon(event.target.value)} required />
                </Field>
                <Field label={t("book.address")} htmlFor="address" hint={t("common.optional")}>
                  <Input id="address" value={address} onChange={(event) => setAddress(event.target.value)} placeholder={t("book.placeholder.address")} />
                </Field>
              </div>
            </Card>
          </div>

          <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
            <Card className="overflow-hidden">
              <div className="bg-ink px-5 py-4 text-paper">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-paper/60">{t("book.estimate")}</p>
                <p className="mt-1 font-display text-3xl">
                  {formatPaiseRange(estimate.min, estimate.max)}
                </p>
                {selectedIssue && (
                  <p className="mt-1 text-xs text-paper/70">
                    {labelFor(selectedIssue, locale)} · {t("book.urgency", { urgency: selectedIssue.urgency })}
                  </p>
                )}
              </div>
              <div className="space-y-3 px-5 py-5 text-sm text-ink-soft">
                <p className="flex gap-2.5"><CheckIcon className="mt-0.5 size-4 shrink-0 text-teal" /> {t("book.estimateNote")}</p>
                <p className="flex gap-2.5"><ClockIcon className="mt-0.5 size-4 shrink-0 text-teal" /> {t("book.offersNote")}</p>
                <p className="flex gap-2.5"><SparkIcon className="mt-0.5 size-4 shrink-0 text-teal" /> {t("book.feesNote")}</p>
              </div>
            </Card>

            {submitError && <ErrorNotice message={submitError} />}

            <Button type="submit" size="lg" className="w-full" loading={submitting}>
              {t("book.submit")} <ArrowIcon className="size-4" />
            </Button>
            <p className="px-1 text-center text-xs text-ink-faint">{t("book.cancelNote")}</p>
          </aside>
        </form>
      )}
    </div>
  );
}
