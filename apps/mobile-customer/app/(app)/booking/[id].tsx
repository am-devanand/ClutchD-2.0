import type { Booking } from "@clutchd/contracts";
import {
  actorRoleLabel,
  bookingEventNoteLabel,
  bookingStatusLabel,
  cancellationReasonLabel,
  cancellationReasons,
  getIssueTag,
  getService,
  labelFor,
  providerKindLabel,
} from "@clutchd/domain";
import {
  bookingReference,
  formatDate,
  formatPaise,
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
} from "@clutchd/mobile-core/ui";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AppState,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";

import { PaymentPanel } from "../../../src/components/payment-panel.tsx";
import {
  cancelBooking,
  fetchBooking,
  fetchBookingEvents,
  type CancelReason,
} from "../../../src/lib/booking-api.ts";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import { fetchBookingPayments } from "../../../src/lib/payment-api.ts";
import {
  clearPaymentRecoveryContext,
  readPaymentRecoveryContext,
} from "../../../src/lib/payment-recovery-storage.ts";
import { subscribeAppStateRefresh } from "../../../src/lib/payment-flow.ts";
import {
  derivePaymentRecovery,
  shouldClearPaymentRecoveryContext,
  shouldClearStoredPaymentRecoveryContext,
} from "../../../src/lib/payments.ts";
import { paymentRecoveryStore } from "../../../src/lib/secure-storage.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

const TERMINAL = new Set(["completed", "cancelled", "expired"]);
const CANCELLABLE = new Set(["searching", "assigned", "en_route"]);
const POLL_MS = 15_000;

function statusMessageKey(
  status: string,
  isScheduled: boolean,
):
  | "book.detail.searchingBody"
  | "book.detail.searchingScheduledBody"
  | "book.detail.assigned"
  | "book.detail.enRoute"
  | "book.detail.inProgress"
  | "book.detail.paymentPending"
  | "book.detail.completed"
  | "book.detail.expired"
  | null {
  switch (status) {
    case "searching":
      // A scheduled booking may sit in ``searching`` for hours (or days) until
      // its acceptance cutoff; saying "we are sending your request" would be
      // wrong, and no provider has accepted yet.
      return isScheduled
        ? "book.detail.searchingScheduledBody"
        : "book.detail.searchingBody";
    case "assigned":
      return "book.detail.assigned";
    case "en_route":
      return "book.detail.enRoute";
    case "in_progress":
      return "book.detail.inProgress";
    case "payment_pending":
      return "book.detail.paymentPending";
    case "completed":
      return "book.detail.completed";
    case "expired":
      return "book.detail.expired";
    default:
      return null;
  }
}

