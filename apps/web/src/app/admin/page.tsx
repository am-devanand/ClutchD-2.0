"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Provider } from "@clutchd/contracts";
import { api, errorMessage, isApiError } from "@/lib/api";
import { API_URL } from "@/lib/config";
import {
  amountInputFromPaise,
  bookingHref,
  classifyQrFailure,
  investigationCategory,
  investigationState,
  investigationTone,
  isPresent,
  loadSection,
  parseAmountToPaise,
  payloadEntries,
  reconciliationMismatch,
  shouldRefreshQrQueue,
  validateQrSettlement,
  type QrFailureKind,
  type QrValidationError,
} from "@/lib/admin";
import { useSession } from "@/lib/session";
import { useI18n } from "@/lib/i18n";
import { formatDateTime, formatMoney } from "@/lib/format";
import {
  bookingStatusLabel,
  getIssueTag,
  kycDocumentTypeLabel,
  kycRejectionReasons,
  kycScanStatusLabel,
  kycStatusLabel,
  kycUploadStatusLabel,
  labelFor,
  outboxTopicLabel,
  paymentFailureReasonLabel,
  paymentMethodLabel,
  paymentStatusLabel,
  providerKindLabel,
  providerStatusLabel,
} from "@clutchd/domain";
import type { TranslationKey } from "@/locales/en";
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
  Stat,
  StatusBadge,
  SuccessNotice,
} from "@/components/ui";
import { CheckIcon, ClockIcon, DocIcon, ShieldIcon } from "@/components/icons";

interface AdminStats {
  users: number;
  providers: number;
  verified_providers: number;
  bookings: number;
  open_bookings: number;
  captured_revenue_paise: number;
}

interface KycItem {
  id: string;
  provider_id: string;
  document_type: string;
  identifier_masked: string | null;
  status: string;
  upload_status?: string;
  scan_status?: string;
  is_legacy?: boolean;
  mime_type?: string | null;
  size_bytes?: number | null;
  rejection_reason?: string | null;
  evidence_eligible?: boolean;
  preview_available?: boolean;
  created_at: string;
}

interface AuditItem {
  id: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
}

interface AdminBooking {
  id: string;
  status: string;
  customer_id: string;
  provider_id: string | null;
  total_paise: number;
  issue_tag: string | null;
  created_at: string;
}

interface ReconciliationPayment {
  id: string;
  booking_id: string;
  method: string;
  status: string;
  amount_paise: number;
  currency: string;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  gateway_amount_paise: number | null;
  gateway_currency: string | null;
  gateway_captured_at: string | null;
  manual_reference: string | null;
  manual_reconciliation_required: boolean;
  failure_reason: string | null;
  captured_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

interface ReconciliationOutbox {
  id: string;
  topic: string;
  dedupe_key: string | null;
  payload: Record<string, unknown> | null;
  created_at: string;
  published_at: string | null;
}

interface ReconciliationQueue {
  payments: ReconciliationPayment[];
  outbox: ReconciliationOutbox[];
}

interface InvestigationItem {
  id: string;
  topic: string;
  category:
    | "webhook_unmatched"
    | "webhook_unknown_order"
    | "manual_reference_duplicate";
  state: "pending" | "terminal" | "manual_review";
  created_at: string;
  published_at: string | null;
  payment_id: string | null;
  booking_id: string | null;
  payment_status: string | null;
  booking_status: string | null;
  event_type: string | null;
  gateway_order_id: string | null;
  gateway_payment_id: string | null;
  attempts: number | null;
  first_seen_at: string | null;
  last_seen_at: string | null;
  terminal: boolean | null;
  webhook: {
    event_id: string;
    event_type: string;
    status: string;
    outcome: string | null;
    attempts: number;
    processed_at: string | null;
    last_seen_at: string | null;
  } | null;
  reason: string | null;
  manual_reference: string | null;
  kept_manual_reference: string | null;
  normalized_reference: string | null;
  kept_payment_id: string | null;
  manual_reconciliation_required: boolean | null;
  refund_executed: boolean | null;
}

interface InvestigationPage {
  items: InvestigationItem[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

const INVESTIGATION_PAGE_SIZE = 25;

interface QrPendingPayment {
  id: string;
  booking_id: string;
  status: string;
  amount_paise: number;
  currency: string;
  booking_total_paise: number;
  booking_currency: string;
  booking_status: string;
  created_at: string;
}

interface QrConfirmResponse {
  id: string;
  status: string;
  manual_reference: string | null;
  captured_at: string | null;
}

const QR_VALIDATION_KEYS: Record<QrValidationError, TranslationKey> = {
  amount_required: "admin.qr.error.amountRequired",
  amount_invalid: "admin.qr.error.amountInvalid",
  amount_mismatch: "admin.qr.error.amountMismatch",
  reference_required: "admin.qr.error.referenceRequired",
  reference_too_short: "admin.qr.error.referenceTooShort",
  acknowledgement_required: "admin.qr.error.acknowledgement",
};

const QR_FAILURE_KEYS: Record<QrFailureKind, TranslationKey> = {
  amount_mismatch: "admin.qr.error.amountMismatch",
  currency_mismatch: "admin.qr.error.currencyMismatch",
  already_settled: "admin.qr.error.alreadySettled",
  duplicate: "admin.qr.error.duplicate",
  reference_conflict: "admin.qr.error.referenceConflict",
  booking_closed: "admin.qr.error.bookingClosed",
  invalid_payment: "admin.qr.error.invalidPayment",
  validation: "admin.qr.error.validation",
  forbidden: "admin.qr.error.forbidden",
  not_found: "admin.qr.error.notFound",
  network: "errors.generic",
  unknown: "errors.generic",
};

interface SectionState<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
}

/**
 * Load one admin section. Every section owns its request, error and retry, so
 * a failing endpoint cannot blank the rest of the console. The started guard
 * avoids a duplicate initial request in React's development double-mount.
 */
function useAdminSection<T>(path: string) {
  const [state, setState] = useState<SectionState<T>>({
    data: null,
    error: null,
    loading: true,
  });
  const requestId = useRef(0);
  const started = useRef<string | null>(null);

  const reload = useCallback(async () => {
    const id = ++requestId.current;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    const result = await loadSection(() => api.get<T>(path));
    if (id !== requestId.current) return;
    setState({ data: result.data, error: result.error, loading: false });
  }, [path]);

  useEffect(() => {
    if (started.current === path) return;
    started.current = path;
    void reload();
  }, [path, reload]);

  return { ...state, reload };
}

export default function AdminPage() {
  return (
    <AuthGuard>
      <AdminGate>
        <AdminConsole />
      </AdminGate>
    </AuthGuard>
  );
}

function AdminGate({ children }: { children: React.ReactNode }) {
  const { user, loading } = useSession();
  const router = useRouter();
  const { t } = useI18n();
  const isAdmin = Boolean(user?.roles?.includes("admin"));

  useEffect(() => {
    if (!loading && user && !isAdmin) router.replace("/dashboard");
  }, [loading, user, isAdmin, router]);

  if (loading) return <div className="mx-auto max-w-4xl px-4 py-14"><LoadingBlock label={t("common.loading")} /></div>;
  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-14">
        <EmptyState title={t("admin.accessRequired")} body={t("admin.accessBody")} />
      </div>
    );
  }
  return <>{children}</>;
}

function SectionFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <ErrorNotice
      message={`${t("admin.section.error")} ${errorMessage(error, t)}`}
      onRetry={onRetry}
      retryLabel={t("common.retry")}
    />
  );
}

function Evidence({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
        {label}
      </dt>
      <dd className="mt-0.5 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}

function Unavailable() {
  const { t } = useI18n();
  return <span className="text-ink-faint">{t("admin.reconciliation.unavailable")}</span>;
}

function ReconciliationCard({ payment }: { payment: ReconciliationPayment }) {
  const { t, locale } = useI18n();
  const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
  const mismatch = reconciliationMismatch(payment);
  const booking = bookingHref(payment.booking_id);
  const reason = payment.failure_reason
    ? paymentFailureReasonLabel(payment.failure_reason, locale)
    : payment.manual_reconciliation_required
      ? t("admin.reconciliation.manual")
      : t("admin.reconciliation.noReason");

  const time = (value: string | null) =>
    isPresent(value) ? formatDateTime(value, intlLocale) : <Unavailable />;
  const text = (value: string | null) =>
    isPresent(value) ? <span className="font-mono text-xs break-all">{value}</span> : <Unavailable />;

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
            {t("admin.reconciliation.bookingId")}
          </p>
          <Link href={booking} className="font-mono text-xs break-all text-teal underline underline-offset-2">
            {payment.booking_id}
          </Link>
          <p className="mt-1 text-[10px] text-ink-faint">
            {t("admin.reconciliation.paymentId")} ·{" "}
            <span className="font-mono break-all">{payment.id}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={payment.status} label={paymentStatusLabel(payment.status, locale)} />
          <Badge tone={mismatch.amount || mismatch.currency ? "danger" : "neutral"}>
            {mismatch.amount || mismatch.currency
              ? t("admin.reconciliation.mismatch")
              : t("admin.reconciliation.manual")}
          </Badge>
        </div>
      </div>

      <dl className="mt-4 grid gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Evidence label={t("admin.reconciliation.internalAmount")}>
          {formatMoney(payment.amount_paise)} · {payment.currency}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayAmount")}>
          {payment.gateway_amount_paise === null ? (
            <Unavailable />
          ) : (
            <>
              {formatMoney(payment.gateway_amount_paise)} ·{" "}
              {payment.gateway_currency ?? t("admin.reconciliation.unavailable")}
            </>
          )}
        </Evidence>
        <Evidence label={t("admin.reconciliation.method")}>
          {paymentMethodLabel(payment.method, locale)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayOrderId")}>
          {text(payment.gateway_order_id)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayPaymentId")}>
          {text(payment.gateway_payment_id)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.manualReference")}>
          {text(payment.manual_reference)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayCapturedAt")}>
          {time(payment.gateway_captured_at)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.capturedAt")}>
          {time(payment.captured_at)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.refundedAt")}>
          {time(payment.refunded_at)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.createdAt")}>
          {time(payment.created_at)}
        </Evidence>
        <Evidence label={t("admin.table.reason")}>{reason}</Evidence>
      </dl>

      {(mismatch.amount || mismatch.currency) && (
        <div className="mt-4 rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-3 py-2 text-xs text-terracotta-dark">
          <span className="font-semibold">{t("admin.reconciliation.mismatch")}: </span>
          {mismatch.amount && <span>{t("admin.reconciliation.amountMismatch")}</span>}
          {mismatch.amount && mismatch.currency && " · "}
          {mismatch.currency && <span>{t("admin.reconciliation.currencyMismatch")}</span>}
          {mismatch.amount && mismatch.differencePaise !== null && (
            <>
              {" · "}
              {t("admin.reconciliation.difference")}: {formatMoney(mismatch.differencePaise)}
            </>
          )}
        </div>
      )}

      <div className="mt-4">
        <Link
          href={booking}
          className="text-xs font-semibold text-teal underline underline-offset-2"
        >
          {t("admin.reconciliation.viewBooking")}
        </Link>
      </div>
    </Card>
  );
}

function OutboxCard({ item }: { item: ReconciliationOutbox }) {
  const { t, locale } = useI18n();
  const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
  const entries = payloadEntries(item.payload);

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-sm font-semibold text-ink">{outboxTopicLabel(item.topic, locale)}</p>
        <Badge tone={item.published_at ? "success" : "warning"}>
          {item.published_at
            ? t("admin.reconciliation.published")
            : t("admin.reconciliation.unpublished")}
        </Badge>
      </div>
      <dl className="mt-3 grid gap-x-5 gap-y-2 sm:grid-cols-2">
        <Evidence label={t("admin.reconciliation.dedupeKey")}>
          {isPresent(item.dedupe_key) ? (
            <span className="font-mono text-xs break-all">{item.dedupe_key}</span>
          ) : (
            <Unavailable />
          )}
        </Evidence>
        <Evidence label={t("admin.table.created")}>
          {formatDateTime(item.created_at, intlLocale)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.instructions")}>
          {entries.length === 0 ? (
            <span className="text-ink-faint">{t("admin.reconciliation.noPayload")}</span>
          ) : (
            <ul className="space-y-1">
              {entries.map((entry) => (
                <li key={entry.key} className="break-words text-xs">
                  <span className="font-mono text-ink-faint">{entry.key}</span>:{" "}
                  <span className="font-mono break-all">
                    {entry.key === "reason"
                      ? paymentFailureReasonLabel(entry.value, locale)
                      : entry.value}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Evidence>
      </dl>
    </Card>
  );
}

const INVESTIGATION_STATE_KEYS: Record<InvestigationItem["state"], TranslationKey> = {
  pending: "admin.investigations.state.pending",
  terminal: "admin.investigations.state.terminal",
  manual_review: "admin.investigations.state.manualReview",
};

const INVESTIGATION_EXPLANATION_KEYS: Record<
  InvestigationItem["category"],
  TranslationKey
> = {
  webhook_unmatched: "admin.investigations.explain.unmatched",
  webhook_unknown_order: "admin.investigations.explain.unknownOrder",
  manual_reference_duplicate: "admin.investigations.explain.duplicateReference",
};

const INVESTIGATION_CATEGORY_KEYS: Record<
  InvestigationItem["category"],
  TranslationKey
> = {
  webhook_unmatched: "admin.investigations.category.unmatched",
  webhook_unknown_order: "admin.investigations.category.unknownOrder",
  manual_reference_duplicate:
    "admin.investigations.category.duplicateReference",
};

function InvestigationCard({ item }: { item: InvestigationItem }) {
  const { t, locale } = useI18n();
  const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
  const time = (value: string | null) =>
    isPresent(value) ? formatDateTime(value, intlLocale) : <Unavailable />;
  const text = (value: string | null) =>
    isPresent(value) ? (
      <span className="font-mono text-xs break-all">{value}</span>
    ) : (
      <Unavailable />
    );
  const reason = isPresent(item.reason)
    ? item.reason === "duplicate_manual_reference"
      ? paymentFailureReasonLabel(item.reason, locale)
      : item.reason
    : null;

  // Re-derive the category from the topic instead of trusting a server string.
  // Only the three documented investigation topics may ever render.
  const category = investigationCategory(item.topic);
  if (category === null) return null;
  const state = investigationState(category, item.terminal);

  return (
    <Card className="p-4 sm:p-5" data-testid={`investigation-${item.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-ink">
            {outboxTopicLabel(item.topic, locale)}
          </p>
          <p className="mt-0.5 text-xs text-ink-faint">
            {t(INVESTIGATION_CATEGORY_KEYS[category])} ·{" "}
            {formatDateTime(item.created_at, intlLocale)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={investigationTone(state)}>
            {t(INVESTIGATION_STATE_KEYS[state])}
          </Badge>
          {item.event_type && (
            <Badge>
              <span className="font-mono">{item.event_type}</span>
            </Badge>
          )}
        </div>
      </div>

      <p className="mt-3 rounded-xl border border-line bg-[#fbf8f1] px-3 py-2 text-xs leading-relaxed text-ink-soft">
        {t(INVESTIGATION_EXPLANATION_KEYS[category])}
      </p>

      <dl className="mt-4 grid gap-x-5 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Evidence label={t("admin.reconciliation.bookingId")}>
          {item.booking_id ? (
            <Link
              href={bookingHref(item.booking_id)}
              className="font-mono text-xs break-all text-teal underline underline-offset-2"
            >
              {item.booking_id}
            </Link>
          ) : (
            <Unavailable />
          )}
        </Evidence>
        <Evidence label={t("admin.reconciliation.paymentId")}>
          {text(item.payment_id)}
        </Evidence>
        <Evidence label={t("admin.investigations.paymentStatus")}>
          {item.payment_status ? (
            <StatusBadge
              status={item.payment_status}
              label={paymentStatusLabel(item.payment_status, locale)}
            />
          ) : (
            <Unavailable />
          )}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayOrderId")}>
          {text(item.gateway_order_id)}
        </Evidence>
        <Evidence label={t("admin.reconciliation.gatewayPaymentId")}>
          {text(item.gateway_payment_id)}
        </Evidence>
        <Evidence label={t("admin.investigations.attempts")}>
          {item.attempts === null ? <Unavailable /> : item.attempts}
        </Evidence>
        <Evidence label={t("admin.investigations.firstSeen")}>
          {time(item.first_seen_at)}
        </Evidence>
        <Evidence label={t("admin.investigations.lastSeen")}>
          {time(item.last_seen_at)}
        </Evidence>
        <Evidence label={t("admin.investigations.stateLabel")}>
          {t(INVESTIGATION_STATE_KEYS[state])}
        </Evidence>
        <Evidence label={t("admin.investigations.terminal")}>
          {item.terminal === null
            ? t("admin.reconciliation.unavailable")
            : item.terminal
              ? t("admin.investigations.yes")
              : t("admin.investigations.no")}
        </Evidence>
        {item.webhook && (
          <>
            <Evidence label={t("admin.investigations.webhookEvent")}>
              {text(item.webhook.event_id)}
            </Evidence>
            <Evidence label={t("admin.investigations.webhookOutcome")}>
              {item.webhook.outcome ? (
                <span className="font-mono text-xs">{item.webhook.outcome}</span>
              ) : (
                <Unavailable />
              )}
            </Evidence>
          </>
        )}
        {category === "manual_reference_duplicate" && (
          <>
            <Evidence label={t("admin.reconciliation.manualReference")}>
              {text(item.manual_reference)}
            </Evidence>
            <Evidence label={t("admin.investigations.normalizedReference")}>
              {text(item.normalized_reference)}
            </Evidence>
            <Evidence label={t("admin.investigations.keptReference")}>
              {text(item.kept_manual_reference)}
            </Evidence>
            <Evidence label={t("admin.investigations.keptPaymentId")}>
              {text(item.kept_payment_id)}
            </Evidence>
            <Evidence label={t("admin.table.reason")}>
              {reason ?? <Unavailable />}
            </Evidence>
            <Evidence label={t("admin.investigations.refundExecuted")}>
              {item.refund_executed === null
                ? t("admin.reconciliation.unavailable")
                : item.refund_executed
                  ? t("admin.investigations.yes")
                  : t("admin.investigations.no")}
            </Evidence>
          </>
        )}
      </dl>

      {item.booking_id && (
        <div className="mt-4">
          <Link
            href={bookingHref(item.booking_id)}
            className="text-xs font-semibold text-teal underline underline-offset-2"
          >
            {t("admin.reconciliation.viewBooking")}
          </Link>
        </div>
      )}
    </Card>
  );
}

function QrSettlementCard({
  payment,
  customerId,
  onConfirmed,
  onStale,
}: {
  payment: QrPendingPayment;
  customerId: string | null;
  onConfirmed: (confirmed: QrConfirmResponse) => void;
  onStale: (kind: QrFailureKind) => void;
}) {
  const { t, locale } = useI18n();
  const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
  const expectedPaise =
    payment.booking_total_paise > 0 ? payment.booking_total_paise : payment.amount_paise;
  const [amount, setAmount] = useState(() => amountInputFromPaise(expectedPaise));
  const [reference, setReference] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState<QrConfirmResponse | null>(null);
  const [failure, setFailure] = useState<TranslationKey | null>(null);

  const validation = validateQrSettlement({
    amount,
    reference,
    acknowledged,
    expectedPaise,
  });
  const inputId = `qr-${payment.id.slice(0, 8)}`;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched(true);
    const amountPaise = parseAmountToPaise(amount);
    if (validation !== null || amountPaise === null) return;

    setBusy(true);
    setFailure(null);
    try {
      const response = await api.post<QrConfirmResponse>(
        `/api/v1/payments/${payment.id}/confirm-qr`,
        { amount_paise: amountPaise, upi_reference: reference.trim() },
      );
      setConfirmed(response);
      onConfirmed(response);
    } catch (caught) {
      const kind = classifyQrFailure(
        isApiError(caught) ? { status: caught.status, code: caught.code } : null,
      );
      setFailure(QR_FAILURE_KEYS[kind]);
      if (shouldRefreshQrQueue(kind)) onStale(kind);
    } finally {
      setBusy(false);
    }
  }

  const confirmedReference = confirmed?.manual_reference || reference.trim();
  const confirmedTime =
    confirmed && isPresent(confirmed.captured_at)
      ? formatDateTime(confirmed.captured_at, intlLocale)
      : t("admin.reconciliation.unavailable");

  return (
    <Card className="p-4 sm:p-5" data-testid={`qr-card-${payment.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
            {t("admin.reconciliation.bookingId")}
          </p>
          <Link
            href={bookingHref(payment.booking_id)}
            className="font-mono text-xs break-all text-teal underline underline-offset-2"
          >
            {payment.booking_id}
          </Link>
          <p className="mt-1 text-[10px] text-ink-faint">
            {t("admin.reconciliation.paymentId")} ·{" "}
            <span className="font-mono break-all">{payment.id}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={payment.status} label={paymentStatusLabel(payment.status, locale)} />
          <StatusBadge
            status={payment.booking_status}
            label={bookingStatusLabel(payment.booking_status, locale)}
          />
        </div>
      </div>

      <div className="mt-4 rounded-xl border border-line bg-[#fbf8f1] px-4 py-3">
        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-ink-faint">
          {t("admin.qr.expected")}
        </p>
        <p className="mt-0.5 font-display text-2xl text-ink">
          {formatMoney(expectedPaise)}{" "}
          <span className="text-sm font-normal text-ink-soft">{payment.booking_currency}</span>
        </p>
        <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs text-ink-soft sm:grid-cols-3">
          <div>
            <dt className="inline text-ink-faint">{t("admin.qr.intent")}: </dt>
            <dd className="inline">
              {formatMoney(payment.amount_paise)} {payment.currency}
            </dd>
          </div>
          <div>
            <dt className="inline text-ink-faint">{t("admin.qr.customer")}: </dt>
            <dd className="inline font-mono break-all">
              {customerId ?? t("admin.reconciliation.unavailable")}
            </dd>
          </div>
          <div>
            <dt className="inline text-ink-faint">{t("admin.qr.requested")}: </dt>
            <dd className="inline">{formatDateTime(payment.created_at, intlLocale)}</dd>
          </div>
        </dl>
      </div>

      {qrAmountMismatch(payment) && (
        <p className="mt-3 text-xs font-semibold text-terracotta">
          {t("admin.reconciliation.amountMismatch")}
        </p>
      )}

      <div className="mt-3 rounded-xl border border-[#c9973c]/35 bg-[#f6e9cd] px-3 py-2 text-xs leading-relaxed text-[#7a5410]">
        {t("admin.qr.warning")}
      </div>

      {confirmed ? (
        <p
          role="status"
          aria-live="polite"
          data-testid="qr-confirmed"
          className="mt-4 rounded-xl border border-moss/30 bg-[#e6ecd8] px-3 py-2 text-xs text-[#41501f]"
        >
          {t("admin.qr.confirmed", {
            reference: confirmedReference || t("admin.reconciliation.unavailable"),
            time: confirmedTime,
          })}
        </p>
      ) : (
        <form className="mt-4" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t("admin.qr.amountLabel")}
              htmlFor={`${inputId}-amount`}
              hint={t("admin.qr.amountHint")}
            >
              <Input
                id={`${inputId}-amount`}
                data-testid="qr-amount"
                inputMode="decimal"
                value={amount}
                onChange={(event) => {
                  setTouched(true);
                  setAmount(event.target.value);
                }}
              />
            </Field>
            <Field
              label={t("admin.qr.referenceLabel")}
              htmlFor={`${inputId}-reference`}
              hint={t("admin.qr.referenceHint")}
            >
              <Input
                id={`${inputId}-reference`}
                data-testid="qr-reference"
                autoComplete="off"
                value={reference}
                onChange={(event) => {
                  setTouched(true);
                  setReference(event.target.value);
                }}
              />
            </Field>
          </div>

          <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-ink-soft">
            <input
              type="checkbox"
              data-testid="qr-acknowledge"
              className="mt-0.5 size-4 accent-teal"
              checked={acknowledged}
              onChange={(event) => {
                setTouched(true);
                setAcknowledged(event.target.checked);
              }}
            />
            <span>{t("admin.qr.acknowledge")}</span>
          </label>

          {touched && validation !== null && (
            <p className="mt-2 text-xs text-terracotta" role="alert">
              {t(QR_VALIDATION_KEYS[validation])}
            </p>
          )}

          {failure && (
            <p data-testid="qr-error" className="mt-3 rounded-xl border border-terracotta/30 bg-[#f9e6dc] px-3 py-2 text-xs text-terracotta-dark" role="alert">
              {t(failure)}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="submit" data-testid="qr-submit" size="sm" variant="teal" loading={busy} disabled={validation !== null}>
              {busy ? (
                t("admin.qr.submitting")
              ) : (
                <>
                  <CheckIcon className="size-3.5" />
                  {t("admin.qr.submit")}
                </>
              )}
            </Button>
            <span className="text-[11px] text-ink-faint">{t("admin.qr.auditNote")}</span>
          </div>
        </form>
      )}
    </Card>
  );
}

/** The QR queue reports both the intent and the server-owned booking total. */
function qrAmountMismatch(payment: QrPendingPayment): boolean {
  return (
    payment.booking_total_paise > 0 &&
    payment.amount_paise !== payment.booking_total_paise
  );
}

function AdminConsole() {
  const { t, locale } = useI18n();
  const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
  const stats = useAdminSection<AdminStats>("/api/v1/admin/stats");
  const kyc = useAdminSection<KycItem[]>("/api/v1/admin/kyc?status=pending");
  const providers = useAdminSection<Provider[]>("/api/v1/admin/providers?limit=100");
  const bookings = useAdminSection<AdminBooking[]>("/api/v1/admin/bookings?limit=50");
  const reconciliation = useAdminSection<ReconciliationQueue>(
    "/api/v1/admin/payments/reconciliation?limit=100",
  );
  const [investigationPage, setInvestigationPage] = useState(0);
  const investigationOffset = investigationPage * INVESTIGATION_PAGE_SIZE;
  const investigations = useAdminSection<InvestigationPage>(
    `/api/v1/admin/payments/investigations?limit=${INVESTIGATION_PAGE_SIZE}&offset=${investigationOffset}`,
  );
  const qrPending = useAdminSection<QrPendingPayment[]>(
    "/api/v1/admin/payments/qr-pending?limit=100",
  );
  const audit = useAdminSection<AuditItem[]>("/api/v1/admin/audit?limit=40");

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [qrWarning, setQrWarning] = useState<TranslationKey | null>(null);

  const providerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of providers.data ?? []) map.set(provider.id, provider.display_name);
    return map;
  }, [providers.data]);

  const bookingsById = useMemo(() => {
    const map = new Map<string, AdminBooking>();
    for (const booking of bookings.data ?? []) map.set(booking.id, booking);
    return map;
  }, [bookings.data]);

  const reloadQr = qrPending.reload;
  const reloadReconciliation = reconciliation.reload;
  const reloadStats = stats.reload;
  const reloadAudit = audit.reload;

  const handleQrConfirmed = useCallback(
    (confirmed: QrConfirmResponse) => {
      const intlLocale = locale === "ta" ? "ta-IN" : "en-IN";
      const reference = isPresent(confirmed.manual_reference)
        ? confirmed.manual_reference
        : t("admin.reconciliation.unavailable");
      const time = isPresent(confirmed.captured_at)
        ? formatDateTime(confirmed.captured_at, intlLocale)
        : t("admin.reconciliation.unavailable");
      setNotice(t("admin.qr.confirmed", { reference: reference ?? "", time }));
      setQrWarning(null);
      void reloadQr();
      void reloadReconciliation();
      void reloadStats();
      void reloadAudit();
    },
    [locale, t, reloadQr, reloadReconciliation, reloadStats, reloadAudit],
  );

  const handleQrStale = useCallback(
    (kind: QrFailureKind) => {
      setQrWarning(QR_FAILURE_KEYS[kind]);
      void reloadQr();
      void reloadReconciliation();
    },
    [reloadQr, reloadReconciliation],
  );

  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [previewDocId, setPreviewDocId] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState(1);
  const [previewTotal, setPreviewTotal] = useState(1);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (previewBlobUrl) URL.revokeObjectURL(previewBlobUrl);
    };
  }, [previewBlobUrl]);

  async function openKycPreview(document: KycItem, page = 1) {
    setBusy(`preview:${document.id}`);
    setActionError(null);
    try {
      const meta = await api.get<{ page_count: number }>(
        `/api/v1/admin/kyc/${document.id}/preview`,
      );
      const res = await fetch(
        `${API_URL}/api/v1/admin/kyc/${document.id}/preview/pages/${page}`,
        { credentials: "include" },
      );
      if (!res.ok) {
        throw new Error(t("error.preview_unavailable"));
      }
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      setPreviewBlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setPreviewDocId(document.id);
      setPreviewPage(page);
      setPreviewTotal(meta.page_count);
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(null);
    }
  }

  function closeKycPreview() {
    setPreviewDocId(null);
    setPreviewBlobUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  async function reviewKyc(document: KycItem, status: "approved" | "rejected") {
    const rejectionReason = rejectReasons[document.id] ?? "";
    if (status === "rejected" && !rejectionReason) {
      setActionError(new Error(t("admin.kyc.rejectReasonRequired")));
      return;
    }
    setBusy(`kyc:${document.id}`);
    setActionError(null);
    try {
      await api.post(`/api/v1/admin/kyc/${document.id}/review`, {
        status,
        ...(status === "rejected" ? { rejection_reason: rejectionReason } : {}),
      });
      if (previewDocId === document.id) closeKycPreview();
      setNotice(status === "approved" ? t("admin.kyc.approved") : t("admin.kyc.rejected"));
      await Promise.all([kyc.reload(), audit.reload()]);
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(null);
    }
  }

  async function verify(provider: Provider, verified: boolean) {
    if (
      !verified &&
      !window.confirm(t("admin.confirmUnverify", { name: provider.display_name }))
    ) {
      return;
    }
    setBusy(`verify:${provider.id}`);
    setActionError(null);
    try {
      await api.post(`/api/v1/admin/providers/${provider.id}/verify`, { verified });
      setNotice(
        t(verified ? "admin.provider.verified" : "admin.provider.unverified", {
          name: provider.display_name,
        }),
      );
      await Promise.all([providers.reload(), stats.reload(), audit.reload()]);
    } catch (caught) {
      setActionError(caught);
    } finally {
      setBusy(null);
    }
  }

  const nav = [
    { href: "#admin-overview", label: t("admin.nav.overview") },
    { href: "#admin-kyc", label: t("admin.nav.kyc") },
    { href: "#admin-providers", label: t("admin.nav.providers") },
    { href: "#admin-bookings", label: t("admin.nav.bookings") },
    { href: "#admin-reconciliation", label: t("admin.nav.reconciliation") },
    { href: "#admin-investigations", label: t("admin.nav.investigations") },
    { href: "#admin-qr", label: t("admin.nav.qr") },
    { href: "#admin-audit", label: t("admin.nav.audit") },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <PageHeader eyebrow={t("admin.eyebrow")} title={t("admin.title")} body={t("admin.subtitle")} />

      <nav className="mt-5 flex flex-wrap gap-2">
        {nav.map((item) => (
          <a
            key={item.href}
            href={item.href}
            className="rounded-full border border-line bg-[#fbf8f1] px-3 py-1.5 text-xs font-medium text-ink-soft transition-colors hover:border-teal/40 hover:text-teal"
          >
            {item.label}
          </a>
        ))}
      </nav>

      {actionError !== null && (
        <div className="mt-6">
          <ErrorNotice message={errorMessage(actionError, t)} retryLabel={t("common.retry")} />
        </div>
      )}
      {notice && <div className="mt-6"><SuccessNotice message={notice} /></div>}
      {qrWarning !== null && (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-terracotta/30 bg-[#f9e6dc] px-4 py-3 text-sm text-terracotta-dark"
        >
          {t(qrWarning)}
        </div>
      )}

      <section id="admin-overview" className="mt-8 scroll-mt-6">
        {stats.error !== null && <SectionFailure error={stats.error} onRetry={() => void stats.reload()} />}
        {stats.loading && !stats.data && <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>}
        {stats.data && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={t("admin.stats.users")} value={stats.data.users} />
            <Stat
              label={t("admin.stats.providers")}
              value={stats.data.providers}
              hint={t("admin.verifiedCount", { count: stats.data.verified_providers })}
            />
            <Stat
              label={t("admin.stats.bookings")}
              value={stats.data.bookings}
              hint={t("admin.openCount", { count: stats.data.open_bookings })}
            />
            <Stat label={t("admin.stats.revenue")} value={formatMoney(stats.data.captured_revenue_paise)} />
          </div>
        )}
      </section>

      <section id="admin-kyc" className="mt-10 scroll-mt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-2xl"><DocIcon className="size-5 text-terracotta" /> {t("admin.kyc.title")}</h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">{t("admin.kyc.note")}</p>
          </div>
          <span className="text-xs text-ink-faint">{t("admin.pendingCount", { count: kyc.data?.length ?? 0 })}</span>
        </div>
        {kyc.error !== null && <div className="mt-4"><SectionFailure error={kyc.error} onRetry={() => void kyc.reload()} /></div>}
        {kyc.loading && !kyc.data && <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>}
        {kyc.data && (
          <div className="mt-4 space-y-3">
            {kyc.data.length === 0 ? (
              <EmptyState title={t("admin.noKyc")} />
            ) : (
              kyc.data.map((document) => (
                <Card key={document.id} className="space-y-3 px-5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                        {kycDocumentTypeLabel(document.document_type, locale)}
                        <StatusBadge status={document.status} label={kycStatusLabel(document.status, locale)} />
                        {document.upload_status && (
                          <Badge tone={document.upload_status === "completed" ? "success" : "neutral"}>
                            {kycUploadStatusLabel(document.upload_status, locale)}
                          </Badge>
                        )}
                        {document.scan_status && (
                          <Badge
                            tone={
                              document.scan_status === "clean"
                                ? "success"
                                : document.scan_status === "infected" || document.scan_status === "error"
                                  ? "danger"
                                  : "warning"
                            }
                          >
                            {kycScanStatusLabel(document.scan_status, locale)}
                          </Badge>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-ink-faint">
                        {providerNames.get(document.provider_id) ?? document.provider_id.slice(0, 8)} ·{" "}
                        {t("admin.kyc.identifierLabel")}: {document.identifier_masked ?? t("admin.noIdentifier")} ·{" "}
                        {document.preview_available
                          ? `${document.mime_type ?? ""}`
                          : t("admin.kyc.fileUnavailable")}{" "}
                        · {formatDateTime(document.created_at, intlLocale)}
                      </p>
                      {!document.evidence_eligible && (
                        <p className="mt-1 text-[11px] text-ink-soft">{t("admin.kyc.evidenceRequired")}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {document.preview_available && (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={busy === `preview:${document.id}`}
                          onClick={() => void openKycPreview(document, 1)}
                        >
                          {t("admin.kyc.preview")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="teal"
                        disabled={!document.evidence_eligible || busy === `kyc:${document.id}`}
                        loading={busy === `kyc:${document.id}`}
                        onClick={() => void reviewKyc(document, "approved")}
                      >
                        <CheckIcon className="size-3.5" /> {t("admin.approve")}
                      </Button>
                      <select
                        aria-label={t("admin.kyc.rejectReason")}
                        className="rounded border border-line bg-paper px-2 py-1 text-xs text-ink"
                        value={rejectReasons[document.id] ?? ""}
                        onChange={(event) =>
                          setRejectReasons((prev) => ({
                            ...prev,
                            [document.id]: event.target.value,
                          }))
                        }
                      >
                        <option value="">{t("admin.kyc.rejectReason")}</option>
                        {kycRejectionReasons.map((reason) => (
                          <option key={reason.id} value={reason.id}>
                            {labelFor(reason, locale)}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={busy === `kyc:${document.id}`}
                        onClick={() => void reviewKyc(document, "rejected")}
                      >
                        {t("admin.reject")}
                      </Button>
                    </div>
                  </div>
                  {previewDocId === document.id && previewBlobUrl && (
                    <div className="rounded border border-line bg-paper p-3">
                      <div className="mb-2 flex items-center justify-between gap-2 text-xs text-ink-soft">
                        <span>{t("admin.kyc.previewPage", { page: previewPage, total: previewTotal })}</span>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={previewPage <= 1 || busy === `preview:${document.id}`}
                            onClick={() => void openKycPreview(document, previewPage - 1)}
                          >
                            {t("admin.kyc.previewPrev")}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={previewPage >= previewTotal || busy === `preview:${document.id}`}
                            onClick={() => void openKycPreview(document, previewPage + 1)}
                          >
                            {t("admin.kyc.previewNext")}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={closeKycPreview}>
                            {t("admin.kyc.previewClose")}
                          </Button>
                        </div>
                      </div>
                      <img
                        src={previewBlobUrl}
                        alt={kycDocumentTypeLabel(document.document_type, locale)}
                        className="max-h-[480px] w-auto rounded border border-line object-contain"
                      />
                    </div>
                  )}
                </Card>
              ))
            )}
          </div>
        )}
      </section>

      <section id="admin-providers" className="mt-10 scroll-mt-6">
        <div className="flex items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 text-2xl"><ShieldIcon className="size-5 text-teal" /> {t("admin.providers")}</h2>
          <span className="text-xs text-ink-faint">{t("admin.totalCount", { count: providers.data?.length ?? 0 })}</span>
        </div>
        {providers.error !== null && <div className="mt-4"><SectionFailure error={providers.error} onRetry={() => void providers.reload()} /></div>}
        {providers.loading && !providers.data && <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>}
        {providers.data && (
          <div className="mt-4 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t("admin.table.provider")}</th>
                  <th className="hidden px-4 py-3 font-semibold sm:table-cell">{t("admin.table.kind")}</th>
                  <th className="hidden px-4 py-3 font-semibold md:table-cell">{t("admin.table.status")}</th>
                  <th className="px-4 py-3 text-right font-semibold">{t("admin.table.action")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {providers.data.length === 0 ? (
                  <tr><td className="px-4 py-6 text-ink-faint" colSpan={4}>{t("admin.noProviders")}</td></tr>
                ) : (
                  providers.data.map((provider) => (
                    <tr key={provider.id}>
                      <td className="px-4 py-3">
                        <p className="font-semibold">{provider.display_name}</p>
                        <p className="text-xs text-ink-faint">{provider.city} · {provider.rating.toFixed(1)} ★</p>
                      </td>
                      <td className="hidden px-4 py-3 sm:table-cell">
                        <Badge>{providerKindLabel(provider.kind, locale)}</Badge>
                      </td>
                      <td className="hidden px-4 py-3 md:table-cell">
                        <StatusBadge status={provider.status} label={providerStatusLabel(provider.status, locale)} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {provider.verified ? (
                          <Button size="sm" variant="ghost" disabled={busy === `verify:${provider.id}`} onClick={() => void verify(provider, false)}>
                            {t("admin.unverify")}
                          </Button>
                        ) : (
                          <Button size="sm" variant="secondary" loading={busy === `verify:${provider.id}`} onClick={() => void verify(provider, true)}>
                            {t("admin.verify")}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section id="admin-bookings" className="mt-10 scroll-mt-6">
        <div className="flex items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">{t("admin.bookings.title")}</h2>
            <p className="mt-1 text-xs text-ink-soft">{t("admin.bookings.subtitle")}</p>
          </div>
          <span className="text-xs text-ink-faint">{t("admin.totalCount", { count: bookings.data?.length ?? 0 })}</span>
        </div>
        {bookings.error !== null && <div className="mt-4"><SectionFailure error={bookings.error} onRetry={() => void bookings.reload()} /></div>}
        {bookings.loading && !bookings.data && <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>}
        {bookings.data && (
          <div className="mt-4 overflow-x-auto rounded-[var(--radius-card)] border border-line bg-[#fbf8f1]">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="border-b border-line text-[11px] uppercase tracking-[0.12em] text-ink-faint">
                <tr>
                  <th className="px-4 py-3 font-semibold">{t("admin.table.booking")}</th>
                  <th className="px-4 py-3 font-semibold">{t("admin.table.status")}</th>
                  <th className="hidden px-4 py-3 font-semibold sm:table-cell">{t("admin.table.issue")}</th>
                  <th className="hidden px-4 py-3 font-semibold md:table-cell">{t("admin.table.customer")}</th>
                  <th className="px-4 py-3 text-right font-semibold">{t("admin.table.total")}</th>
                  <th className="hidden px-4 py-3 font-semibold lg:table-cell">{t("admin.table.created")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {bookings.data.length === 0 ? (
                  <tr><td className="px-4 py-6 text-ink-faint" colSpan={6}>{t("admin.bookings.empty")}</td></tr>
                ) : (
                  bookings.data.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-3">
                        <Link
                          href={bookingHref(item.id)}
                          className="font-mono text-xs text-teal underline underline-offset-2"
                        >
                          #{item.id.slice(0, 8)}
                        </Link>
                      </td>
                      <td className="px-4 py-3"><StatusBadge status={item.status} label={bookingStatusLabel(item.status, locale)} /></td>
                      <td className="hidden px-4 py-3 text-ink-soft sm:table-cell">{labelFor(getIssueTag(item.issue_tag), locale) || "—"}</td>
                      <td className="hidden px-4 py-3 font-mono text-xs text-ink-faint md:table-cell">{item.customer_id.slice(0, 8)}</td>
                      <td className="px-4 py-3 text-right font-semibold">{formatMoney(item.total_paise)}</td>
                      <td className="hidden px-4 py-3 text-xs text-ink-faint lg:table-cell">{formatDateTime(item.created_at, intlLocale)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section id="admin-reconciliation" className="mt-10 scroll-mt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">{t("admin.reconciliation.title")}</h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">{t("admin.reconciliation.subtitle")}</p>
          </div>
          <Badge tone="warning">{t("admin.reconciliation.readonly")}</Badge>
        </div>

        {reconciliation.error !== null && (
          <div className="mt-4"><SectionFailure error={reconciliation.error} onRetry={() => void reconciliation.reload()} /></div>
        )}
        {reconciliation.loading && !reconciliation.data && (
          <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>
        )}
        {reconciliation.data && (
          <div className="mt-4 space-y-5">
            {reconciliation.data.payments.length === 0 && reconciliation.data.outbox.length === 0 ? (
              <EmptyState title={t("admin.reconciliation.empty")} />
            ) : (
              <>
                <div>
                  <h3 className="text-sm font-semibold text-ink-soft">{t("admin.reconciliation.payments")}</h3>
                  <div className="mt-2 space-y-3">
                    {reconciliation.data.payments.length === 0 ? (
                      <p className="text-xs text-ink-faint">{t("admin.reconciliation.empty")}</p>
                    ) : (
                      reconciliation.data.payments.map((payment) => (
                        <ReconciliationCard key={payment.id} payment={payment} />
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <h3 className="text-sm font-semibold text-ink-soft">{t("admin.reconciliation.queued")}</h3>
                  <div className="mt-2 space-y-2">
                    {reconciliation.data.outbox.length === 0 ? (
                      <p className="text-xs text-ink-faint">{t("admin.reconciliation.empty")}</p>
                    ) : (
                      reconciliation.data.outbox.map((item) => (
                        <OutboxCard key={item.id} item={item} />
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </section>

      <section id="admin-investigations" className="mt-10 scroll-mt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl">{t("admin.investigations.title")}</h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">
              {t("admin.investigations.subtitle")}
            </p>
          </div>
          <Badge tone="warning">{t("admin.investigations.readonly")}</Badge>
        </div>

        {investigations.error !== null && (
          <div className="mt-4">
            <SectionFailure
              error={investigations.error}
              onRetry={() => void investigations.reload()}
            />
          </div>
        )}
        {investigations.loading && !investigations.data && (
          <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>
        )}
        {investigations.data && (
          <div className="mt-4 space-y-3">
            {investigations.data.items.length === 0 ? (
              <EmptyState title={t("admin.investigations.empty")} />
            ) : (
              investigations.data.items.map((item) => (
                <InvestigationCard key={item.id} item={item} />
              ))
            )}

            {investigations.data.total > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-xs text-ink-faint">
                  {t("admin.investigations.range", {
                    from: investigationOffset + 1,
                    to: Math.min(
                      investigationOffset + investigations.data.items.length,
                      investigations.data.total,
                    ),
                    total: investigations.data.total,
                  })}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={investigationOffset === 0}
                    onClick={() =>
                      setInvestigationPage((page) => Math.max(0, page - 1))
                    }
                  >
                    {t("admin.investigations.previous")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!investigations.data.has_more}
                    onClick={() => setInvestigationPage((page) => page + 1)}
                  >
                    {t("admin.investigations.next")}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      <section id="admin-qr" className="mt-10 scroll-mt-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-2xl">
              <ClockIcon className="size-5 text-teal" /> {t("admin.qr.title")}
            </h2>
            <p className="mt-1 max-w-3xl text-xs leading-relaxed text-ink-soft">{t("admin.qr.subtitle")}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-ink-faint">{t("admin.pendingCount", { count: qrPending.data?.length ?? 0 })}</span>
            <Button
              size="sm"
              variant="ghost"
              loading={qrPending.loading && Boolean(qrPending.data)}
              onClick={() => void qrPending.reload()}
            >
              {t("admin.qr.refresh")}
            </Button>
          </div>
        </div>

        <div className="mt-4 rounded-xl border border-[#c9973c]/35 bg-[#f6e9cd] px-4 py-3 text-xs leading-relaxed text-[#7a5410]">
          {t("admin.qr.warning")}
        </div>

        {qrPending.error !== null && (
          <div className="mt-4"><SectionFailure error={qrPending.error} onRetry={() => void qrPending.reload()} /></div>
        )}
        {qrPending.loading && !qrPending.data && (
          <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>
        )}
        {qrPending.data && (
          <div className="mt-4 space-y-3">
            {qrPending.data.length === 0 ? (
              <EmptyState title={t("admin.qr.empty")} />
            ) : (
              qrPending.data.map((payment) => (
                <QrSettlementCard
                  key={`${payment.id}:${payment.booking_total_paise}`}
                  payment={payment}
                  customerId={bookingsById.get(payment.booking_id)?.customer_id ?? null}
                  onConfirmed={handleQrConfirmed}
                  onStale={handleQrStale}
                />
              ))
            )}
          </div>
        )}
      </section>

      <section id="admin-audit" className="mt-10 scroll-mt-6">
        <h2 className="text-2xl">{t("admin.audit")}</h2>
        {audit.error !== null && <div className="mt-4"><SectionFailure error={audit.error} onRetry={() => void audit.reload()} /></div>}
        {audit.loading && !audit.data && <div className="mt-4"><LoadingBlock label={t("common.loading")} /></div>}
        {audit.data && (
          <div className="mt-4 space-y-2">
            {audit.data.length === 0 ? (
              <EmptyState title={t("admin.audit.empty")} />
            ) : (
              audit.data.map((item) => (
                <div key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-line bg-[#fbf8f1] px-4 py-2.5 text-sm">
                  <span className="font-mono text-xs text-ink">{item.action}</span>
                  <span className="text-xs text-ink-faint">
                    {item.entity_type}{item.entity_id ? ` #${item.entity_id.slice(0, 8)}` : ""} · {formatDateTime(item.created_at, intlLocale)}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
