import type { Booking, Quote } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  getIssueTag,
  getService,
  labelFor,
} from "@clutchd/domain";
import { asMobileError } from "@clutchd/mobile-core/api";
import {
  bookingReference,
  formatDate,
  formatTime,
} from "@clutchd/mobile-core/format";
import { useApiResource, useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Badge,
  Button,
  Card,
  Screen,
  StateView,
  TextField,
} from "@clutchd/mobile-core/ui";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useCallback, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";

import type { ProviderDictionary } from "../../../src/locales/en.ts";
import { messageKeyFor, type MessageKey } from "../../../src/lib/errors.ts";
import {
  canFinalizeInvoice,
  formatInvoicePaise,
  hasInvoiceAmounts,
  invoiceFormVisible,
  invoiceLines,
  invoiceSubmitEnabled,
  jobDetailView,
  parseInvoiceRupees,
  reconcileFinalizeOutcome,
  type InvoiceAmounts,
  type InvoiceErrorKey,
} from "../../../src/lib/invoice.ts";
import {
  fetchBooking,
  fetchBookingOrNull,
  finalizeInvoice,
  updateJobStatus,
} from "../../../src/lib/providers-api.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

type AdvanceStatus = "en_route" | "in_progress";

type SubmitOutcome =
  | { kind: "finalized"; quote: Quote | null; booking: Booking | null }
  | { kind: "retry" }
  | { kind: "unavailable" }
  | { kind: "invalid"; errorKey: InvoiceErrorKey }
  | { kind: "failed"; errorKey: MessageKey }
  | { kind: "aborted" };

/** The lifecycle sentence under the status badge; never a raw status code. */
function statusBodyKey(status: Booking["status"]): MessageKey | null {
  switch (status) {
    case "assigned":
      return "job.detail.assigned";
    case "en_route":
      return "job.detail.enRoute";
    case "in_progress":
      return "job.detail.inProgress";
    case "payment_pending":
      return "invoice.awaitingPayment";
    case "completed":
      return "job.detail.completed";
    case "cancelled":
      return "job.detail.cancelled";
    case "expired":
      return "job.detail.expired";
    default:
      return null;
  }
}

function advanceLabelKey(status: AdvanceStatus): keyof ProviderDictionary & string {
  return status === "en_route" ? "jobs.action.en_route" : "jobs.action.in_progress";
}

