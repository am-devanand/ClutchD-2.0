import type { Booking } from "@clutchd/contracts";
import {
  bookingStatusLabel,
  getIssueTag,
  getService,
  labelFor,
} from "@clutchd/domain";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";

import { colors, spacing } from "@clutchd/mobile-core/theme";
import { AppText, Badge, Card } from "@clutchd/mobile-core/ui";
import type { Locale } from "@clutchd/mobile-core/i18n";

import { formatDate, formatPaise, bookingReference } from "../lib/format.ts";
import { useI18n } from "../providers/i18n-provider.tsx";

export function BookingCard({ booking }: { booking: Booking }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const service = getService(booking.service_id);
  const issue = getIssueTag(booking.issue_tag);
  const title =
    labelFor(service, locale) || labelFor(issue, locale) || t("bookings.service");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("bookings.openBooking", { title })}
      onPress={() =>
        router.push({
          pathname: "/(app)/booking/[id]",
          params: { id: booking.id },
        })
      }
    >
      <Card style={styles.card}>
        <View style={styles.header}>
          <View style={styles.title}>
            <AppText variant="bodyStrong">{title}</AppText>
            <AppText variant="caption" tone="inkFaint">
              {t("bookings.bookingRef", {
                id: bookingReference(booking.id),
              })}
            </AppText>
          </View>
          <Badge
            label={bookingStatusLabel(booking.status, locale)}
            status={booking.status}
          />
        </View>
        <View style={styles.footer}>
          <AppText variant="caption" tone="inkSoft">
            {t("bookings.created", {
              date: formatDate(booking.created_at, locale as Locale),
            })}
          </AppText>
          {booking.total_paise > 0 ? (
            <AppText variant="bodyStrong">
              {formatPaise(booking.total_paise)}
            </AppText>
          ) : (
            <AppText variant="caption" tone="inkFaint">
              {t("bookings.notQuoted")}
            </AppText>
          )}
        </View>
      </Card>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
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
});
