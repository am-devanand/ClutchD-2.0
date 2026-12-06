import type { Booking } from "@clutchd/contracts";
import {
  actorRoleLabel,
  bookingEventNoteLabel,
  bookingStatusLabel,
  cancellationReasonLabel,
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
import { useCallback, useEffect } from "react";
import {
  Alert,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";

import {
  cancelBooking,
  fetchBooking,
  fetchBookingEvents,
} from "../../../src/lib/booking-api.ts";
import { messageKeyFor } from "../../../src/lib/errors.ts";
import { useI18n } from "../../../src/providers/i18n-provider.tsx";
import { useSession } from "../../../src/providers/session-provider.tsx";

const TERMINAL = new Set(["completed", "cancelled", "expired"]);
const CANCELLABLE = new Set(["searching", "assigned", "en_route"]);
const POLL_MS = 15_000;

function statusMessageKey(status: string):
  | "book.detail.searchingBody"
  | "book.detail.assigned"
  | "book.detail.enRoute"
  | "book.detail.inProgress"
  | "book.detail.paymentPending"
  | "book.detail.completed"
  | "book.detail.expired"
  | null {
  switch (status) {
    case "searching":
      return "book.detail.searchingBody";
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

  const refetchBooking = booking.refetch;
  const refetchEvents = events.refetch;

  useFocusEffect(
    useCallback(() => {
      refetchBooking();
      refetchEvents();
    }, [refetchBooking, refetchEvents]),
  );

  // Poll only while the job is still moving. A terminal booking or a screen
  // the user left stops the timer; the interval is not a fake realtime feed.
  useEffect(() => {
    const status = booking.data?.status;
    if (!status || TERMINAL.has(status)) return;
    const timer = setInterval(() => {
      refetchBooking();
      refetchEvents();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [booking.data?.status, refetchBooking, refetchEvents]);

  const cancelAction = useAsyncAction(async (signal) => {
    if (!bookingId) return null;
    return cancelBooking(api, bookingId, "changed_mind", null, signal);
  });

  const reloadAll = () => {
    booking.refetch();
    events.refetch();
  };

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
  const mapKey = statusMessageKey(data.status);
  const canCancel = CANCELLABLE.has(data.status) && !cancelAction.loading;

  function confirmCancel() {
    Alert.alert(t("book.detail.cancelConfirm"), t("book.detail.cancelBody"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("book.detail.cancel"),
        style: "destructive",
        onPress: () => {
          cancelAction.run().then(() => {
            reloadAll();
          });
        },
      },
    ]);
  }

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={booking.refreshing || events.refreshing}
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
              ? t("book.detail.searching")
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

      {data.total_paise > 0 || data.service_paise > 0 ? (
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
          {data.cancellation_fee_paise > 0 ? (
            <AppText variant="caption" tone="danger">
              {t("book.detail.cancelFee", {
                amount: formatPaise(data.cancellation_fee_paise),
              })}
            </AppText>
          ) : null}
        </Card>
      ) : null}

      {data.status === "cancelled" ? (
        <Card style={styles.section}>
          <AppText variant="heading">{t("book.detail.cancelled")}</AppText>
          {data.cancel_reason ? (
            <AppText variant="body" tone="inkSoft">
              {cancellationReasonLabel(data.cancel_reason, locale)}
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

      {canCancel ? (
        <Button
          label={t("book.detail.cancel")}
          variant="danger"
          onPress={confirmCancel}
          loading={cancelAction.loading}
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
