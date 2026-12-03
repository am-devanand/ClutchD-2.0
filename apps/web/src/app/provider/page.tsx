"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVisibilityPolling } from "@/lib/polling";
import { useRouter } from "next/navigation";
import type { Booking, BookingOffer, Provider } from "@clutchd/contracts";
import {
  allServices,
  bookingStatusLabel,
  expertiseOptions,
  getIssueTag,
  getService,
  kycDocumentTypeLabel,
  kycDocumentTypes,
  kycStatusLabel,
  labelFor,
  providerKindLabel,
} from "@clutchd/domain";
import { api, errorMessage } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { DEFAULT_CITY, DEFAULT_LAT, DEFAULT_LON } from "@/lib/config";
import { formatDateTime, formatDistance, formatMoney } from "@/lib/format";
import { actionableOffers, bookingAmountPaise, isOfferExpired } from "@/lib/booking";
import { parseCoordinate, parseIntInRange } from "@/lib/validation";
import { AuthGuard } from "@/components/auth-guard";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Field,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  StatusBadge,
  SuccessNotice,
} from "@/components/ui";
import { ArrowIcon, CheckIcon, DocIcon, PlusIcon, ShieldIcon, StarIcon } from "@/components/icons";

interface KycDocument {
  id: string;
  document_type: string;
  status: string;
  notes: string | null;
  created_at: string;
}

interface ProviderDraft {
  kind: "mechanic" | "virtual_garage" | "physical_garage";
  display_name: string;
  phone: string;
  upi_id: string;
  description: string;
  lat: string;
  lon: string;
  storage_capacity: string;
  access_hours: string;
  bay_count: string;
  opening_hours: string;
  expertise: string[];
  services: string[];
}

const initialDraft: ProviderDraft = {
  kind: "mechanic",
  display_name: "",
  phone: "",
  upi_id: "",
  description: "",
  lat: String(DEFAULT_LAT),
  lon: String(DEFAULT_LON),
  storage_capacity: "",
  access_hours: "",
  bay_count: "",
  opening_hours: "",
  expertise: [],
  services: [],
};

export default function ProviderConsolePage() {
  return (
    <AuthGuard>
      <ProviderConsole />
    </AuthGuard>
  );
}

