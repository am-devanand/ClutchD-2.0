import type { Booking } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  getIssueTag,
  getService,
  labelFor,
} from "@clutchd/domain";
import {
  bookingReference,
  formatDate,
  formatPaise,
} from "@clutchd/mobile-core/format";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import { AppText, Badge, Button, Card } from "@clutchd/mobile-core/ui";
import { Pressable, StyleSheet, View } from "react-native";

import { jobCardA11y } from "../lib/job-card-a11y.ts";
import { useI18n } from "../providers/i18n-provider.tsx";

export interface JobCardProps {
  booking: Booking;
  actionLabel?: string | null;
  actionHint?: string | null;
  onAction?: (() => void) | null;
  onPress?: (() => void) | null;
  note?: string | null;
  busy?: boolean;
}

export function JobCard({
  booking,
  actionLabel,
  actionHint,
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
  const a11y = jobCardA11y({
    title,
    reference: bookingReference(booking.id),
    cardHint: t("jobs.a11y.openJob"),
    actionLabel,
    actionHint,
  });

  const body = (
    <>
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
      </View>
    </>
  );

  return (
    <Card style={styles.card}>
      {onPress ? (
        <Pressable
          accessibilityRole={a11y.card.role}
          accessibilityLabel={a11y.card.label}
          accessibilityHint={a11y.card.hint}
          onPress={onPress}
          style={({ pressed }) => (pressed ? styles.pressed : undefined)}
        >
          <View style={styles.body}>{body}</View>
        </Pressable>
      ) : (
        <View style={styles.body}>{body}</View>
      )}

      {actionLabel && onAction && a11y.action ? (
        <Button
          label={actionLabel}
          onPress={onAction}
          accessibilityHint={a11y.action.hint}
          loading={busy}
          disabled={busy}
          fullWidth={false}
          style={styles.action}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
  },
  body: {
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
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingTop: spacing.md,
  },
  meta: {
    gap: 2,
  },
  action: {
    alignSelf: "flex-end",
    paddingHorizontal: spacing.lg,
  },
});
