"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import type {
  Booking,
  Payment,
  PaymentIntent,
  Provider,
  Review,
  Vehicle,
} from "@clutchd/contracts";
import {
  bookingStatusLabel,
  getIssueTag,
  getService,
  labelFor,
  providerKindLabel,
  rupeesToPaise,
} from "@clutchd/domain";
import { api, errorMessage, isApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import {
  bookingAmountPaise,
  canCustomerCancel as customerMayCancel,
  canProviderCancel as providerMayCancel,
  cancellationNotice,
  isActiveBooking,
  providerBookingRole,
  vehicleLabel,
} from "@/lib/booking";
import {
  canOpenRazorpay,
  canSimulateCapture,
  loadRazorpayScript,
  razorpayCheckoutOptions,
  type RazorpayOptions,
} from "@/lib/payments";
import { formatDateTime, formatDistance, formatKm, formatMoney, humanise } from "@/lib/format";
import { AuthGuard } from "@/components/auth-guard";
import {
  Badge,
  Button,
  Card,
  ErrorNotice,
  Field,
  Input,
  LoadingBlock,
  Select,
  StatusBadge,
  Textarea,
} from "@/components/ui";
import {
  ArrowIcon,
  CheckIcon,
  ClockIcon,
  PinIcon,
  ShieldIcon,
  StarIcon,
  WrenchIcon,
} from "@/components/icons";

interface BookingEvent {
  id: string;
  actor_role: string;
  from_status: string | null;
  to_status: string | null;
  event_type: string;
  note: string | null;
  created_at: string;
}

const CANCEL_REASONS = [
  "changed_mind",
  "found_other_provider",
  "provider_too_late",
  "price_too_high",
  "emergency",
  "other",
] as const;

export default function BookingDetailPage() {
  return (
    <AuthGuard>
      <BookingDetail />
    </AuthGuard>
  );
}

function BookingDetail() {
  const params = useParams<{ id: string }>();
  const id = String(params.id ?? "");
  const { t, locale } = useI18n();
  const { user } = useSession();

  const [booking, setBooking] = useState<Booking | null>(null);
  const [events, setEvents] = useState<BookingEvent[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [myProviders, setMyProviders] = useState<Provider[]>([]);
  const [providerBookings, setProviderBookings] = useState<Booking[]>([]);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [created, setCreated] = useState(false);

  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState<(typeof CANCEL_REASONS)[number]>("changed_mind");
  const [invoiceRupees, setInvoiceRupees] = useState("");
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [rating, setRating] = useState(5);
  const [reviewComment, setReviewComment] = useState("");
  const [reviewed, setReviewed] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("created") === "1") setCreated(true);
  }, []);

  const load = useCallback(async (silent = false) => {
    if (!id) return;
    if (!silent) setError(null);
    try {
      const current = await api.get<Booking>(`/api/v1/bookings/${id}`);
      setBooking(current);
      const [eventList, providerList, paymentList, vehicleList, providerJobList] = await Promise.all([
        api.get<BookingEvent[]>(`/api/v1/bookings/${id}/events`),
        api.get<Provider[]>("/api/v1/providers/me").catch(() => [] as Provider[]),
        api.get<Payment[]>(`/api/v1/payments/bookings/${id}`).catch(() => [] as Payment[]),
        api.get<Vehicle[]>("/api/v1/vehicles").catch(() => [] as Vehicle[]),
        // Membership-aware: the API includes jobs this account can act on as a
        // provider team member, not only jobs owned by one of its profiles.
        api.get<Booking[]>("/api/v1/bookings?as_role=provider&limit=100").catch(() => [] as Booking[]),
      ]);
      setEvents(eventList);
      setMyProviders(providerList);
      setPayments(paymentList);
      setVehicles(vehicleList);
      setProviderBookings(providerJobList);
      if (current.provider_id) {
        const detail = await api
          .get<Provider>(`/api/v1/providers/${current.provider_id}`)
          .catch(() => null);
        setProvider(detail);
      } else {
        setProvider(null);
      }
    } catch (caught) {
      // A background poll must never replace a usable page with an error.
      if (!silent) setError(errorMessage(caught, t));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the booking is live. The WebSocket endpoint exists, but a
  // short poll keeps this screen correct without a second auth path.
  useEffect(() => {
    if (!booking || !isActiveBooking(booking.status)) return;
    const timer = window.setInterval(() => {
      void load(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [booking, load]);

  const isCustomer = Boolean(booking && user && booking.customer_id === user.id);
  const myProvider = useMemo(
    () => (booking?.provider_id ? myProviders.find((item) => item.id === booking.provider_id) ?? null : null),
    [booking, myProviders],
  );
  const providerRole = useMemo(
    () =>
      providerBookingRole(
        booking?.id,
        booking?.provider_id,
        myProviders,
        providerBookings,
      ),
    [booking?.id, booking?.provider_id, myProviders, providerBookings],
  );
  const isProvider = providerRole === "owner";
  const isProviderParty = providerRole !== null;
  const isProviderMember = providerRole === "member";
  const isAdmin = Boolean(user?.roles?.includes("admin"));

  const activePayment = useMemo(
    () => payments.find((payment) => payment.status === "captured") ?? payments[0] ?? null,
    [payments],
  );
  const pendingCash = useMemo(
    () => payments.find((payment) => payment.method === "cash" && payment.status !== "captured") ?? null,
    [payments],
  );

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      setError(errorMessage(caught, t));
    } finally {
      setBusy(null);
    }
  }

  function transition(status: string) {
    return run(`status:${status}`, async () => {
      await api.post<Booking>(`/api/v1/bookings/${id}/status`, { status });
      await load();
    });
  }

  function cancel() {
    return run("cancel", async () => {
      await api.post<Booking>(`/api/v1/bookings/${id}/cancel`, { reason: cancelReason });
      setShowCancel(false);
      setNotice(
        isProviderParty ? t("booking.cancel.providerSent") : t("booking.cancel.customerSent"),
      );
      await load(true);
    });
  }

  function finalize() {
    return run("finalize", async () => {
      const rupees = Number(invoiceRupees);
      if (!Number.isFinite(rupees) || rupees <= 0) {
        throw new Error(t("booking.error.invoiceAmount"));
      }
      await api.post(`/api/v1/bookings/${id}/finalize`, { service_paise: rupeesToPaise(rupees) });
      setInvoiceRupees("");
      setNotice(t("booking.invoice.sent"));
      await load(true);
    });
  }

  function redispatch() {
    return run("redispatch", async () => {
      await api.post(`/api/v1/bookings/${id}/redispatch`);
      setNotice(t("booking.redispatch.sent"));
      await load(true);
    });
  }

  function openRazorpayCheckout(current: PaymentIntent): boolean {
    const options = razorpayCheckoutOptions(current, {
      name: "ClutchD",
      description: t("booking.pay"),
      onSuccess: () => {
        setNotice(t("booking.pay.submitted"));
        void load(true);
      },
    });
    if (!options) return false;
    const gateway = (
      window as unknown as {
        Razorpay?: new (options: RazorpayOptions) => { open: () => void };
      }
    ).Razorpay;
    if (!gateway) return false;
    new gateway(options).open();
    return true;
  }

  function startPayment(method: "razorpay" | "cash" | "qr") {
    return run(`pay:${method}`, async () => {
      // A fresh key per attempt. The server still collapses repeated clicks
      // onto the single active intent and rejects a key reused differently.
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const result = await api.post<PaymentIntent>(
        `/api/v1/payments/bookings/${id}`,
        { method },
        { "Idempotency-Key": idempotencyKey },
      );
      setIntent(result);
      if (canOpenRazorpay(result)) {
        const loaded = await loadRazorpayScript();
        if (!loaded || !openRazorpayCheckout(result)) {
          setNotice(t("booking.pay.failed"));
        }
      } else if (result.method === "razorpay" && !canSimulateCapture(result)) {
        // Fake gateway without the explicit test flag: never pretend a payment
        // succeeded, and tell the customer which methods are real.
        setNotice(t("booking.pay.notConfigured"));
      }
      await load(true);
    });
  }

  function captureTestPayment() {
    if (!intent || !canSimulateCapture(intent)) return;
    return run("capture", async () => {
      await api.post(`/api/v1/payments/${intent.payment_id}/capture`);
      setIntent(null);
      setNotice(t("booking.pay.capturedTest"));
      await load(true);
    });
  }

  function confirmCash() {
    if (!pendingCash) return;
    return run("cash", async () => {
      await api.post(`/api/v1/payments/${pendingCash.id}/cash`, { collected: true });
      setNotice(t("booking.pay.submitted"));
      await load(true);
    });
  }

  function submitReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    return run("review", async () => {
      try {
        await api.post<Review>(`/api/v1/bookings/${id}/review`, {
          rating,
          comment: reviewComment.trim() || null,
        });
        setReviewed(true);
        setNotice(t("booking.review.saved"));
      } catch (caught) {
        if (isApiError(caught) && caught.status === 409) {
          setReviewed(true);
          setNotice(t("booking.review.duplicate"));
          return;
        }
        throw caught;
      }
    });
  }

  if (error && !booking) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
        <ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} />
        <Link href="/bookings" className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-terracotta hover:underline">
          ← {t("booking.back")}
        </Link>
      </div>
    );
  }

  if (!booking) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
        <LoadingBlock label={t("common.loading")} />
      </div>
    );
  }

  const issueTag = getIssueTag(booking.issue_tag);
  const service = getService(booking.service_id);
  const title = issueTag ? labelFor(issueTag, locale) : service ? labelFor(service, locale) : t("booking.issue");
  const canCustomerCancel = isCustomer && customerMayCancel(booking.status);
  const canProviderCancel = isProviderParty && providerMayCancel(booking.status);
  const awaitingPayment = booking.status === "payment_pending";
  const amountPaise = bookingAmountPaise(booking);
  const vehicle = vehicleLabel(vehicles, booking.vehicle_id);
  const cancelHint = cancellationNotice(booking.status);

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <Link href="/bookings" className="inline-flex items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink">
        ← {t("booking.back")}
      </Link>

      {created && (
        <div className="mt-5 flex items-start gap-3 rounded-2xl border border-teal/25 bg-teal-soft px-4 py-3 text-sm text-teal">
          <CheckIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-semibold">{t("book.created")}</p>
            <p className="mt-0.5 text-teal/80">{t("booking.createdNotice")}</p>
          </div>
        </div>
      )}
      {error && <div className="mt-5"><ErrorNotice message={error} onRetry={() => void load()} retryLabel={t("common.retry")} /></div>}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="mt-5 rounded-2xl border border-moss/30 bg-[#e6ecd8] px-4 py-3 text-sm text-[#41501f]"
        >
          {notice}
        </div>
      )}

      <header className="mt-6 flex flex-wrap items-start justify-between gap-5 border-b border-line pb-7">
        <div>
          <p className="eyebrow">{t("bookings.title")} · #{booking.id.slice(0, 8)}</p>
          <h1 className="mt-3 text-4xl leading-tight sm:text-5xl">{title}</h1>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-ink-soft">
            <StatusBadge status={booking.status} label={bookingStatusLabel(booking.status, locale)} />
            <span>{formatDateTime(booking.created_at, locale === "ta" ? "ta-IN" : "en-IN")}</span>
            {booking.address && (
              <span className="inline-flex items-center gap-1.5">
                <PinIcon className="size-4 text-ink-faint" /> {booking.address}
              </span>
            )}
          </div>
        </div>
        <div className="text-right">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{t("booking.total")}</p>
          {amountPaise === null ? (
            <p className="max-w-40 font-display text-lg leading-tight">{t("booking.estimatePending")}</p>
          ) : (
            <>
              <p className="font-display text-3xl">{formatMoney(amountPaise)}</p>
              <p className="text-xs text-ink-faint">{booking.currency} · {t("booking.gstIncluded")}</p>
            </>
          )}
        </div>
      </header>

      <div className="mt-8 grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
        <div className="space-y-6">
          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 text-xl"><WrenchIcon className="size-5 text-terracotta" /> {t("booking.service")}</h2>
            <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-ink-faint">{t("booking.issue")}</dt>
                <dd className="mt-0.5 font-semibold">{title}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-faint">{t("booking.service")}</dt>
                <dd className="mt-0.5 font-semibold">{service ? labelFor(service, locale) : "—"}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-faint">{t("booking.vehicle")}</dt>
                <dd className="mt-0.5 font-semibold">{vehicle ?? t("booking.vehicleUnknown")}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-faint">{t("booking.distance")}</dt>
                <dd className="mt-0.5 font-semibold">{formatDistance(booking.distance_m)} · {formatKm(booking.distance_km)}</dd>
              </div>
            </dl>
            {booking.description && (
              <p className="mt-4 rounded-xl bg-paper-deep/60 px-4 py-3 text-sm leading-relaxed text-ink-soft">
                {booking.description}
              </p>
            )}
          </Card>

          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 text-xl"><ClockIcon className="size-5 text-teal" /> {t("booking.timeline")}</h2>
            <ol className="mt-5 space-y-0">
              <li className="relative flex gap-4 pb-5">
                <span className="relative z-10 mt-1 size-2.5 shrink-0 rounded-full bg-ink" />
                <span className="absolute left-[4.5px] top-3 h-full w-px bg-line" aria-hidden />
                <div>
                  <p className="text-sm font-semibold">{t("booking.created")}</p>
                  <p className="text-xs text-ink-faint">{formatDateTime(booking.created_at, locale === "ta" ? "ta-IN" : "en-IN")}</p>
                </div>
              </li>
              {events.map((event) => (
                <li key={event.id} className="relative flex gap-4 pb-5 last:pb-0">
                  <span className="relative z-10 mt-1 size-2.5 shrink-0 rounded-full bg-teal" />
                  <span className="absolute left-[4.5px] top-3 h-full w-px bg-line last:hidden" aria-hidden />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {event.to_status ? bookingStatusLabel(event.to_status, locale) : humanise(event.event_type)}
                    </p>
                    <p className="text-xs text-ink-faint">
                      {formatDateTime(event.created_at, locale === "ta" ? "ta-IN" : "en-IN")} · {event.actor_role}
                      {event.note ? ` · ${event.note}` : ""}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </Card>

          {amountPaise === null ? (
            <Card className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-xl"><ShieldIcon className="size-5 text-ink" /> {t("booking.invoice")}</h2>
              <p className="mt-3 font-display text-2xl">{t("booking.estimatePending")}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">{t("booking.estimateNote")}</p>
            </Card>
          ) : (
            <Card className="p-5 sm:p-6">
              <h2 className="flex items-center gap-2 text-xl"><ShieldIcon className="size-5 text-ink" /> {t("booking.invoice")}</h2>
              <dl className="mt-4 space-y-2 text-sm">
                <Row label={t("booking.service")} value={formatMoney(booking.service_paise)} />
                <Row label={`${t("booking.distance")} (${formatKm(booking.distance_km)} @ ${formatMoney(booking.distance_rate_paise_per_km)}/km)`} value={formatMoney(booking.distance_fee_paise)} />
                <Row label={t("booking.convenience")} value={formatMoney(booking.convenience_fee_paise)} />
                {booking.cancellation_fee_paise > 0 && (
                  <Row label={t("booking.cancellationFee")} value={formatMoney(booking.cancellation_fee_paise)} />
                )}
                <div className="!mt-4 border-t border-line pt-3">
                  <Row label={t("booking.subtotal")} value={formatMoney(booking.subtotal_paise)} />
                  <Row label={`GST (${(booking.gst_rate_bp / 100).toFixed(0)}%)`} value={formatMoney(booking.gst_paise)} />
                </div>
                <div className="!mt-3 flex items-center justify-between border-t border-ink/20 pt-3 text-base font-semibold">
                  <span>{t("booking.total")}</span>
                  <span className="font-display text-2xl">{formatMoney(booking.total_paise)}</span>
                </div>
              </dl>
              <p className="mt-3 text-xs text-ink-faint">{t("booking.payNote")}</p>
            </Card>
          )}
        </div>

        <aside className="space-y-5 lg:sticky lg:top-24 lg:self-start">
          {booking.provider_id && (
            <Card className="p-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-faint">{t("booking.provider")}</p>
              <div className="mt-2 flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">{provider?.display_name ?? t("booking.assignedProvider")}</p>
                  <p className="mt-0.5 text-xs text-ink-faint">
                    {provider ? providerKindLabel(provider.kind, locale) : ""}
                    {provider ? ` · ${provider.city}` : ""}
                  </p>
                </div>
                {provider?.verified && (
                  <Badge tone="success"><ShieldIcon className="size-3" /> {t("provider.verified")}</Badge>
                )}
              </div>
              {provider && (
                <p className="mt-2 flex items-center gap-1 text-xs text-ink-faint">
                  <StarIcon className="size-3.5 fill-terracotta text-terracotta" />
                  {provider.rating.toFixed(1)} · {t("booking.reviews", { count: provider.rating_count })}
                </p>
              )}
            </Card>
          )}

          {/* Payment */}
          {(awaitingPayment || activePayment) && (
            <Card className="p-5">
              <h2 className="text-lg">{t("booking.pay")}</h2>
              {activePayment?.status === "captured" ? (
                <div className="mt-3 space-y-2 text-sm">
                  <Badge tone="success"><CheckIcon className="size-3" /> {t("booking.paid")}</Badge>
                  <p className="text-ink-soft">
                    {formatMoney(activePayment.amount_paise)} · {humanise(activePayment.method)}
                  </p>
                  {activePayment.gateway_payment_id && (
                    <p className="break-all text-xs text-ink-faint">Ref: {activePayment.gateway_payment_id}</p>
                  )}
                </div>
              ) : awaitingPayment && isCustomer ? (
                <div className="mt-3 space-y-3">
                  {intent ? (
                    <div className="space-y-3 rounded-xl border border-line bg-paper px-4 py-3 text-sm">
                      <div className="flex items-center justify-between">
                        <span className="capitalize">{humanise(intent.method)}</span>
                        <span className="font-semibold">{formatMoney(intent.amount_paise)}</span>
                      </div>
                      {intent.method === "razorpay" && intent.razorpay_key_id && (
                        <>
                          <p className="text-xs text-ink-soft">{t("booking.pay.razorpayHint")}</p>
                          <Button
                            variant="teal"
                            className="w-full"
                            onClick={() => {
                              if (!openRazorpayCheckout(intent)) setNotice(t("booking.pay.failed"));
                            }}
                          >
                            {t("booking.pay.razorpay")}
                          </Button>
                        </>
                      )}
                      {intent.method === "razorpay" && !intent.razorpay_key_id && canSimulateCapture(intent) && (
                        <>
                          <Badge tone="warning">{t("booking.pay.testMode")}</Badge>
                          <Button onClick={captureTestPayment} loading={busy === "capture"} className="w-full">
                            {t("booking.pay.simulate")}
                          </Button>
                        </>
                      )}
                      {intent.method === "razorpay" && !intent.razorpay_key_id && !canSimulateCapture(intent) && (
                        <p className="text-xs text-ink-soft">{t("booking.pay.notConfigured")}</p>
                      )}
                      {intent.method === "qr" && intent.upi_uri && (
                        <>
                          <a href={intent.upi_uri} className="block break-all rounded-lg bg-teal-soft px-3 py-2 text-xs text-teal underline">
                            {intent.upi_uri}
                          </a>
                          <p className="text-xs text-ink-soft">{t("booking.pay.qrHint")}</p>
                        </>
                      )}
                      {intent.method === "cash" && (
                        <p className="text-xs text-ink-soft">{t("booking.pay.cashHint")}</p>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="text-xs text-ink-soft">{t("booking.payNote")}</p>
                      <div className="grid gap-2">
                        <Button variant="teal" onClick={() => startPayment("razorpay")} loading={busy === "pay:razorpay"}>
                          {t("booking.pay.razorpay")}
                        </Button>
                        <Button variant="secondary" onClick={() => startPayment("cash")} loading={busy === "pay:cash"}>
                          {t("booking.pay.cash")}
                        </Button>
                        <Button variant="secondary" onClick={() => startPayment("qr")} loading={busy === "pay:qr"}>
                          {t("booking.pay.qr")}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              ) : awaitingPayment ? (
                <p className="mt-2 text-sm text-ink-soft">{t("booking.paymentPending")}</p>
              ) : null}
            </Card>
          )}

          {/* Customer actions */}
          {isCustomer && (
            <Card className="p-5">
              <h2 className="text-lg">{t("booking.actions")}</h2>
              <div className="mt-3 space-y-2">
                {booking.status === "searching" && (
                  <Button variant="secondary" className="w-full" onClick={redispatch} loading={busy === "redispatch"}>
                    {t("booking.redispatch")}
                  </Button>
                )}
                {canCustomerCancel && (
                  <Button variant="danger" className="w-full" onClick={() => setShowCancel((value) => !value)}>
                    {t("booking.cancel")}
                  </Button>
                )}
                {showCancel && (
                  <div className="space-y-3 rounded-xl border border-line bg-paper px-4 py-3">
                    <Field label={t("booking.cancelReason")} htmlFor="cancel_reason">
                      <Select
                        id="cancel_reason"
                        value={cancelReason}
                        onChange={(event) => setCancelReason(event.target.value as typeof cancelReason)}
                      >
                        {CANCEL_REASONS.map((reason) => (
                          <option key={reason} value={reason}>{humanise(reason)}</option>
                        ))}
                      </Select>
                    </Field>
                    <p className="text-xs leading-relaxed text-ink-soft">
                      {cancelHint === "assigned"
                        ? t("booking.cancel.assignedNote")
                        : t("booking.cancel.searchingNote")}
                    </p>
                    <div className="flex gap-2">
                      <Button variant="danger" onClick={cancel} loading={busy === "cancel"} className="flex-1">
                        {t("common.submit")}
                      </Button>
                      <Button variant="ghost" onClick={() => setShowCancel(false)}>{t("common.back")}</Button>
                    </div>
                  </div>
                )}
                {booking.status === "completed" && !reviewed && (
                  <form onSubmit={submitReview} className="space-y-3 border-t border-line pt-4">
                    <p className="text-sm font-semibold">{t("booking.review")}</p>
                    <div className="flex items-center gap-1" role="radiogroup" aria-label={t("booking.review")}>
                      {[1, 2, 3, 4, 5].map((value) => (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={rating === value}
                          aria-label={t("booking.stars", { count: value })}
                          onClick={() => setRating(value)}
                          onKeyDown={(event) => {
                            if (event.key === "ArrowRight" || event.key === "ArrowUp") {
                              event.preventDefault();
                              setRating((current) => Math.min(5, current + 1));
                            } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
                              event.preventDefault();
                              setRating((current) => Math.max(1, current - 1));
                            }
                          }}
                          className="p-0.5"
                        >
                          <StarIcon className={`size-6 ${value <= rating ? "fill-terracotta text-terracotta" : "text-line"}`} />
                        </button>
                      ))}
                    </div>
                    <Textarea
                      value={reviewComment}
                      onChange={(event) => setReviewComment(event.target.value)}
                      placeholder={t("booking.reviewPlaceholder")}
                      maxLength={2000}
                    />
                    <Button type="submit" className="w-full" loading={busy === "review"}>
                      {t("booking.reviewSubmit")}
                    </Button>
                    <p className="text-xs text-ink-faint">{t("booking.rateProvider")}</p>
                  </form>
                )}
                {reviewed && <Badge tone="success"><CheckIcon className="size-3" /> {t("booking.review.savedShort")}</Badge>}
                {!canCustomerCancel && booking.status !== "completed" && booking.status !== "searching" && (
                  <p className="text-xs text-ink-faint">{t("booking.waitingProvider")}</p>
                )}
              </div>
            </Card>
          )}

          {/* Provider actions — owners and authorised team members */}
          {isProviderParty && (
            <Card className="p-5">
              <h2 className="text-lg">{t("provider.jobs")}</h2>
              <p className="mt-1 text-xs text-ink-faint">{provider?.display_name ?? myProvider?.display_name}</p>
              {isProviderMember && (
                <p className="mt-2 rounded-lg border border-teal/25 bg-teal-soft px-3 py-2 text-xs leading-relaxed text-teal">
                  {t("booking.provider.member")}
                </p>
              )}
              <div className="mt-3 space-y-2">
                {booking.status === "assigned" && (
                  <Button variant="teal" className="w-full" onClick={() => transition("en_route")} loading={busy === "status:en_route"}>
                    {t("provider.start")}
                  </Button>
                )}
                {booking.status === "en_route" && (
                  <Button variant="teal" className="w-full" onClick={() => transition("in_progress")} loading={busy === "status:in_progress"}>
                    {t("provider.beginWork")}
                  </Button>
                )}
                {booking.status === "in_progress" && isProvider && (
                  <div className="space-y-3 rounded-xl border border-line bg-paper px-4 py-3">
                    <Field label={t("provider.invoiceAmount")} htmlFor="invoice">
                      <Input id="invoice" type="number" min={1} step="1" value={invoiceRupees} onChange={(event) => setInvoiceRupees(event.target.value)} placeholder="2500" />
                    </Field>
                    <p className="text-xs text-ink-faint">{t("provider.invoiceNote")}</p>
                    <Button className="w-full" onClick={finalize} loading={busy === "finalize"}>
                      {t("provider.invoiceSubmit")}
                    </Button>
                  </div>
                )}
                {booking.status === "in_progress" && isProviderMember && (
                  <p className="rounded-xl border border-line bg-paper px-4 py-3 text-xs leading-relaxed text-ink-soft">
                    {t("booking.invoice.ownerOnly")}
                  </p>
                )}
                {awaitingPayment && pendingCash && (
                  <Button variant="secondary" className="w-full" onClick={confirmCash} loading={busy === "cash"}>
                    {t("booking.pay.cashConfirm", { amount: formatMoney(pendingCash.amount_paise) })}
                  </Button>
                )}
                {canProviderCancel && (
                  <Button variant="danger" className="w-full" onClick={() => setShowCancel((value) => !value)}>
                    {t("booking.cancel")}
                  </Button>
                )}
                {showCancel && isProviderParty && (
                  <div className="space-y-2 rounded-xl border border-line bg-paper px-4 py-3">
                    <p className="text-xs text-ink-soft">{t("booking.provider.cancelNote")}</p>
                    <Button variant="danger" className="w-full" onClick={cancel} loading={busy === "cancel"}>
                      {t("booking.cancelConfirm")}
                    </Button>
                  </div>
                )}
                {["completed", "cancelled", "expired"].includes(booking.status) && !awaitingPayment && (
                  <p className="text-xs text-ink-faint">{t("booking.provider.closed")}</p>
                )}
              </div>
            </Card>
          )}

          {isAdmin && !isCustomer && !isProviderParty && (
            <Card className="p-5">
              <Badge tone="warning">{t("booking.adminView")}</Badge>
              <p className="mt-2 text-xs text-ink-soft">{t("booking.adminNote")}</p>
              <Link href="/admin" className="mt-3 inline-flex items-center gap-2 text-sm font-semibold text-terracotta hover:underline">
                {t("nav.admin")} <ArrowIcon className="size-4" />
              </Link>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}
