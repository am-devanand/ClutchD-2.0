import type { Booking } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  getIssueTag,
  getService,
  labelFor,
} from "@clutchd/domain";
import { Pressable, StyleSheet, View } from "react-native";

import {
  bookingReference,
  formatDate,
  formatPaise,
} from "@clutchd/mobile-core/format";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import { AppText, Badge, Button, Card } from "@clutchd/mobile-core/ui";

import { useI18n } from "../providers/i18n-provider.tsx";

export interface JobCardProps {
  booking: Booking;
  actionLabel?: string | null;
  onAction?: (() => void) | null;
  onPress?: (() => void) | null;
  note?: string | null;
  busy?: boolean;
}

export function JobCard({
  booking,
  actionLabel,
  onAction,
  onPress,
  note,
  busy = false,
}: JobCardProps) {
  const { locale, t } = useI18n();
  const service = getService(booking.service_id);
  const issue = getIssueTag(booking.issue_tag);
  const title =
    labelFor(service, locale) || labelFor(issue, locale) || t("jobs.title");

  const card = (
    <Card style={styles.card}>
      <View style={styles.header}>
        <View style={styles.title}>
          <AppText variant="bodyStrong">{title}</AppText>
          <AppText variant="caption" tone="inkFaint">
            {t("offers.booking", { id: bookingReference(booking.id) })}
          </AppText>
        </View>
        <Badge
          label={bookingStatusLabel(booking.status, locale)}
          status={booking.status}
        />
      </View>

      {booking.address ? (
        <AppText variant="caption" tone="inkSoft">
          {booking.address}
        </AppText>
      ) : null}

      {note ? (
        <AppText variant="caption" tone="inkSoft">
          {note}
        </AppText>
      ) : null}

      <View style={styles.footer}>
        <View style={styles.meta}>
          <AppText variant="caption" tone="inkFaint">
            {formatDate(booking.created_at, locale)}
          </AppText>
          <AppText variant="bodyStrong">{formatPaise(booking.total_paise)}</AppText>
        </View>
        {actionLabel && onAction ? (
          <Button
            label={actionLabel}
            onPress={onAction}
            loading={busy}
            disabled={busy}
            fullWidth={false}
            style={styles.action}
          />
        ) : null}
      </View>
    </Card>
  );

  if (!onPress) return card;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={t("jobs.action.view_job")}
      onPress={onPress}
      style={({ pressed }) => (pressed ? styles.pressed : undefined)}
    >
      {card}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
  },
  pressed: {
    opacity: 0.86,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  title: {
    flex: 1,
    gap: 2,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  meta: {
    flex: 1,
    gap: 2,
  },
  action: {
    paddingHorizontal: spacing.lg,
  },
});
