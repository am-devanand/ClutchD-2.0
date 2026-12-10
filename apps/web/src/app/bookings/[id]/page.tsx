"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVisibilityPolling } from "@/lib/polling";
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
  actorRoleLabel,
  bookingEventNoteLabel,
  bookingEventTypeLabel,
  bookingStatusLabel,
  cancellationReasons,
  getIssueTag,
  getService,
  labelFor,
  paymentFailureReasonLabel,
  paymentMethodLabel,
  paymentStatusLabel,
  providerKindLabel,
  rupeesToPaise,
} from "@clutchd/domain";
import { api, errorMessage, isApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import {
  bookingAmountPaise,
  canCustomerCancel as customerMayCancel,
  canInvoiceBooking,
  canProviderCancel as providerMayCancel,
  cancellationNotice,
  invoiceAccess,
  isActiveBooking,
  providerBookingRole,
  providerOwnerUserId,
  requiresInvoiceAcknowledgement,
  vehicleLabel,
} from "@/lib/booking";
import {
  canOpenRazorpay,
  canSimulateCapture,
  classifyPaymentError,
  isActivePaymentAttempt,
  loadRazorpayScript,
  paymentPlan,
  paymentRecovery,
  razorpayCheckoutOptions,
  shouldRefreshPaymentState,
  switchPaymentMethod,
  type PaymentMethod,
  type RazorpayOptions,
} from "@/lib/payments";
import { formatDateTime, formatDistance, formatKm, formatMoney } from "@/lib/format";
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
  const [cancelReason, setCancelReason] = useState("changed_mind");
  const [invoiceRupees, setInvoiceRupees] = useState("");
  const [intent, setIntent] = useState<PaymentIntent | null>(null);
  const [switchTarget, setSwitchTarget] = useState<PaymentMethod | null>(null);
  const [memberAck, setMemberAck] = useState(false);
  const restoredIntentFor = useRef<string | null>(null);
  const paymentLock = useRef(false);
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
  }, [id, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while the booking is live. The WebSocket endpoint exists, but a
  // short poll keeps this screen correct without a second auth path. The shared
  // poller skips hidden tabs, refreshes on re-focus, de-duplicates overlapping
  // ticks and cleans up its interval/listener on unmount.
  useVisibilityPolling(
    () => load(true),
    10_000,
    Boolean(booking && isActiveBooking(booking.status)),
  );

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
  const isProviderParty = providerRole !== null;
  const isAdmin = Boolean(user?.roles?.includes("admin"));
  // Invoice rights are server-derived. A missing/malformed capability fails
  // closed regardless of any local role or `/providers/me` lookup.
  const invoiceRight = invoiceAccess(booking, providerRole);
  const canInvoice = canInvoiceBooking(booking);
  const ownerUserId = providerOwnerUserId(booking);
  const needsInvoiceAck = requiresInvoiceAcknowledgement(booking, providerRole);

  const recovery = useMemo(() => paymentRecovery(payments), [payments]);
  const captured = recovery.kind === "paid" ? recovery.payment : null;
  const reconciliation = recovery.kind === "reconciliation" ? recovery.payment : null;
  const activeAttempt = recovery.kind === "active" ? recovery.payment : null;
  const pendingCash = useMemo(
    () =>
      payments.find(
        (payment) => payment.method === "cash" && isActivePaymentAttempt(payment),
      ) ?? null,
    [payments],
  );

  // A page reload must not look like "nothing has been paid yet". When the
  // server reports an active attempt, reopen that same intent through the
  // documented create endpoint: while it is active the API returns the stored
  // order/key instead of minting a second Razorpay order.
  useEffect(() => {
    if (!isCustomer || !booking || booking.status !== "payment_pending") return;
    if (!activeAttempt) return;
    const key = `${activeAttempt.id}:${activeAttempt.method}:${activeAttempt.amount_paise}`;
    if (restoredIntentFor.current === key) return;
    restoredIntentFor.current = key;

    let cancelled = false;
    void (async () => {
      try {
        const resumed = await api.post<PaymentIntent>(
          `/api/v1/payments/bookings/${id}`,
          { method: activeAttempt.method },
        );
        if (!cancelled) setIntent(resumed);
      } catch (caught) {
        if (cancelled) return;
        const kind = classifyPaymentError(isApiError(caught) ? caught : null);
        setNotice(
          shouldRefreshPaymentState(kind)
            ? t("booking.pay.resumeFailed")
            : errorMessage(caught, t),
        );
        if (shouldRefreshPaymentState(kind)) await load(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isCustomer,
    booking?.id,
    booking?.status,
    activeAttempt?.id,
    activeAttempt?.method,
    activeAttempt?.amount_paise,
    id,
    load,
    t,
  ]);

  // Once the authoritative state leaves the active attempt, drop stale local
  // panels so a captured/cancelled row is never shown with payment controls.
  useEffect(() => {
    if (!activeAttempt) {
      setIntent(null);
      setSwitchTarget(null);
    }
  }, [activeAttempt]);

  // The acknowledgement is per job, not per session.
  useEffect(() => {
    setMemberAck(false);
  }, [booking?.id]);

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
      // The server is authoritative; this guard only avoids a pointless call.
      if (!canInvoice) {
        throw new Error(t("booking.invoice.ownerOnly"));
      }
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

  function openRazorpayCheckout(
    current: PaymentIntent,
    onDismiss?: () => void,
  ): boolean {
    const options = razorpayCheckoutOptions(current, {
      name: "ClutchD",
      description: t("booking.pay"),
      onSuccess: () => {
        // The gateway callback is only a hint. The server/webhook remains the
        // authority, so re-read the booking and payment state.
        setNotice(t("booking.pay.submitted"));
        void load(true);
      },
      onDismiss,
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

  function openResumedCheckout(current: PaymentIntent) {
    if (!canOpenRazorpay(current)) return false;
    const opened = openRazorpayCheckout(current, () => {
      // Dismissing leaves the server-side intent active; it is resumable.
      setNotice(t("booking.pay.dismissed"));
      void load(true);
    });
    if (!opened) setNotice(t("booking.pay.failed"));
    return opened;
  }

  function idempotencyKey(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  async function createIntent(method: PaymentMethod): Promise<PaymentIntent> {
    const result = await api.post<PaymentIntent>(
      `/api/v1/payments/bookings/${id}`,
      { method },
      { "Idempotency-Key": idempotencyKey() },
    );
    restoredIntentFor.current = `${result.payment_id}:${result.method}:${result.amount_paise}`;
    setIntent(result);
    setSwitchTarget(null);

    if (canOpenRazorpay(result)) {
      const loaded = await loadRazorpayScript();
      if (!loaded) {
        setNotice(t("booking.pay.failed"));
      } else {
        openResumedCheckout(result);
      }
    } else if (result.method === "razorpay" && !canSimulateCapture(result)) {
      // Fake gateway without the explicit test flag: never pretend a payment
      // succeeded, and tell the customer which methods are real.
      setNotice(t("booking.pay.notConfigured"));
    }
    await load(true);
    return result;
  }

  /**
   * Reopen the existing intent through the documented create route. While an
   * attempt is active the API returns the stored order/key (verified by
   * `test_pending_intent_is_reused_after_reload`), so this never mints a
   * duplicate Razorpay order.
   */
  async function resumeActiveAttempt(payment: Payment) {
    const resumed = await api.post<PaymentIntent>(
      `/api/v1/payments/bookings/${id}`,
      { method: payment.method },
    );
    restoredIntentFor.current = `${resumed.payment_id}:${resumed.method}:${resumed.amount_paise}`;
    setIntent(resumed);
    if (resumed.method === "razorpay" && canOpenRazorpay(resumed)) {
      const loaded = await loadRazorpayScript();
      if (!loaded) setNotice(t("booking.pay.failed"));
      else openResumedCheckout(resumed);
    }
    await load(true);
  }

  function withPaymentLock(action: () => Promise<void>) {
    return async () => {
      if (paymentLock.current) return;
      paymentLock.current = true;
      try {
        await action();
      } finally {
        paymentLock.current = false;
      }
    };
  }

  function startPayment(method: PaymentMethod) {
    if (paymentLock.current) return;
    const plan = paymentPlan(payments, method);
    if (plan.kind === "paid") {
      setNotice(t("booking.pay.alreadyPaidFocus"));
      void load(true);
      return;
    }
    if (plan.kind === "reconciliation") {
      setNotice(t("booking.pay.reconciliationBody"));
      void load(true);
      return;
    }
    if (plan.kind === "switch") {
      // Never create the replacement before the existing attempt is closed.
      setSwitchTarget(method);
      return;
    }
    const action: () => Promise<void> =
      plan.kind === "resume"
        ? () => resumeActiveAttempt(plan.payment)
        : () => createIntent(method).then(() => undefined);
    return run(`pay:${method}`, withPaymentLock(action));
  }

  function continueExisting() {
    if (paymentLock.current) return;
    if (!activeAttempt) {
      if (intent) {
        if (intent.method === "razorpay") openResumedCheckout(intent);
        return;
      }
      void load(true);
      return;
    }
    return run("pay:resume", withPaymentLock(() => resumeActiveAttempt(activeAttempt)));
  }

  function confirmSwitch() {
    if (!switchTarget || paymentLock.current) return;
    const target = switchTarget;
    const paymentId = activeAttempt?.id ?? intent?.payment_id ?? null;
    if (!paymentId) {
      setSwitchTarget(null);
      void load(true);
      return;
    }

    return run(
      "pay:switch",
      withPaymentLock(async () => {
        const outcome = await switchPaymentMethod({
          method: target,
          cancel: () => api.post<Payment>(`/api/v1/payments/${paymentId}/cancel`),
          refresh: async () => {
            const fresh = await api.get<Payment[]>(`/api/v1/payments/bookings/${id}`);
            setPayments(fresh);
            return fresh;
          },
          create: createIntent,
        });

        if (outcome.kind === "cancel_failed") {
          setSwitchTarget(null);
          setIntent(null);
          if (
            outcome.errorKind === "already_paid" ||
            outcome.errorKind === "closed" ||
            outcome.errorKind === "not_found"
          ) {
            // Captured or already closed: never create the replacement.
            setNotice(
              outcome.errorKind === "already_paid"
                ? t("booking.pay.reconciliationBody")
                : t("booking.pay.switchFailed"),
            );
            await load(true);
            return;
          }
          throw outcome.error;
        }

        setIntent(null);
        setSwitchTarget(null);
        restoredIntentFor.current = null;

        if (outcome.kind === "blocked") {
          setNotice(
            outcome.reason === "captured"
              ? t("booking.pay.alreadyPaidFocus")
              : t("booking.pay.reconciliationBody"),
          );
          await load(true);
          return;
        }

        await load(true);
        setNotice(
          t("booking.pay.switchDone", {
            method: paymentMethodLabel(target, locale),
          }),
        );
      }),
    );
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
  const currentMethod = intent?.method ?? activeAttempt?.method ?? null;
  const currentAttempt = intent ?? null;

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
                      {event.to_status
                        ? bookingStatusLabel(event.to_status, locale)
                        : bookingEventTypeLabel(event.event_type, locale)}
                    </p>
                    <p className="text-xs text-ink-faint">
                      {formatDateTime(event.created_at, locale === "ta" ? "ta-IN" : "en-IN")} ·{" "}
                      {actorRoleLabel(event.actor_role, locale)}
                      {event.note ? ` · ${bookingEventNoteLabel(event.note, locale)}` : ""}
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
          {(awaitingPayment || captured || reconciliation) && (
            <Card className="p-5" data-testid="payment-card">
              <h2 className="text-lg">{t("booking.pay")}</h2>
              {captured ? (
                <div className="mt-3 space-y-2 text-sm" data-testid="payment-captured">
                  <Badge tone="success"><CheckIcon className="size-3" /> {t("booking.paid")}</Badge>
                  <p className="text-ink-soft">
                    {formatMoney(captured.amount_paise)} · {paymentMethodLabel(captured.method, locale)}
                  </p>
                  <p className="text-xs text-ink-faint">
                    {paymentStatusLabel(captured.status, locale)}
                  </p>
                  {captured.gateway_payment_id && (
                    <p className="break-all text-xs text-ink-faint">
                      {t("booking.pay.gatewayRef")}: {captured.gateway_payment_id}
                    </p>
                  )}
                  {captured.manual_reference && (
                    <p className="break-all text-xs text-ink-faint">
                      {t("admin.reconciliation.manualReference")}: {captured.manual_reference}
                    </p>
                  )}
                </div>
              ) : reconciliation ? (
                <div className="mt-3 space-y-3 text-sm" data-testid="payment-reconciliation">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      status={reconciliation.status}
                      label={paymentStatusLabel(reconciliation.status, locale)}
                    />
                    {reconciliation.manual_reconciliation_required && (
                      <Badge tone="warning">{t("booking.pay.manualReview")}</Badge>
                    )}
                  </div>
                  <p className="text-base font-semibold">
                    {recovery.kind === "reconciliation" && recovery.lateCapture
                      ? t("booking.pay.lateCaptureTitle")
                      : t("booking.pay.reconciliationTitle")}
                  </p>
                  <p className="rounded-xl border border-[#c9973c]/35 bg-[#f6e9cd] px-3 py-2 text-xs leading-relaxed text-[#7a5410]">
                    {recovery.kind === "reconciliation" && recovery.lateCapture
                      ? t("booking.pay.lateCaptureBody")
                      : reconciliation.status === "refunded"
                        ? t("booking.pay.refundedBody")
                        : t("booking.pay.refundPendingBody")}
                  </p>
                  <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-ink-faint">{t("booking.pay.attemptRef")}</dt>
                      <dd className="mt-0.5 break-all font-mono">{reconciliation.id}</dd>
                    </div>
                    <div>
                      <dt className="text-ink-faint">{t("booking.pay.status")}</dt>
                      <dd className="mt-0.5">{paymentMethodLabel(reconciliation.method, locale)} · {formatMoney(reconciliation.amount_paise)}</dd>
                    </div>
                    {reconciliation.gateway_payment_id && (
                      <div>
                        <dt className="text-ink-faint">{t("booking.pay.gatewayRef")}</dt>
                        <dd className="mt-0.5 break-all font-mono">{reconciliation.gateway_payment_id}</dd>
                      </div>
                    )}
                    {reconciliation.failure_reason && (
                      <div>
                        <dt className="text-ink-faint">{t("admin.table.reason")}</dt>
                        <dd className="mt-0.5">{paymentFailureReasonLabel(reconciliation.failure_reason, locale)}</dd>
                      </div>
                    )}
                    {reconciliation.manual_reference && (
                      <div>
                        <dt className="text-ink-faint">{t("admin.reconciliation.manualReference")}</dt>
                        <dd className="mt-0.5 break-all font-mono">{reconciliation.manual_reference}</dd>
                      </div>
                    )}
                  </dl>
                  <Button
                    variant="secondary"
                    className="w-full"
                    onClick={() => void run("refresh-payment", () => load(true))}
                    loading={busy === "refresh-payment"}
                  >
                    {t("booking.pay.reconciliationRefresh")}
                  </Button>
                </div>
              ) : awaitingPayment && isCustomer ? (
                <div className="mt-3 space-y-3">
                  {currentMethod ? (
                    <div className="space-y-3 rounded-xl border border-line bg-paper px-4 py-3 text-sm" data-testid="payment-active-attempt">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">{paymentMethodLabel(currentMethod, locale)}</span>
                        <span className="font-semibold">
                          {formatMoney(currentAttempt?.amount_paise ?? activeAttempt?.amount_paise ?? booking.total_paise)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-faint">
                        <StatusBadge
                          status={currentAttempt?.status ?? activeAttempt?.status ?? "created"}
                          label={paymentStatusLabel(currentAttempt?.status ?? activeAttempt?.status ?? "created", locale)}
                        />
                        <span>{t("booking.pay.existing")}</span>
                      </div>
                      <p className="text-xs leading-relaxed text-ink-soft">
                        {t("booking.pay.restoredBody", {
                          method: paymentMethodLabel(currentMethod, locale),
                        })}
                      </p>

                      {currentMethod === "razorpay" && currentAttempt?.razorpay_key_id && (
                        <>
                          <p className="text-xs text-ink-soft">{t("booking.pay.razorpayHint")}</p>
                          <Button
                            variant="teal"
                            className="w-full"
                            onClick={() => openResumedCheckout(currentAttempt)}
                            disabled={busy !== null}
                          >
                            {t("booking.pay.continueRazorpay")}
                          </Button>
                        </>
                      )}
                      {currentMethod === "razorpay" && currentAttempt && !currentAttempt.razorpay_key_id && canSimulateCapture(currentAttempt) && (
                        <>
                          <Badge tone="warning">{t("booking.pay.testMode")}</Badge>
                          <Button onClick={captureTestPayment} loading={busy === "capture"} className="w-full">
                            {t("booking.pay.simulate")}
                          </Button>
                        </>
                      )}
                      {currentMethod === "razorpay" && (!currentAttempt || (!currentAttempt.razorpay_key_id && !canSimulateCapture(currentAttempt))) && (
                        <>
                          {currentAttempt && (
                            <p className="text-xs text-ink-soft">{t("booking.pay.notConfigured")}</p>
                          )}
                          <Button
                            variant="teal"
                            className="w-full"
                            onClick={continueExisting}
                            loading={busy === "pay:resume"}
                            disabled={busy !== null}
                          >
                            {t("booking.pay.continue")}
                          </Button>
                        </>
                      )}
                      {currentMethod === "qr" && (
                        <>
                          {currentAttempt?.upi_uri ? (
                            <a href={currentAttempt.upi_uri} className="block break-all rounded-lg bg-teal-soft px-3 py-2 text-xs text-teal underline">
                              {currentAttempt.upi_uri}
                            </a>
                          ) : (
                            <Button
                              variant="teal"
                              className="w-full"
                              onClick={continueExisting}
                              loading={busy === "pay:resume"}
                              disabled={busy !== null}
                            >
                              {t("booking.pay.continue")}
                            </Button>
                          )}
                          <p className="text-xs text-ink-soft">{t("booking.pay.qrHint")}</p>
                        </>
                      )}
                      {currentMethod === "cash" && (
                        <p className="text-xs text-ink-soft">{t("booking.pay.awaitingProviderCash")}</p>
                      )}

                      {switchTarget ? (
                        <div className="rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-3 py-3 text-xs text-terracotta-dark">
                          <p className="font-semibold">{t("booking.pay.switchTitle")}</p>
                          <p className="mt-1 leading-relaxed">
                            {t("booking.pay.switchBody", {
                              method: paymentMethodLabel(currentMethod, locale),
                              target: paymentMethodLabel(switchTarget, locale),
                            })}
                          </p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="danger"
                              data-testid="pay-switch-confirm"
                              onClick={confirmSwitch}
                              loading={busy === "pay:switch"}
                              disabled={busy !== null}
                            >
                              {t("booking.pay.switchConfirm", {
                                method: paymentMethodLabel(switchTarget, locale),
                              })}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setSwitchTarget(null)}
                              disabled={busy !== null}
                            >
                              {t("common.cancel")}
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <p className="text-xs font-semibold text-ink-soft">{t("booking.pay.changeMethod")}</p>
                          <div className="grid gap-2">
                            {(["razorpay", "cash", "qr"] as const)
                              .filter((method) => method !== currentMethod)
                              .map((method) => (
                                <Button
                                  key={method}
                                  variant="secondary"
                                  size="sm"
                                  data-testid={`pay-switch-${method}`}
                                  onClick={() => startPayment(method)}
                                  loading={busy === `pay:${method}`}
                                  disabled={busy !== null}
                                >
                                  {paymentMethodLabel(method, locale)}
                                </Button>
                              ))}
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      <p className="text-xs text-ink-soft">{t("booking.payNote")}</p>
                      <div className="grid gap-2">
                        <Button
                          variant="teal"
                          data-testid="pay-start-razorpay"
                          onClick={() => startPayment("razorpay")}
                          loading={busy === "pay:razorpay"}
                          disabled={busy !== null}
                        >
                          {t("booking.pay.razorpay")}
                        </Button>
                        <Button
                          variant="secondary"
                          data-testid="pay-start-cash"
                          onClick={() => startPayment("cash")}
                          loading={busy === "pay:cash"}
                          disabled={busy !== null}
                        >
                          {t("booking.pay.cash")}
                        </Button>
                        <Button
                          variant="secondary"
                          data-testid="pay-start-qr"
                          onClick={() => startPayment("qr")}
                          loading={busy === "pay:qr"}
                          disabled={busy !== null}
                        >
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
                {booking.status === "searching" && booking.scheduled_at && (
                  <p className="rounded-xl border border-line bg-paper px-3 py-2 text-xs leading-relaxed text-ink-soft">
                    {t("booking.searchingScheduled")}
                  </p>
                )}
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
                        onChange={(event) => setCancelReason(event.target.value)}
                      >
                        {cancellationReasons.map((reason) => (
                          <option key={reason.id} value={reason.id}>{labelFor(reason, locale)}</option>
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
            <Card className="p-5" data-testid="provider-actions">
              <h2 className="text-lg">{t("provider.jobs")}</h2>
              <p className="mt-1 text-xs text-ink-faint">{provider?.display_name ?? myProvider?.display_name}</p>

              {needsInvoiceAck && ["assigned", "en_route"].includes(booking.status) && (
                <div
                  role="alert"
                  data-testid="provider-invoice-alert"
                  className="mt-2 rounded-xl border border-[#c9973c]/40 bg-[#f6e9cd] px-3 py-3 text-xs leading-relaxed text-[#7a5410]"
                >
                  <p className="text-sm font-semibold">
                    {invoiceRight === "member"
                      ? t("provider.member.invoiceTitle")
                      : t("provider.member.restrictedTitle")}
                  </p>
                  <p className="mt-1">
                    {invoiceRight === "member"
                      ? t("provider.member.invoiceBody")
                      : t("provider.member.restrictedBody")}
                  </p>
                  {invoiceRight === "member" && (
                    <p className="mt-2 font-medium">
                      {ownerUserId
                        ? t("provider.member.ownerLabel", { owner: ownerUserId })
                        : t("provider.member.unknownOwner")}
                    </p>
                  )}
                  <label className="mt-2 flex items-start gap-2 font-medium">
                    <input
                      type="checkbox"
                      data-testid="provider-invoice-ack"
                      className="mt-0.5 size-4 accent-[#7a5410]"
                      checked={memberAck}
                      onChange={(event) => setMemberAck(event.target.checked)}
                    />
                    <span>{t("provider.member.invoiceAcknowledge")}</span>
                  </label>
                  {!memberAck && (
                    <p className="mt-1 text-[#9a3f22]">
                      {t("provider.member.invoiceAckRequired")}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-3 space-y-2">
                {booking.status === "assigned" && (
                  <Button
                    variant="teal"
                    className="w-full"
                    data-testid="provider-start"
                    onClick={() => transition("en_route")}
                    loading={busy === "status:en_route"}
                    disabled={needsInvoiceAck && !memberAck}
                  >
                    {t("provider.start")}
                  </Button>
                )}
                {booking.status === "en_route" && (
                  <Button
                    variant="teal"
                    className="w-full"
                    data-testid="provider-begin-work"
                    onClick={() => transition("in_progress")}
                    loading={busy === "status:in_progress"}
                    disabled={needsInvoiceAck && !memberAck}
                  >
                    {t("provider.beginWork")}
                  </Button>
                )}
                {booking.status === "in_progress" && canInvoice && (
                  <div className="space-y-3 rounded-xl border border-line bg-paper px-4 py-3" data-testid="provider-invoice-form">
                    <Field label={t("provider.invoiceAmount")} htmlFor="invoice">
                      <Input id="invoice" type="number" min={1} step="1" value={invoiceRupees} onChange={(event) => setInvoiceRupees(event.target.value)} placeholder="2500" />
                    </Field>
                    <p className="text-xs text-ink-faint">{t("provider.invoiceNote")}</p>
                    <Button className="w-full" onClick={finalize} loading={busy === "finalize"}>
                      {t("provider.invoiceSubmit")}
                    </Button>
                  </div>
                )}
                {booking.status === "in_progress" && !canInvoice && (
                  <p className="rounded-xl border border-line bg-paper px-4 py-3 text-xs leading-relaxed text-ink-soft">
                    {invoiceRight === "member"
                      ? t("booking.invoice.ownerOnly")
                      : t("provider.member.restrictedBody")}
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
