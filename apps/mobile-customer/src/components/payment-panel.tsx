import type { Booking } from "@clutchd/contracts";
import { getIssueTag, getService, labelFor } from "@clutchd/domain";
import { asMobileError, type MobileApiError } from "@clutchd/mobile-core/api";
import { formatDate, formatPaise, formatTime } from "@clutchd/mobile-core/format";
import { useAsyncAction } from "@clutchd/mobile-core/hooks";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import { AppText, Badge, Button, Card } from "@clutchd/mobile-core/ui";
import { useEffect, useRef, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { fetchBooking } from "../lib/booking-api.ts";
import { messageKeyFor } from "../lib/errors.ts";
import {
  cancelPaymentAttempt,
  createCheckoutSession,
  fetchBookingPayments,
} from "../lib/payment-api.ts";
import { systemBrowserSession } from "../lib/payment-browser.ts";
import {
  isRecoverySnapshotResolved,
  openCheckoutAndRecover,
  recoverWithRetries,
  SingleFlight,
} from "../lib/payment-flow.ts";
import {
  clearPaymentRecoveryContext,
  savePaymentRecoveryContext,
} from "../lib/payment-recovery-storage.ts";
import {
  buildPaymentReceipt,
  canCancelPaymentAttempt,
  canStartNewPayment,
  derivePaymentRecovery,
  isCancelPaymentConflict,
  isCheckoutConflict,
  newCheckoutIdempotencyKey,
  paymentStateResolved,
  shouldClearPaymentRecoveryContext,
  type PaymentMethod,
  type PaymentRecovery,
} from "../lib/payments.ts";
import { paymentRecoveryStore } from "../lib/secure-storage.ts";
import { useI18n, type Translate } from "../providers/i18n-provider.tsx";
import { useSession } from "../providers/session-provider.tsx";

export interface PaymentPanelProps {
  booking: Booking;
  recovery: PaymentRecovery | null;
  error: MobileApiError | null;
  loading: boolean;
  onReload: () => void;
  onRecovered: () => void;
}

export function PaymentPanel({
  booking,
  recovery,
  error,
  loading,
  onReload,
  onRecovered,
}: PaymentPanelProps) {
  const { api } = useSession();
  const { t, locale } = useI18n();

  const flight = useRef(new SingleFlight());
  const idempotencyKey = useRef<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [checkoutError, setCheckoutError] = useState<MobileApiError | null>(
    null,
  );

  const cancelAction = useAsyncAction(async (signal) => {
    const payment = recovery?.payment;
    if (!payment) return null;
    return cancelPaymentAttempt(api, payment.id, signal);
  });

  // A cancel refusal means another actor (webhook, provider, Web) already
  // moved the payment on; refetch rather than leave a stale active panel.
  const cancelError = cancelAction.error;
  useEffect(() => {
    if (isCancelPaymentConflict(cancelError)) onRecovered();
  }, [cancelError, onRecovered]);

  const issue = getIssueTag(booking.issue_tag);
  const service = getService(booking.service_id);
  const serviceDescription =
    labelFor(issue, locale) || labelFor(service, locale) || t("book.title");

  /**
   * The server's payment list is the only authority. This runs after every
   * browser outcome (success, cancel, dismiss or launch failure) and never
   * reads the returned URL or status.
   */
  async function recoverAuthoritative(bookingId: string) {
    try {
      const snapshot = await recoverWithRetries(
        async (signal) => {
          const [freshBooking, payments] = await Promise.all([
            fetchBooking(api, bookingId, signal),
            fetchBookingPayments(api, bookingId, signal),
          ]);
          return {
            recovery: derivePaymentRecovery(payments),
            bookingStatus: freshBooking.status,
          };
        },
        {
          isResolved: (snapshot) =>
            isRecoverySnapshotResolved({
              recovery: snapshot.recovery,
              bookingStatus: snapshot.bookingStatus,
            }),
        },
      );
      // Only drop the local context once the authoritative snapshot says the
      // attempt is settled or gone. An active attempt may still get its
      // webhook after this retry window ends, so it must survive a relaunch.
      if (
        shouldClearPaymentRecoveryContext(
          snapshot.recovery,
          snapshot.bookingStatus,
        )
      ) {
        await clearPaymentRecoveryContext(paymentRecoveryStore).catch(
          () => {},
        );
      }
      return snapshot;
    } finally {
      onRecovered();
    }
  }

  async function startCheckout() {
    const outcome = await flight.current.run(async () => {
      setOpening(true);
      setCheckoutError(null);
      try {
        // Stable across a retry of the same uncertain request; replaced only
        // after the server has answered with a usable checkout session.
        const key = idempotencyKey.current ?? newCheckoutIdempotencyKey();
        idempotencyKey.current = key;

        const checkout = await createCheckoutSession(api, booking.id, key);
        idempotencyKey.current = null;
        await savePaymentRecoveryContext(paymentRecoveryStore, booking.id);

        const outcome = await openCheckoutAndRecover(
          systemBrowserSession,
          checkout.checkout_url,
          () => recoverAuthoritative(booking.id),
        );
        if (outcome.recoveryError) throw outcome.recoveryError;
        if (
          outcome.browserError !== null &&
          (!outcome.recovery ||
            !paymentStateResolved(outcome.recovery.recovery))
        ) {
          throw outcome.browserError;
        }
      } catch (cause) {
        const failure = asMobileError(cause);
        setCheckoutError(failure);
        // The server already knows better than this screen: refresh instead
        // of leaving Pay/Resume on a stale active attempt.
        if (isCheckoutConflict(failure)) onRecovered();
      } finally {
        setOpening(false);
      }
    });
    return outcome.started;
  }

  function confirmCancelAttempt() {
    Alert.alert(
      t("payment.cancelAttemptTitle"),
      t("payment.cancelAttemptBody"),
      [
        { text: t("common.close"), style: "cancel" },
        {
          text: t("payment.cancelAttemptConfirm"),
          style: "destructive",
          onPress: () => {
            cancelAction.run().then((result) => {
              if (result) onRecovered();
            });
          },
        },
      ],
    );
  }

  if (error) {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.statusUnknown")} status="failed" />
        <AppText variant="heading">{t("payment.verifyError")}</AppText>
        <AppText variant="body" tone="inkSoft">
          {t(messageKeyFor(error))}
        </AppText>
        <AppText variant="caption" tone="inkFaint">
          {t("payment.verifyErrorBody")}
        </AppText>
        <Button
          label={t("payment.retry")}
          variant="secondary"
          onPress={onReload}
          loading={loading}
        />
      </Card>
    );
  }

  if (loading && !recovery) {
    return (
      <Card style={styles.card}>
        <AppText variant="caption" tone="inkFaint">
          {t("payment.loading")}
        </AppText>
      </Card>
    );
  }

  if (!recovery) return null;

  const activeError = checkoutError ?? cancelAction.error;

  if (recovery.kind === "paid" && recovery.payment) {
    const receipt = buildPaymentReceipt(
      booking,
      recovery.payment,
      serviceDescription,
    );
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.paid")} status="completed" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.paidBody")}
        </AppText>
        {receipt ? (
          <View style={styles.receipt}>
            <AppText variant="heading">{t("payment.receipt.title")}</AppText>
            <ReceiptRow
              label={t("payment.receipt.reference")}
              value={receipt.bookingReference}
            />
            <ReceiptRow
              label={t("payment.receipt.service")}
              value={receipt.serviceDescription}
            />
            {receipt.providerName ? (
              <ReceiptRow
                label={t("payment.receipt.provider")}
                value={receipt.providerName}
              />
            ) : null}
            <ReceiptRow
              label={t("payment.receipt.amount")}
              value={formatPaise(receipt.amountPaise)}
            />
            <ReceiptRow
              label={t("payment.receipt.method")}
              value={methodLabel(receipt.method, t)}
            />
            {receipt.capturedAt ? (
              <ReceiptRow
                label={t("payment.receipt.capturedAt")}
                value={`${formatDate(receipt.capturedAt, locale)} · ${formatTime(
                  receipt.capturedAt,
                  locale,
                )}`}
              />
            ) : null}
            {receipt.gatewayPaymentId ? (
              <ReceiptRow
                label={t("payment.receipt.gatewayRef")}
                value={receipt.gatewayPaymentId}
              />
            ) : null}
            <ReceiptRow
              label={t("payment.receipt.status")}
              value={receipt.status}
            />
          </View>
        ) : null}
      </Card>
    );
  }

  if (recovery.kind === "reconciliation") {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.reconciliation")} status="pending" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.reconciliationBody")}
        </AppText>
        <Button
          label={t("common.refresh")}
          variant="secondary"
          onPress={onReload}
        />
      </Card>
    );
  }

  if (recovery.kind === "refunded") {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.refunded")} status="failed" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.refundedBody")}
        </AppText>
        <Button
          label={t("common.refresh")}
          variant="secondary"
          onPress={onReload}
        />
      </Card>
    );
  }

  if (recovery.kind === "cash_waiting") {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.cashWaiting")} status="pending" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.cashWaitingBody")}
        </AppText>
      </Card>
    );
  }

  if (recovery.kind === "qr_waiting") {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.qrWaiting")} status="pending" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.qrWaitingBody")}
        </AppText>
      </Card>
    );
  }

  if (recovery.kind === "razorpay_active") {
    return (
      <Card style={styles.card}>
        <Badge label={t("payment.active")} status="pending" />
        <AppText variant="body" tone="inkSoft">
          {t("payment.resumeBody")}
        </AppText>
        <Button
          label={t("payment.resume")}
          onPress={startCheckout}
          loading={opening}
          disabled={cancelAction.loading}
        />
        {canCancelPaymentAttempt(recovery) ? (
          <Button
            label={t("payment.cancelAttempt")}
            variant="secondary"
            onPress={confirmCancelAttempt}
            loading={cancelAction.loading}
            disabled={opening}
          />
        ) : null}
        {activeError ? (
          <AppText variant="caption" tone="danger">
            {t(messageKeyFor(activeError))}
          </AppText>
        ) : null}
      </Card>
    );
  }

  if (!canStartNewPayment(booking.status, recovery)) {
    // Payment is not relevant to this booking state (searching, in progress,
    // completed without a captured row, cancelled, and so on).
    return null;
  }

  return (
    <Card style={styles.card}>
      <AppText variant="heading">{t("payment.title")}</AppText>
      <AppText variant="body" tone="inkSoft">
        {t("payment.payOnlineBody")}
      </AppText>
      <AppText variant="bodyStrong">
        {formatPaise(booking.total_paise)}
      </AppText>
      <Button
        label={t("payment.payOnline")}
        onPress={startCheckout}
        loading={opening}
      />
      {activeError ? (
        <AppText variant="caption" tone="danger">
          {t(messageKeyFor(activeError))}
        </AppText>
      ) : null}
    </Card>
  );
}

function methodLabel(method: PaymentMethod, t: Translate): string {
  switch (method) {
    case "cash":
      return t("payment.method.cash");
    case "qr":
      return t("payment.method.qr");
    default:
      return t("payment.method.razorpay");
  }
}

function ReceiptRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <AppText variant="caption" tone="inkFaint">
        {label}
      </AppText>
      <AppText variant="body" style={styles.rowValue}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
  },
  receipt: {
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  rowValue: {
    flex: 1,
    textAlign: "right",
  },
});