export default function BookingDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const bookingId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { api } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();

  const booking = useApiResource<Booking>(
    (signal) => fetchBooking(api, bookingId ?? "", signal),
    [bookingId],
  );
  const events = useApiResource(
    (signal) => fetchBookingEvents(api, bookingId ?? "", signal),
    [bookingId],
  );
  const payments = useApiResource(
    (signal) => fetchBookingPayments(api, bookingId ?? "", signal),
    [bookingId],
  );

  const refetchBooking = booking.refetch;
  const refetchEvents = events.refetch;
  const refetchPayments = payments.refetch;

  // Tracks screen focus so the polling effect can stop on blur/unmount. A tab
  // screen stays mounted when the customer switches away, so `useEffect` alone
  // would keep polling a job nobody is looking at.
  const [focused, setFocused] = useState(false);

  // Focus, pull-to-refresh, polling and the browser return can race. One
  // guarded refresh keeps the newest server state from being overwritten by a
  // slower earlier response.
  const refreshInFlight = useRef(false);
  const reloadAll = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      await Promise.all([
        refetchBooking(),
        refetchEvents(),
        refetchPayments(),
      ]);
    } finally {
      refreshInFlight.current = false;
    }
  }, [refetchBooking, refetchEvents, refetchPayments]);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      void reloadAll();
      return () => setFocused(false);
    }, [reloadAll]),
  );

  // Poll only while the screen is focused and the job is still moving. A
  // terminal booking, a blurred tab or an unmounted screen stops the timer;
  // this interval is not a fake realtime feed.
  useEffect(() => {
    const status = booking.data?.status;
    if (!focused || !status || TERMINAL.has(status)) return;
    const timer = setInterval(() => {
      void reloadAll();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [focused, booking.data?.status, reloadAll]);

  // A payment captured while the app was backgrounded is reconciled by the
  // server; returning to the foreground only refetches its state.
  useEffect(() => {
    if (!focused) return;
    return subscribeAppStateRefresh(
      AppState,
      () => focused,
      () => {
        void reloadAll();
      },
    );
  }, [focused, reloadAll]);

  // The return route keeps the recovery context while an attempt can still
  // settle. Once this screen's authoritative polling sees a final (or absent)
  // payment state for the same booking, the context is no longer needed.
  const recoveryBooking = booking.data;
  const recoveryPayments = payments.data;
  useEffect(() => {
    if (!bookingId || !recoveryBooking || !recoveryPayments) return;
    const recovery = derivePaymentRecovery(recoveryPayments);
    if (!shouldClearPaymentRecoveryContext(recovery, recoveryBooking.status)) {
      return;
    }
    let active = true;
    void (async () => {
      const context = await readPaymentRecoveryContext(
        paymentRecoveryStore,
      ).catch(() => null);
      if (
        !active ||
        !shouldClearStoredPaymentRecoveryContext(
          context,
          bookingId,
          recovery,
          recoveryBooking.status,
        )
      ) {
        return;
      }
      await clearPaymentRecoveryContext(paymentRecoveryStore).catch(() => {});
    })();
    return () => {
      active = false;
    };
  }, [bookingId, recoveryBooking, recoveryPayments]);

  const [cancelReason, setCancelReason] = useState<CancelReason>("changed_mind");
  const [cancelPickerOpen, setCancelPickerOpen] = useState(false);

  const cancelAction = useAsyncAction(async (signal) => {
    if (!bookingId) return null;
    return cancelBooking(api, bookingId, cancelReason, null, signal);
  });

  if (!bookingId) {
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("book.detail.notFound")}
          actionLabel={t("book.detail.viewOnHome")}
          onAction={() => router.replace("/(app)")}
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
          title={t("book.detail.notFound")}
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
          title={t("book.detail.notFound")}
          actionLabel={t("book.detail.viewOnHome")}
          onAction={() => router.replace("/(app)")}
        />
      </Screen>
    );
  }

  const issue = getIssueTag(data.issue_tag);
  const service = getService(data.service_id);
  const title = labelFor(issue, locale) || labelFor(service, locale) || t("book.title");
  const recovery = payments.data ? derivePaymentRecovery(payments.data) : null;
  const isScheduledSearch =
    data.status === "searching" && Boolean(data.scheduled_at);
  const mapKey = statusMessageKey(data.status, isScheduledSearch);
  const canCancel = CANCELLABLE.has(data.status) && !cancelAction.loading;

  function openCancelPicker() {
    setCancelReason("changed_mind");
    setCancelPickerOpen(true);
  }

  function submitCancellation() {
    cancelAction.run().then((result) => {
      if (result) {
        setCancelPickerOpen(false);
        reloadAll();
      }
    });
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={
            booking.refreshing || events.refreshing || payments.refreshing
          }
          onRefresh={reloadAll}
          tintColor={colors.electric}
        />
      }
    >
      <View style={styles.header}>
        <AppText variant="caption" tone="inkFaint">
          {t("book.detail.title")} · {bookingReference(data.id)}
        </AppText>
        <Badge
          label={bookingStatusLabel(data.status, locale)}
          status={data.status}
        />
      </View>

      <AppText variant="title">{title}</AppText>

      {mapKey ? (
        <Card style={styles.section}>
          <AppText variant="heading">
            {data.status === "searching"
              ? t(
                  isScheduledSearch
                    ? "book.detail.searchingScheduled"
                    : "book.detail.searching",
                )
              : bookingStatusLabel(data.status, locale)}
          </AppText>
          <AppText variant="body" tone="inkSoft">
            {t(mapKey)}
          </AppText>
          <Button
            label={t("book.detail.refresh")}
            variant="secondary"
            onPress={reloadAll}
            loading={booking.refreshing}
          />
        </Card>
      ) : null}

      {data.provider_id ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("book.detail.provider")}</AppText>
          <AppText variant="bodyStrong">
            {data.provider_name ?? data.provider_id}
          </AppText>
          <View style={styles.providerMeta}>
            {data.provider_kind ? (
              <AppText variant="caption" tone="inkSoft">
                {providerKindLabel(data.provider_kind, locale)}
              </AppText>
            ) : null}
            {data.provider_city ? (
              <AppText variant="caption" tone="inkFaint">
                {data.provider_city}
              </AppText>
            ) : null}
            {typeof data.provider_rating === "number" &&
            data.provider_rating > 0 ? (
              <AppText variant="caption" tone="inkFaint">
                ★ {data.provider_rating.toFixed(1)}
              </AppText>
            ) : null}
          </View>
          <AppText variant="caption" tone="inkFaint">
            {t("book.detail.liveUnavailable")}
          </AppText>
        </Card>
      ) : null}

      <Card style={styles.section}>
        <AppText variant="heading">{t("book.summary")}</AppText>
        {data.address ? (
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.summary.address")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {data.address}
            </AppText>
          </View>
        ) : null}
        {data.scheduled_at ? (
          <AppText variant="caption" tone="inkSoft">
            {t("book.detail.scheduledFor", {
              when: `${formatDate(data.scheduled_at, locale)} · ${formatTime(
                data.scheduled_at,
                locale,
              )}`,
            })}
          </AppText>
        ) : null}
        {data.description ? (
          <AppText variant="body" tone="inkSoft">
            {data.description}
          </AppText>
        ) : null}
      </Card>

      {data.total_paise > 0 ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("book.detail.total")}</AppText>
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.estimate.service")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {formatPaise(data.service_paise)}
            </AppText>
          </View>
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.estimate.distance")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {formatPaise(data.distance_fee_paise)}
            </AppText>
          </View>
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.estimate.convenience")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {formatPaise(data.convenience_fee_paise)}
            </AppText>
          </View>
          {data.cancellation_fee_paise > 0 ? (
            <View style={styles.row}>
              <AppText variant="caption" tone="inkFaint">
                {t("book.detail.cancelFeeLine")}
              </AppText>
              <AppText variant="body" style={styles.rowValue}>
                {formatPaise(data.cancellation_fee_paise)}
              </AppText>
            </View>
          ) : null}
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.detail.subtotal")}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {formatPaise(data.subtotal_paise)}
            </AppText>
          </View>
          <View style={styles.row}>
            <AppText variant="caption" tone="inkFaint">
              {t("book.estimate.gst", { rate: data.gst_rate_bp / 100 })}
            </AppText>
            <AppText variant="body" style={styles.rowValue}>
              {formatPaise(data.gst_paise)}
            </AppText>
          </View>
          <View style={styles.row}>
            <AppText variant="bodyStrong">{t("book.estimate.total")}</AppText>
            <AppText variant="bodyStrong" style={styles.rowValue}>
              {formatPaise(data.total_paise)}
            </AppText>
          </View>
        </Card>
      ) : null}

      <PaymentPanel
        booking={data}
        recovery={recovery}
        error={payments.error}
        loading={payments.loading || payments.refreshing}
        onReload={reloadAll}
        onRecovered={reloadAll}
      />

      {data.status === "cancelled" ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("book.detail.cancelled")}</AppText>
          {data.cancel_reason ? (
            <AppText variant="body" tone="inkSoft">
              {cancellationReasonLabel(data.cancel_reason, locale)}
            </AppText>
          ) : null}
          {data.cancellation_fee_paise > 0 ? (
            <AppText variant="caption" tone="danger">
              {t("book.detail.cancelFee", {
                amount: formatPaise(data.cancellation_fee_paise),
              })}
            </AppText>
          ) : null}
          {cancelAction.loading ? (
            <AppText variant="caption" tone="inkFaint">
              {t("common.loading")}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      <Card style={styles.section}>
        <AppText variant="heading">{t("book.detail.timeline")}</AppText>
        {events.loading && !events.data ? (
          <AppText variant="caption" tone="inkFaint">
            {t("common.loading")}
          </AppText>
        ) : events.data && events.data.length > 0 ? (
          <View style={styles.timeline}>
            {events.data.map((event) => {
              const label = event.to_status
                ? bookingStatusLabel(event.to_status, locale)
                : bookingEventNoteLabel(event.note, locale);
              return (
                <View key={event.id} style={styles.event}>
                  <View style={styles.dot} />
                  <View style={styles.eventBody}>
                    <AppText variant="bodyStrong">{label}</AppText>
                    <AppText variant="caption" tone="inkFaint">
                      {actorRoleLabel(event.actor_role, locale)} ·{" "}
                      {formatTime(event.created_at, locale)}
                    </AppText>
                  </View>
                </View>
              );
            })}
          </View>
        ) : (
          <AppText variant="caption" tone="inkFaint">
            {t("book.detail.noEvents")}
          </AppText>
        )}
      </Card>

      {canCancel && cancelPickerOpen ? (
        <Card style={styles.section}>
          <AppText variant="heading">
            {t("book.detail.cancelReasonTitle")}
          </AppText>
          <View style={styles.reasons} accessibilityRole="radiogroup">
            {cancellationReasons.map((reason) => {
              const selected = cancelReason === reason.id;
              return (
                <Pressable
                  key={reason.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={labelFor(reason, locale)}
                  onPress={() => setCancelReason(reason.id as CancelReason)}
                  style={[styles.reason, selected ? styles.reasonSelected : null]}
                >
                  <AppText variant="body" style={styles.reasonText}>
                    {labelFor(reason, locale)}
                  </AppText>
                  {selected ? (
                    <AppText variant="label" tone="inkSoft">
                      ✓
                    </AppText>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
          <View style={styles.cancelActions}>
            <Button
              label={t("common.close")}
              variant="secondary"
              onPress={() => setCancelPickerOpen(false)}
              disabled={cancelAction.loading}
              fullWidth={false}
              style={styles.flex}
            />
            <Button
              label={t("book.detail.cancel")}
              variant="danger"
              onPress={submitCancellation}
              loading={cancelAction.loading}
              fullWidth={false}
              style={styles.flex}
            />
          </View>
        </Card>
      ) : null}

      {canCancel && !cancelPickerOpen ? (
        <Button
          label={t("book.detail.cancel")}
          variant="danger"
          onPress={openCancelPicker}
        />
      ) : null}
      {cancelAction.error ? (
        <AppText variant="caption" tone="danger">
          {t(messageKeyFor(cancelAction.error))}
        </AppText>
      ) : null}

      <Button
        label={t("book.detail.viewOnHome")}
        variant="secondary"
        onPress={() => router.replace("/(app)")}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  section: {
    gap: spacing.sm,
  },
  flex: {
    flex: 1,
  },
  reasons: {
    gap: spacing.sm,
  },
  reason: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
  },
  reasonSelected: {
    borderColor: colors.electric,
    backgroundColor: colors.electricSoft,
  },
  reasonText: {
    flex: 1,
  },
  cancelActions: {
    flexDirection: "row",
    gap: spacing.md,
  },
  providerMeta: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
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
  timeline: {
    gap: spacing.md,
  },
  event: {
    flexDirection: "row",
    gap: spacing.md,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginTop: 6,
    backgroundColor: colors.electric,
  },
  eventBody: {
    flex: 1,
    gap: 2,
  },
});