export default function JobDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const bookingId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { api } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();

  const booking = useApiResource<Booking | null>(
    (signal) => fetchBookingOrNull(api, bookingId, signal),
    [bookingId],
  );

  const refetchBooking = booking.refetch;
  useFocusEffect(
    useCallback(() => {
      if (!bookingId) return;
      refetchBooking();
    }, [bookingId, refetchBooking]),
  );

  // The `QuoteOut` from `/finalize` is the freshest server invoice for this
  // visit. When only reconciliation confirms the write, the refetched booking
  // is kept here so the form disappears even if a later refresh fails. Booking
  // detail remains the source of truth for the next visit or app restart.
  const [quote, setQuote] = useState<Quote | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);
  const [amount, setAmount] = useState("");
  const [submitErrorKey, setSubmitErrorKey] = useState<MessageKey | null>(null);
  const [noticeKey, setNoticeKey] = useState<MessageKey | null>(null);

  const advance = useAsyncAction(
    async (signal, next: AdvanceStatus) => {
      if (!bookingId) return null;
      const updated = await updateJobStatus(api, bookingId, next, signal);
      await refetchBooking();
      return updated;
    },
  );

  const submit = useAsyncAction<[], SubmitOutcome>(async (signal) => {
    if (!bookingId) return { kind: "unavailable" };

    const parsed = parseInvoiceRupees(amount);
    if (!parsed.ok) return { kind: "invalid", errorKey: parsed.errorKey };

    try {
      const result = await finalizeInvoice(
        api,
        bookingId,
        parsed.servicePaise,
        signal,
      );
      return { kind: "finalized", quote: result, booking: null };
    } catch (cause) {
      const failure = asMobileError(cause);
      if (failure.kind === "aborted") return { kind: "aborted" };

      // A timeout or a 409 does not prove the write failed. Re-read the
      // booking and let the server's persisted state decide, instead of
      // blindly submitting a second invoice.
      if (
        failure.status === 409 ||
        failure.status === null ||
        failure.isRetryable
      ) {
        try {
          const fresh = await fetchBooking(api, bookingId, signal);
          const outcome = reconcileFinalizeOutcome(fresh);
          if (outcome === "finalized") {
            return { kind: "finalized", quote: null, booking: fresh };
          }
          if (outcome === "retry") return { kind: "retry" };
          return { kind: "unavailable" };
        } catch {
          return { kind: "unavailable" };
        }
      }

      return { kind: "failed", errorKey: messageKeyFor(failure) };
    }
  });

  if (!bookingId) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("job.detail.notFound")}
          actionLabel={t("common.back")}
          onAction={() => router.back()}
        />
      </Screen>
    );
  }

  if (booking.loading && !booking.data) {
    return (
      <Screen scroll={false}>
        <StateView kind="loading" title={t("common.loading")} />
      </Screen>
    );
  }

  if (booking.error && !booking.data) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("job.detail.loadError")}
          message={t(messageKeyFor(booking.error))}
          actionLabel={t("common.retry")}
          onAction={booking.reload}
        />
      </Screen>
    );
  }

  const data = booking.data;
  if (!data) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("job.detail.notFound")}
          actionLabel={t("common.back")}
          onAction={() => router.back()}
        />
      </Screen>
    );
  }

  const view = jobDetailView(data);
  // Reconciliation can confirm finalization before a refetch succeeds; prefer
  // that server snapshot so the screen does not keep showing "in progress".
  const effectiveStatus =
    confirmedBooking?.status ?? (quote ? "payment_pending" : data.status);
  const issue = getIssueTag(data.issue_tag);
  const service = getService(data.service_id);
  const title =
    labelFor(service, locale) || labelFor(issue, locale) || t("jobs.title");
  const bodyKey = statusBodyKey(effectiveStatus);
  const ownerCanInvoice = canFinalizeInvoice(data);
  const confirmedFinalized = quote !== null || confirmedBooking !== null;
  // Hide the form the moment finalization is confirmed, even if the following
  // booking refetch fails and leaves a stale `in_progress` snapshot.
  const showForm =
    invoiceFormVisible(view, {
      hasQuote: quote !== null,
      confirmedFinalized,
    }) && ownerCanInvoice;
  const confirmedAmounts =
    confirmedBooking && hasInvoiceAmounts(confirmedBooking)
      ? confirmedBooking
      : null;
  const invoiceSource: InvoiceAmounts | null =
    quote ?? confirmedAmounts ?? (hasInvoiceAmounts(data) ? data : null);
  // A fresh quote or confirmed snapshot is shown immediately; otherwise only
  // statuses that describe a finalized invoice render the read-only card.
  const showInvoice =
    invoiceSource !== null &&
    !showForm &&
    (confirmedFinalized || view.showInvoice);
  const submitEnabled = invoiceSubmitEnabled(view, amount, submit.loading);
  const nextStatus = view.nextStatus;

  function handleAdvance(next: AdvanceStatus) {
    if (advance.loading) return;
    void advance.run(next);
  }

  function handleSubmit() {
    if (submit.loading || !submitEnabled) return;
    setSubmitErrorKey(null);
    setNoticeKey(null);
    void submit.run().then((outcome) => {
      if (!outcome) return;
      switch (outcome.kind) {
        case "finalized":
          if (outcome.quote) setQuote(outcome.quote);
          if (outcome.booking) setConfirmedBooking(outcome.booking);
          setAmount("");
          setNoticeKey("invoice.finalized");
          void refetchBooking();
          break;
        case "retry":
          setNoticeKey("invoice.retryHint");
          void refetchBooking();
          break;
        case "unavailable":
          setNoticeKey("invoice.reconcileUnavailable");
          void refetchBooking();
          break;
        case "invalid":
          setSubmitErrorKey(outcome.errorKey);
          break;
        case "failed":
          setSubmitErrorKey(outcome.errorKey);
          break;
        case "aborted":
          break;
      }
    });
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={booking.refreshing}
          onRefresh={() => {
            void refetchBooking();
          }}
          tintColor={colors.electric}
        />
      }
    >
      <View style={styles.header}>
        <View style={styles.headerText}>
          <AppText variant="caption" tone="inkFaint">
            {bookingReference(data.id)}
          </AppText>
          <AppText variant="title">{title}</AppText>
        </View>
        <Badge
          label={bookingStatusLabel(effectiveStatus, locale)}
          status={effectiveStatus}
        />
      </View>

      <Button
        label={t("common.back")}
        variant="ghost"
        fullWidth={false}
        onPress={() => router.back()}
      />

      {bodyKey ? (
        <Card style={styles.section}>
          <AppText variant="body" tone="inkSoft">
            {t(bodyKey)}
          </AppText>
          {nextStatus ? (
            <Button
              label={t(advanceLabelKey(nextStatus))}
              onPress={() => handleAdvance(nextStatus)}
              loading={advance.loading}
              disabled={advance.loading}
            />
          ) : null}
          {advance.error ? (
            <AppText
              variant="caption"
              tone="danger"
              accessibilityLiveRegion="polite"
            >
              {t(messageKeyFor(advance.error))}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      <Card style={styles.section}>
        <AppText variant="heading">{t("job.detail.summary")}</AppText>
        {data.address ? (
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("job.detail.address")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {data.address}
            </AppText>
          </View>
        ) : null}
        {data.scheduled_at ? (
          <AppText variant="caption" tone="inkSoft">
            {t("job.detail.scheduled", {
              when: `${formatDate(data.scheduled_at, locale)} · ${formatTime(
                data.scheduled_at,
                locale,
              )}`,
            })}
          </AppText>
        ) : null}
        {data.description ? (
          <View style={styles.rowColumn}>
            <AppText variant="caption" tone="inkFaint">
              {t("job.detail.description")}
            </AppText>
            <AppText variant="body" tone="inkSoft">
              {data.description}
            </AppText>
          </View>
        ) : null}
      </Card>

      {showForm ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("invoice.createTitle")}</AppText>
          <TextField
            label={t("invoice.amountLabel")}
            placeholder={t("invoice.amountPlaceholder")}
            value={amount}
            onChangeText={(next) => {
              setAmount(next);
              setSubmitErrorKey(null);
            }}
            keyboardType="number-pad"
            inputMode="numeric"
            returnKeyType="done"
            editable={!submit.loading}
            error={submitErrorKey ? t(submitErrorKey) : null}
            hint={t("invoice.amountHint")}
          />
          <Button
            label={
              submit.loading ? t("invoice.submitting") : t("invoice.submit")
            }
            onPress={handleSubmit}
            loading={submit.loading}
            disabled={!submitEnabled}
          />
          {submit.error ? (
            <AppText
              variant="caption"
              tone="danger"
              accessibilityLiveRegion="polite"
            >
              {t(messageKeyFor(submit.error))}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      {view.showOwnerOnly && !quote ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("invoice.ownerOnlyTitle")}</AppText>
          <AppText variant="body" tone="inkSoft">
            {t("invoice.ownerOnly")}
          </AppText>
        </Card>
      ) : null}

      {noticeKey ? (
        <AppText variant="caption" tone="inkSoft" accessibilityLiveRegion="polite">
          {t(noticeKey)}
        </AppText>
      ) : null}

      {showInvoice && invoiceSource ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("invoice.title")}</AppText>
          {effectiveStatus === "payment_pending" ? (
            <AppText variant="bodyStrong" tone="warn">
              {t("invoice.awaitingPayment")}
            </AppText>
          ) : null}
          {invoiceLines(invoiceSource).map((line) => {
            const label = t(line.labelKey, line.params);
            return (
              <View
                key={line.key}
                style={[styles.row, line.emphasized ? styles.totalRow : null]}
              >
                <AppText
                  variant={line.emphasized ? "bodyStrong" : "caption"}
                  tone={line.emphasized ? "ink" : "inkFaint"}
                  style={styles.rowLabel}
                >
                  {label}
                </AppText>
                <AppText
                  variant={line.emphasized ? "bodyStrong" : "body"}
                  style={styles.rowValue}
                >
                  {formatInvoicePaise(line.amountPaise)}
                </AppText>
              </View>
            );
          })}
          <AppText variant="caption" tone="inkFaint">
            {t("invoice.readOnly")}
          </AppText>
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  headerText: {
    flex: 1,
    gap: spacing.xs,
  },
  section: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  rowColumn: {
    gap: spacing.xs,
  },
  rowLabel: {
    flexShrink: 1,
  },
  rowValue: {
    flexShrink: 1,
    textAlign: "right",
  },
  totalRow: {
    borderTopWidth: 1,
    borderTopColor: colors.lineStrong,
    paddingTop: spacing.sm,
    borderRadius: radius.sm,
  },
});