function ProviderConsole() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [offers, setOffers] = useState<BookingOffer[]>([]);
  const [jobs, setJobs] = useState<Booking[]>([]);
  const [docs, setDocs] = useState<Record<string, KycDocument[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [draft, setDraft] = useState<ProviderDraft>(initialDraft);
  const [formError, setFormError] = useState<string | null>(null);
  const [kycFor, setKycFor] = useState<string | null>(null);
  const [kycType, setKycType] = useState("aadhaar");
  const [kycIdentifier, setKycIdentifier] = useState("");

  const services = useMemo(() => allServices(), []);

  const load = async () => {
    setError(null);
    try {
      const mine = await api.get<Provider[]>("/api/v1/providers/me");
      setProviders(mine);
      // Offers arrive through provider memberships too, so they are fetched even
      // when this account owns no provider profile.
      const [offerList, jobList] = await Promise.all([
        api.get<BookingOffer[]>("/api/v1/offers/mine").catch(() => [] as BookingOffer[]),
        api.get<Booking[]>(`/api/v1/bookings?as_role=provider&limit=25`).catch(() => [] as Booking[]),
      ]);
      setOffers(actionableOffers(offerList));
      setJobs(jobList);
      // Only prompt profile creation for a brand-new provider account. A staff
      // member sees their team's offers and should not be nudged into creating
      // a duplicate profile.
      if (mine.length === 0 && offerList.length === 0 && jobList.length === 0) {
        setShowCreate(true);
      }
      const docEntries = await Promise.all(
        mine.map(async (provider) => {
          const list = await api.get<KycDocument[]>(`/api/v1/providers/${provider.id}/kyc`).catch(() => []);
          return [provider.id, list] as const;
        }),
      );
      setDocs(Object.fromEntries(docEntries));
    } catch (caught) {
      setError(errorMessage(caught, t));
    }
  };

  const initialLoad = useRef(false);
  useEffect(() => {
    if (initialLoad.current) return;
    initialLoad.current = true;
    void load();
  }, []);

  // Refresh the provider profile, availability, offers and assigned jobs while
  // the tab is visible. Each request fails independently so one transient error
  // never clears the lists the provider can still act on. The poller skips
  // hidden tabs, de-duplicates overlapping ticks and refreshes on re-focus.
  const pollConsole = useCallback(async () => {
    const [mine, offerList, jobList] = await Promise.all([
      api.get<Provider[]>("/api/v1/providers/me").catch(() => null),
      api.get<BookingOffer[]>("/api/v1/offers/mine").catch(() => null),
      api
        .get<Booking[]>("/api/v1/bookings?as_role=provider&limit=25")
        .catch(() => null),
    ]);
    if (mine) setProviders(mine);
    if (offerList) {
      // Drop anything already expired; an expired offer must never look
      // actionable even if the server response is slightly stale.
      setOffers(actionableOffers(offerList));
    }
    // Jobs also reflect customer cancellations and status changes.
    if (jobList) setJobs(jobList);
  }, []);

  useVisibilityPolling(pollConsole, 15_000);

  async function refresh() {
    setBusy("refresh");
    try {
      await load();
    } finally {
      setBusy(null);
    }
  }

  function update<K extends keyof ProviderDraft>(key: K, value: ProviderDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function toggleList(key: "expertise" | "services", value: string) {
    setDraft((current) => ({
      ...current,
      [key]: current[key].includes(value)
        ? current[key].filter((item) => item !== value)
        : [...current[key], value],
    }));
  }

  async function createProvider(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (draft.display_name.trim().length < 2) {
      setFormError(t("provider.error.name"));
      return;
    }
    const latitude = parseCoordinate(draft.lat, "lat");
    const longitude = parseCoordinate(draft.lon, "lon");
    if (latitude === null || longitude === null) {
      setFormError(t("provider.error.coords"));
      return;
    }
    const storage = parseIntInRange(draft.storage_capacity, 0, 100_000);
    if (!storage.ok) {
      setFormError(t("provider.error.storage"));
      return;
    }
    const bays = parseIntInRange(draft.bay_count, 0, 10_000);
    if (!bays.ok) {
      setFormError(t("provider.error.bays"));
      return;
    }
    setBusy("create");
    try {
      await api.post<Provider>("/api/v1/providers", {
        kind: draft.kind,
        display_name: draft.display_name.trim(),
        lat: latitude,
        lon: longitude,
        city: DEFAULT_CITY,
        phone: draft.phone.trim() || null,
        upi_id: draft.upi_id.trim() || null,
        description: draft.description.trim() || null,
        expertise: draft.expertise,
        services: draft.services,
        storage_capacity: draft.kind === "virtual_garage" ? storage.value : null,
        access_hours: draft.kind === "virtual_garage" ? draft.access_hours.trim() || null : null,
        bay_count: draft.kind === "physical_garage" ? bays.value : null,
        opening_hours: draft.kind === "physical_garage" ? draft.opening_hours.trim() || null : null,
      });
      setDraft(initialDraft);
      setShowCreate(false);
      setNotice(t("provider.create.created"));
      await load();
    } catch (caught) {
      setFormError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function toggleAvailability(provider: Provider) {
    setBusy(`availability:${provider.id}`);
    try {
      await api.patch<Provider>(`/api/v1/providers/${provider.id}`, { available: !provider.available });
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function submitKyc(provider: Provider) {
    setBusy(`kyc:${provider.id}`);
    setError(null);
    try {
      await api.post(`/api/v1/providers/${provider.id}/kyc`, {
        document_type: kycType,
        identifier_masked: kycIdentifier.trim() || null,
      });
      setKycIdentifier("");
      setKycFor(null);
      setNotice(t("provider.kyc.submitted"));
      await load();
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  async function acceptOffer(offer: BookingOffer) {
    if (isOfferExpired(offer.expires_at)) {
      setError(t("provider.expired"));
      return;
    }
    setBusy(`offer:${offer.id}`);
    setError(null);
    try {
      const booking = await api.post<Booking>(`/api/v1/offers/${offer.id}/accept`);
      router.push(`/bookings/${booking.id}`);
    } catch (caught) {
      setError(errorMessage(caught, t));
      setBusy(null);
    }
  }

  async function declineOffer(offer: BookingOffer) {
    setBusy(`offer:${offer.id}`);
    setError(null);
    try {
      await api.post(`/api/v1/offers/${offer.id}/decline`);
      setOffers((current) => current.filter((item) => item.id !== offer.id));
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  const activeJobs = jobs.filter((job) => !["completed", "cancelled", "expired"].includes(job.status));

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader
        eyebrow={t("home.eyebrow")}
        title={t("provider.title")}
        body={t("provider.subtitle")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => void refresh()} loading={busy === "refresh"}>
              {t("common.refresh")}
            </Button>
            <Button variant={providers && providers.length > 0 ? "secondary" : "primary"} onClick={() => setShowCreate((value) => !value)}>
              <PlusIcon className="size-4" /> {t("provider.create.title")}
            </Button>
          </div>
        }
      />

      {error && <div className="mt-6"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}
      {notice && <div className="mt-6"><SuccessNotice message={notice} /></div>}

      {showCreate && (
        <Card className="mt-6 p-5 sm:p-6">
          <h2 className="text-xl">{t("provider.create.title")}</h2>
          <p className="mt-1 text-sm text-ink-soft">{t("provider.profileNote")}</p>
          <form onSubmit={createProvider} className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3" noValidate>
            <Field label={t("provider.kind")} htmlFor="kind">
              <Select id="kind" value={draft.kind} onChange={(event) => update("kind", event.target.value as ProviderDraft["kind"])}>
                {(["mechanic", "virtual_garage", "physical_garage"] as const).map((kind) => (
                  <option key={kind} value={kind}>{providerKindLabel(kind, locale)}</option>
                ))}
              </Select>
            </Field>
            <Field label={t("provider.name")} htmlFor="display_name">
              <Input id="display_name" required value={draft.display_name} onChange={(event) => update("display_name", event.target.value)} placeholder={t("provider.placeholder.name")} />
            </Field>
            <Field label={`${t("auth.phone")} (${t("common.optional")})`} htmlFor="provider_phone">
              <Input id="provider_phone" type="tel" value={draft.phone} onChange={(event) => update("phone", event.target.value)} />
            </Field>
            <Field label={t("provider.latitude")} htmlFor="provider_lat">
              <Input id="provider_lat" inputMode="decimal" value={draft.lat} onChange={(event) => update("lat", event.target.value)} />
            </Field>
            <Field label={t("provider.longitude")} htmlFor="provider_lon">
              <Input id="provider_lon" inputMode="decimal" value={draft.lon} onChange={(event) => update("lon", event.target.value)} />
            </Field>
            <Field label={t("provider.upi")} htmlFor="upi" hint={t("common.optional")}>
              <Input id="upi" value={draft.upi_id} onChange={(event) => update("upi_id", event.target.value)} placeholder={t("provider.placeholder.upi")} />
            </Field>
            {draft.kind === "virtual_garage" && (
              <>
                <Field label={t("provider.storage")} htmlFor="storage">
                  <Input id="storage" type="number" min={0} value={draft.storage_capacity} onChange={(event) => update("storage_capacity", event.target.value)} placeholder="10" />
                </Field>
                <Field label={t("provider.accessHours")} htmlFor="access_hours">
                  <Input id="access_hours" value={draft.access_hours} onChange={(event) => update("access_hours", event.target.value)} placeholder="07:00–21:00" />
                </Field>
              </>
            )}
            {draft.kind === "physical_garage" && (
              <>
                <Field label={t("provider.bays")} htmlFor="bays">
                  <Input id="bays" type="number" min={0} value={draft.bay_count} onChange={(event) => update("bay_count", event.target.value)} placeholder="4" />
                </Field>
                <Field label={t("provider.openingHours")} htmlFor="opening_hours">
                  <Input id="opening_hours" value={draft.opening_hours} onChange={(event) => update("opening_hours", event.target.value)} placeholder="09:00–19:00" />
                </Field>
              </>
            )}
            <div className="sm:col-span-2 lg:col-span-3">
              <Field label={t("provider.description")} htmlFor="description">
                <textarea
                  id="description"
                  value={draft.description}
                  onChange={(event) => update("description", event.target.value)}
                  className="min-h-20 w-full rounded-xl border border-line bg-[#fbf8f1] px-3.5 py-2.5 text-sm focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/15"
                  maxLength={2000}
                />
              </Field>
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <p className="text-xs font-semibold tracking-wide text-ink-soft">{t("provider.expertise")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {expertiseOptions.map((item) => {
                  const selected = draft.expertise.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggleList("expertise", item.id)}
                      aria-pressed={selected}
                      className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                        selected ? "border-teal bg-teal text-[#eff8f4]" : "border-line text-ink-soft hover:border-ink/40"
                      }`}
                    >
                      {labelFor(item, locale)}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <p className="text-xs font-semibold tracking-wide text-ink-soft">{t("provider.services")}</p>
              <div className="mt-2 max-h-44 overflow-y-auto rounded-xl border border-line bg-[#fbf8f1] p-3">
                <div className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {services.map((service) => (
                    <label key={service.id} className="flex items-center gap-2 text-xs text-ink-soft">
                      <input
                        type="checkbox"
                        checked={draft.services.includes(service.id)}
                        onChange={() => toggleList("services", service.id)}
                        className="accent-teal"
                      />
                      {labelFor(service, locale)}
                    </label>
                  ))}
                </div>
              </div>
            </div>
            {formError && (
              <p role="alert" className="sm:col-span-2 lg:col-span-3 rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-4 py-2.5 text-sm text-terracotta-dark">
                {formError}
              </p>
            )}
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
              <Button type="submit" loading={busy === "create"}>{t("provider.create.submit")}</Button>
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>{t("common.cancel")}</Button>
            </div>
          </form>
        </Card>
      )}

      {providers === null ? (
        error ? null : <div className="mt-8"><LoadingBlock label={t("common.loading")} /></div>
      ) : (
        <>
          {providers.length === 0 ? (
            !showCreate && (
              <div className="mt-8">
                <EmptyState
                  title={t("provider.empty")}
                  body={t("provider.membersNote")}
                  action={<Button onClick={() => setShowCreate(true)}><PlusIcon className="size-4" /> {t("provider.create.title")}</Button>}
                />
              </div>
            )
          ) : (
          <section className="mt-8 space-y-4">
            {providers.map((provider) => {
              const providerDocs = docs[provider.id] ?? [];
              const verified = provider.verified;
              return (
                <Card key={provider.id} className="p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-2xl leading-tight">{provider.display_name}</h2>
                        <Badge tone={verified ? "success" : "warning"}>
                          {verified ? <CheckIcon className="size-3" /> : <ShieldIcon className="size-3" />}
                          {verified ? t("provider.verified") : t("provider.pending")}
                        </Badge>
                        <Badge>{providerKindLabel(provider.kind, locale)}</Badge>
                      </div>
                      <p className="mt-1 flex flex-wrap items-center gap-3 text-xs text-ink-faint">
                        <span className="inline-flex items-center gap-1">
                          <StarIcon className="size-3.5 fill-terracotta text-terracotta" />
                          {provider.rating.toFixed(1)} · {provider.rating_count}
                        </span>
                        <span>{provider.city}</span>
                        {provider.upi_id && <span>UPI: {provider.upi_id}</span>}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant={provider.available ? "teal" : "secondary"}
                        size="sm"
                        onClick={() => void toggleAvailability(provider)}
                        loading={busy === `availability:${provider.id}`}
                      >
                        {provider.available ? t("provider.available") : t("provider.unavailable")}
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => setKycFor(kycFor === provider.id ? null : provider.id)}>
                        <DocIcon className="size-3.5" /> {t("provider.kyc")}
                      </Button>
                    </div>
                  </div>

                  {(provider.expertise.length > 0 || provider.services.length > 0) && (
                    <div className="mt-4 flex flex-wrap gap-1.5">
                      {provider.expertise.map((id) => (
                        <span key={id} className="rounded-full bg-paper-deep px-2.5 py-1 text-[11px] text-ink-soft">
                          {labelFor(expertiseOptions.find((item) => item.id === id), locale) || id}
                        </span>
                      ))}
                      {provider.services.map((id) => (
                        <span key={id} className="rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-faint">
                          {labelFor(services.find((item) => item.id === id), locale) || id}
                        </span>
                      ))}
                    </div>
                  )}

                  {kycFor === provider.id && (
                    <div className="mt-5 rounded-xl border border-line bg-paper p-4">
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <h3 className="text-sm font-semibold">{t("provider.kyc")}</h3>
                        <span className="text-xs text-ink-faint">{t("provider.kyc.reviewNote")}</span>
                      </div>
                      <div className="mt-3 grid gap-3 sm:grid-cols-[0.8fr_1fr_auto]">
                        <Select value={kycType} onChange={(event) => setKycType(event.target.value)} aria-label={t("provider.kyc.documentType")}>
                          {kycDocumentTypes.map((type) => (
                            <option key={type.id} value={type.id}>{labelFor(type, locale)}</option>
                          ))}
                        </Select>
                        <Input value={kycIdentifier} onChange={(event) => setKycIdentifier(event.target.value)} placeholder={t("provider.kyc.identifier")} maxLength={40} />
                        <Button onClick={() => void submitKyc(provider)} loading={busy === `kyc:${provider.id}`}>
                          {t("provider.kyc.submit")}
                        </Button>
                      </div>
                      <p className="mt-3 rounded-lg border border-line bg-[#fbf8f1] px-3 py-2 text-xs leading-relaxed text-ink-soft">
                        {t("provider.kyc.note")} {t("provider.kyc.identifierNote")}
                      </p>
                      <ul className="mt-4 divide-y divide-line/70 text-sm">
                        {providerDocs.length === 0 ? (
                          <li className="py-2 text-xs text-ink-faint">{t("provider.kyc.none")}</li>
                        ) : (
                          providerDocs.map((doc) => (
                            <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                              <span className="text-ink-soft">{kycDocumentTypeLabel(doc.document_type, locale)} {doc.notes ? `· ${doc.notes}` : ""}</span>
                              <StatusBadge status={doc.status} label={kycStatusLabel(doc.status, locale)} />
                            </li>
                          ))
                        )}
                      </ul>
                    </div>
                  )}
                </Card>
              );
            })}
          </section>
          )}

          <div className="mt-10 grid gap-6 lg:grid-cols-2">
            <section>
              <div className="flex items-end justify-between gap-3">
                <h2 className="text-2xl">{t("provider.offers")}</h2>
                <span className="text-xs text-ink-faint">{t("provider.openCount", { count: offers.length })}</span>
              </div>
              <div className="mt-4 space-y-3">
                {offers.length === 0 ? (
                  <EmptyState title={t("provider.noOffers")} />
                ) : (
                  offers.map((offer) => {
                    const expired = isOfferExpired(offer.expires_at);
                    return (
                      <Card key={offer.id} className={`p-4 ${expired ? "opacity-70" : ""}`}>
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold">{t("provider.job")} #{offer.booking_id.slice(0, 8)}</p>
                            <p className="mt-1 text-xs text-ink-faint">
                              {t("provider.distanceAway", { distance: formatDistance(offer.distance_m) })} ·{" "}
                              {t("provider.expiresAt", { date: formatDateTime(offer.expires_at) })}
                            </p>
                          </div>
                          <Badge tone={expired ? "neutral" : "warning"}>
                            {expired ? t("provider.expired") : t("provider.offer")}
                          </Badge>
                        </div>
                        <div className="mt-3 flex gap-2">
                          <Button
                            size="sm"
                            variant="teal"
                            className="flex-1"
                            onClick={() => void acceptOffer(offer)}
                            loading={busy === `offer:${offer.id}`}
                            disabled={expired}
                          >
                            {t("provider.accept")}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => void declineOffer(offer)} disabled={busy === `offer:${offer.id}`}>
                            {t("provider.decline")}
                          </Button>
                        </div>
                      </Card>
                    );
                  })
                )}
              </div>
            </section>

            <section>
              <div className="flex items-end justify-between gap-3">
                <h2 className="text-2xl">{t("provider.jobs")}</h2>
                <Link href="/bookings" className="text-xs font-semibold text-terracotta hover:underline">
                  {t("bookings.asProvider")} →
                </Link>
              </div>
              <div className="mt-4 space-y-3">
                {activeJobs.length === 0 ? (
                  <EmptyState title={t("provider.noJobs")} />
                ) : (
                  activeJobs.map((job) => {
                    const tag = getIssueTag(job.issue_tag);
                    const service = getService(job.service_id);
                    const title = tag
                      ? labelFor(tag, locale)
                      : service
                        ? labelFor(service, locale)
                        : t("booking.issue");
                    const amount = bookingAmountPaise(job);
                    return (
                    <Link key={job.id} href={`/bookings/${job.id}`} className="group block">
                      <Card className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 transition-colors group-hover:border-ink/35">
                        <div>
                          <p className="text-sm font-semibold">
                            #{job.id.slice(0, 8)} · {title}
                          </p>
                          <p className="mt-0.5 text-xs text-ink-faint">
                            {formatDateTime(job.created_at)} ·{" "}
                            {amount === null ? t("bookings.estimate") : formatMoney(amount)}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {job.can_invoice === false && (
                            <Badge tone="warning">{t("provider.jobs.ownerInvoice")}</Badge>
                          )}
                          <StatusBadge status={job.status} label={bookingStatusLabel(job.status, locale)} />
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
        </>
      )}
    </div>
  );
}
