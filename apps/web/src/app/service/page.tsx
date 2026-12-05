"use client";

/**
 * The guided service request.
 *
 * This replaces the single long form on `/book` with four short steps that use
 * the same `POST /api/v1/bookings` contract, the same client-side validation
 * helpers and the same server-authoritative pricing. No amount is ever sent
 * from the browser; the customer sees the taxonomy's indicative estimate band
 * and the server computes the real total after a provider invoices.
 *
 * `/book` still exists and keeps working — the Service tab links here, and the
 * old route remains available for bookmarks and existing tests.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Booking } from "@clutchd/contracts";
import {
  estimateForIssue,
  getIssueTag,
  getService,
  issueTags,
  labelFor,
  serviceCategories,
  type ServiceCategoryDefinition,
} from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, formatPaiseRange } from "@/lib/format";
import { isPastDateTime } from "@/lib/validation";
import { CustomerScreen, useAppShell } from "@/components/app/app-shell";
import { issueIcon, vehicleTitle } from "@/components/app/cards";
import {
  Button,
  Card,
  Chip,
  ErrorNotice,
  Field,
  Input,
  LoadingBlock,
  SkeletonCard,
  Textarea,
} from "@/components/ui";
import {
  ArrowIcon,
  CarIcon,
  CheckIcon,
  ClockIcon,
  MapIcon,
  PinIcon,
  PlusIcon,
  ShieldIcon,
  WrenchIcon,
} from "@/components/icons";

type Step = "category" | "issue" | "vehicle" | "details";
const STEPS: readonly Step[] = ["category", "issue", "vehicle", "details"];

export default function ServicePage() {
  return (
    <CustomerScreen>
      <ServiceScreen />
    </CustomerScreen>
  );
}

function ServiceScreen() {
  const { t, locale } = useI18n();
  const shell = useAppShell();
  const router = useRouter();

  const [step, setStep] = useState<Step>("category");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [issueTag, setIssueTag] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [vehicleId, setVehicleId] = useState("");
  const [description, setDescription] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"asap" | "later">("asap");
  const [scheduledAt, setScheduledAt] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const selectedIssue = getIssueTag(issueTag);
  const selectedService = getService(serviceId);
  const estimate = useMemo(() => estimateForIssue(issueTag), [issueTag]);

  // Honour `?issue=` and `?vehicle=` so Home tiles and vehicle cards can jump
  // straight into a prefilled request. Read from `window.location.search` to
  // avoid a Suspense boundary, as the repo convention requires.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const issue = params.get("issue");
    if (issue && getIssueTag(issue)) {
      setIssueTag(issue);
      setStep("vehicle");
    }
    const vehicle = params.get("vehicle");
    if (vehicle) setVehicleId(vehicle);
  }, []);

  useEffect(() => {
    if (!shell.vehicles || shell.vehicles.length === 0) return;
    setVehicleId((current) =>
      current && shell.vehicles!.some((vehicle) => vehicle.id === current)
        ? current
        : shell.vehicles![0]!.id,
    );
  }, [shell.vehicles]);

  const stepIndex = STEPS.indexOf(step);
  const category = serviceCategories.find((item) => item.id === categoryId) ?? null;
  const selectedVehicle =
    shell.vehicles?.find((vehicle) => vehicle.id === vehicleId) ?? shell.vehicles?.[0] ?? null;

  function goNext() {
    setSubmitError(null);
    if (step === "category") {
      setStep("issue");
      return;
    }
    if (step === "issue") {
      setStep("vehicle");
      return;
    }
    if (step === "vehicle") {
      setStep("details");
    }
  }

  function goBack() {
    setSubmitError(null);
    const previous = STEPS[Math.max(0, stepIndex - 1)];
    if (previous) setStep(previous);
  }

  async function submit() {
    setSubmitError(null);
    if (!vehicleId || !shell.vehicles?.some((vehicle) => vehicle.id === vehicleId)) {
      setSubmitError(t("service.error.vehicle"));
      return;
    }
    if (!issueTag && !serviceId && description.trim().length < 4) {
      setSubmitError(t("service.error.issue"));
      return;
    }
    if (scheduleMode === "later" && isPastDateTime(scheduledAt)) {
      setSubmitError(t("service.error.schedule"));
      return;
    }
    // The address and the coordinates must describe one confirmed point. While
    // a lookup is in flight the label belongs to the previous pin, so a booking
    // created now would carry the wrong place; after a failed lookup with no
    // label at all there is nothing to send. Both refuse, in the customer's
    // language, instead of posting a placeholder or a mismatched pair.
    const readiness = shell.readiness;
    if (!readiness.ready) {
      setSubmitError(t(readiness.reason));
      return;
    }

    setSubmitting(true);
    try {
      const booking = await api.post<Booking>("/api/v1/bookings", {
        vehicle_id: vehicleId,
        issue_tag: issueTag || null,
        service_id: serviceId || null,
        description: description.trim() || null,
        // Read from the same snapshot the guard above validated: `readiness`
        // carries the location it approved, so the coordinates and the address
        // cannot drift apart between the check and the request.
        lat: readiness.location.lat,
        lon: readiness.location.lon,
        address: readiness.location.address?.trim() || null,
        scheduled_at:
          scheduleMode === "later" && scheduledAt
            ? new Date(scheduledAt).toISOString()
            : null,
      });
      router.push(`/bookings/${booking.id}?created=1`);
    } catch (caught) {
      setSubmitError(errorMessage(caught, t));
    } finally {
      setSubmitting(false);
    }
  }

  const stepLabels: Record<Step, string> = {
    category: t("service.step.category"),
    issue: t("service.step.issue"),
    vehicle: t("service.step.vehicle"),
    details: t("service.step.details"),
  };

  return (
    <div className="app-width space-y-4 py-4">
      <header>
        <p className="eyebrow">{t("app.nav.service")}</p>
        <h1 className="mt-1 text-2xl font-semibold leading-tight text-ink">{t("service.title")}</h1>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-soft">{t("service.subtitle")}</p>
      </header>

      {/* Progress */}
      <div aria-hidden className="flex items-center gap-1.5">
        {STEPS.map((item, index) => (
          <span
            key={item}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${
              index <= stepIndex ? "bg-electric" : "bg-line-strong/60"
            }`}
          />
        ))}
      </div>
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-electric">
        {stepIndex + 1} / {STEPS.length} · {stepLabels[step]}
      </p>

      {submitError && <ErrorNotice message={submitError} />}

      {step === "category" && (
        <Card className="animate-rise p-4">
          <h2 className="text-[15px] font-semibold text-ink">{t("service.category.title")}</h2>
          <p className="mt-0.5 text-[11px] text-ink-faint">{t("service.category.hint")}</p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {serviceCategories.map((item) => (
              <CategoryTile
                key={item.id}
                category={item}
                active={categoryId === item.id}
                label={labelFor(item, locale)}
                onSelect={() => {
                  setCategoryId(item.id);
                  setServiceId("");
                  setIssueTag("");
                  setStep("issue");
                }}
              />
            ))}
          </div>
        </Card>
      )}

      {step === "issue" && (
        <Card className="animate-rise p-4">
          <h2 className="text-[15px] font-semibold text-ink">{t("service.issue.title")}</h2>
          <p className="mt-0.5 text-[11px] text-ink-faint">{t("service.issue.hint")}</p>
          <div className="mt-3 grid gap-1.5">
            {issueTags.map((tag) => {
              const Icon = issueIcon(tag.id);
              const active = issueTag === tag.id;
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setIssueTag(active ? "" : tag.id);
                    setServiceId("");
                  }}
                  className={`flex min-h-12 items-center gap-3 rounded-2xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? "border-electric/45 bg-electric-soft/70"
                      : "border-line/80 bg-white/60 hover:border-electric/30"
                  }`}
                >
                  <span
                    className={`grid size-8 shrink-0 place-items-center rounded-xl ${
                      active ? "bg-electric text-white" : "bg-electric-soft text-electric"
                    }`}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold text-ink">
                      {labelFor(tag, locale)}
                    </span>
                    <span className="metric block text-[10.5px] text-ink-faint">
                      {formatPaiseRange(tag.estimate_paise.min, tag.estimate_paise.max)}
                    </span>
                  </span>
                  {active && <CheckIcon className="size-4 text-electric" />}
                </button>
              );
            })}
          </div>

          {category && category.services.length > 0 && (
            <div className="mt-4 border-t border-line/70 pt-3">
              <p className="text-[11px] font-semibold text-ink-soft">{t("service.issue.or")}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {category.services.map((service) => (
                  <Chip
                    key={service.id}
                    active={serviceId === service.id}
                    onClick={() => {
                      setServiceId(service.id === serviceId ? "" : service.id);
                      setIssueTag("");
                    }}
                  >
                    {labelFor(service, locale)}
                  </Chip>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}

      {step === "vehicle" && (
        <div className="animate-rise space-y-3">
          <Card className="p-4">
            <h2 className="text-[15px] font-semibold text-ink">{t("service.vehicle.title")}</h2>
            {shell.vehicles === null ? (
              shell.vehiclesError ? (
                <div className="mt-3">
                  <ErrorNotice
                    message={t("errors.generic")}
                    onRetry={shell.reloadVehicles}
                    retryLabel={t("common.retry")}
                  />
                </div>
              ) : (
                <div className="mt-3 space-y-2">
                  <SkeletonCard lines={1} />
                </div>
              )
            ) : shell.vehicles.length === 0 ? (
              <div className="mt-3 rounded-2xl border border-dashed border-line-strong bg-white/50 p-4 text-center">
                <p className="text-[13px] font-semibold text-ink">{t("service.vehicle.empty")}</p>
                <p className="mt-1 text-[11px] text-ink-faint">{t("service.vehicle.emptyBody")}</p>
                <Link
                  href="/vehicles"
                  className="mt-3 inline-flex min-h-9 items-center gap-1.5 rounded-full bg-royal px-3.5 text-[11px] font-semibold text-white"
                >
                  <PlusIcon className="size-3.5" /> {t("vehicles.add")}
                </Link>
              </div>
            ) : (
              <div className="mt-3 grid gap-2">
                {shell.vehicles.map((vehicle) => {
                  const active = vehicle.id === vehicleId;
                  return (
                    <button
                      key={vehicle.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setVehicleId(vehicle.id)}
                      className={`flex min-h-14 items-center gap-3 rounded-2xl border px-3 py-2 text-left transition-colors ${
                        active
                          ? "border-electric/45 bg-electric-soft/70"
                          : "border-line/80 bg-white/60 hover:border-electric/30"
                      }`}
                    >
                      <span
                        className={`grid size-9 shrink-0 place-items-center rounded-xl ${
                          active ? "bg-electric text-white" : "bg-electric-soft text-electric"
                        }`}
                      >
                        <CarIcon className="size-4.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-ink">
                          {vehicleTitle(vehicle)}
                        </span>
                        <span className="metric block text-[10.5px] text-ink-faint">
                          {vehicle.plate}
                        </span>
                      </span>
                      {active && <CheckIcon className="size-4 text-electric" />}
                    </button>
                  );
                })}
              </div>
            )}
          </Card>

          <Card className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-semibold text-ink">{t("book.location")}</h2>
                <p className="mt-0.5 text-[11px] text-ink-faint">{t("book.locationHint")}</p>
              </div>
              <button
                type="button"
                onClick={shell.openMap}
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full bg-royal px-3 text-[11px] font-semibold text-white"
              >
                <MapIcon className="size-3.5" /> {t("map.expand")}
              </button>
            </div>
            <button
              type="button"
              onClick={shell.openMap}
              data-testid="service-location"
              className="mt-2.5 flex w-full items-center gap-2 rounded-2xl border border-line/80 bg-white/60 px-3 py-2.5 text-left"
            >
              <PinIcon className="size-4 shrink-0 text-electric" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12.5px] font-semibold text-ink">
                  {shell.location.status === "resolving"
                    ? t("map.locatingAddress")
                    : shell.location.address || t("map.chooseLocation")}
                </span>
                <span className="metric block text-[10.5px] text-ink-faint">
                  {shell.location.lat.toFixed(4)}, {shell.location.lon.toFixed(4)}
                </span>
              </span>
              <ArrowIcon className="size-4 text-ink-faint" />
            </button>
          </Card>
        </div>
      )}

      {step === "details" && (
        <div className="animate-rise space-y-3">
          <Card className="p-4">
            <h2 className="text-[15px] font-semibold text-ink">{t("service.description.title")}</h2>
            <p className="mt-0.5 text-[11px] text-ink-faint">{t("service.description.hint")}</p>
            <label htmlFor="service-description" className="sr-only">
              {t("book.description")}
            </label>
            <Textarea
              id="service-description"
              className="mt-2.5"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t("book.descriptionPlaceholder")}
              maxLength={2000}
            />
          </Card>

          <Card className="p-4">
            <h2 className="text-[15px] font-semibold text-ink">{t("service.schedule.title")}</h2>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <Chip active={scheduleMode === "asap"} onClick={() => setScheduleMode("asap")}>
                {t("service.schedule.asap")}
              </Chip>
              <Chip active={scheduleMode === "later"} onClick={() => setScheduleMode("later")}>
                {t("service.schedule.later")}
              </Chip>
            </div>
            {scheduleMode === "later" && (
              <div className="mt-3">
                <Field label={t("book.schedule")} htmlFor="service-schedule">
                  <Input
                    id="service-schedule"
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(event) => setScheduledAt(event.target.value)}
                  />
                </Field>
              </div>
            )}
          </Card>

          <Card tone="surface" className="p-4">
            <h2 className="text-[15px] font-semibold text-ink">{t("service.review.title")}</h2>
            <dl className="mt-2.5 space-y-2 text-[12px]">
              <SummaryRow label={t("service.step.issue")} value={
                selectedIssue
                  ? labelFor(selectedIssue, locale)
                  : selectedService
                    ? labelFor(selectedService, locale)
                    : description.slice(0, 40) || "—"
              } />
              <SummaryRow
                label={t("service.step.vehicle")}
                value={selectedVehicle ? vehicleTitle(selectedVehicle) : "—"}
              />
              <SummaryRow
                label={t("service.review.location")}
                value={
                  shell.location.status === "resolving"
                    ? t("map.locatingAddress")
                    : shell.location.address || t("map.chooseLocation")
                }
              />
              <SummaryRow
                label={t("service.step.details")}
                value={
                  scheduleMode === "later" && scheduledAt
                    ? formatDateTime(new Date(scheduledAt).toISOString(), locale === "ta" ? "ta-IN" : "en-IN")
                    : t("service.schedule.asap")
                }
              />
            </dl>
            <div className="mt-3 rounded-2xl bg-electric-soft/60 px-3 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-ink-faint">
                {t("service.review.estimate")}
              </p>
              <p className="metric mt-0.5 text-lg font-semibold text-royal">
                {selectedIssue ? formatPaiseRange(estimate.min, estimate.max) : t("common.estimatePending")}
              </p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-ink-soft">
                {t("service.review.note")}
              </p>
            </div>
            <p className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-ink-faint">
              <ShieldIcon className="mt-0.5 size-3.5 shrink-0" />
              {t("service.review.fees")}
            </p>
          </Card>
        </div>
      )}

      {/*
        Step footer. It sticks above the floating nav (which is ~3.4rem tall and
        sits 0.75rem off the bottom), so the offset is expressed in the same
        units as the nav rather than a magic number, and the bar is a full-width
        card instead of a floating pill that overlapped the choices above it.
        `app-bottom-space` on the shell reserves the rest of the clearance.
      */}
      <div className="sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom,0px))] z-30 flex items-center gap-2 rounded-[var(--radius-pill)] border border-white/80 bg-white/92 p-1.5 shadow-[var(--shadow-float)] backdrop-blur-xl">
        {stepIndex > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={goBack}>
            {t("service.back")}
          </Button>
        )}
        {step === "details" ? (
          <Button
            type="button"
            size="md"
            className="flex-1"
            onClick={() => void submit()}
            data-testid="service-submit"
            loading={submitting}
            disabled={!vehicleId || shell.vehicles?.length === 0 || !shell.readiness.ready}
          >
            {submitting
              ? t("service.submitting")
              : shell.readiness.ready
                ? t("service.submit")
                : t(shell.readiness.reason)}
            <ArrowIcon className="size-4" />
          </Button>
        ) : (
          <Button
            type="button"
            size="md"
            className="flex-1"
            onClick={goNext}
            disabled={step === "vehicle" && (shell.vehicles?.length ?? 0) === 0}
          >
            {t("service.next")} <ArrowIcon className="size-4" />
          </Button>
        )}
      </div>

      <p className="pb-2 text-center text-[10.5px] leading-relaxed text-ink-faint">
        {t("book.cancelNote")}
      </p>
    </div>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line/60 pb-2 last:border-0 last:pb-0">
      <dt className="shrink-0 text-ink-faint">{label}</dt>
      <dd className="min-w-0 truncate text-right font-semibold text-ink">{value}</dd>
    </div>
  );
}

const CATEGORY_ICONS = {
  repair: WrenchIcon,
  maintenance: ShieldIcon,
  diagnostics: ClockIcon,
  roadside: PinIcon,
} as const;

function CategoryTile({
  category,
  label,
  active,
  onSelect,
}: {
  category: ServiceCategoryDefinition;
  label: string;
  active: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const Icon = CATEGORY_ICONS[category.id as keyof typeof CATEGORY_ICONS] ?? WrenchIcon;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`flex min-h-20 flex-col items-start gap-2 rounded-2xl border p-3 text-left transition-colors ${
        active
          ? "border-electric/45 bg-electric-soft/70"
          : "border-line/80 bg-white/60 hover:border-electric/30"
      }`}
    >
      <span className="grid size-8 place-items-center rounded-xl bg-royal text-white">
        <Icon className="size-4" />
      </span>
      <span className="text-[12.5px] font-semibold leading-tight text-ink">{label}</span>
      <span className="text-[10px] text-ink-faint">{t("service.category.count", { count: category.services.length })}</span>
    </button>
  );
}
