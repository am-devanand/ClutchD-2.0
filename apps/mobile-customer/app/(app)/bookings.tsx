import type { Booking } from "@clutchd/contracts";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import { RefreshControl, StyleSheet, View } from "react-native";

import { BookingCard } from "../../src/components/booking-card.tsx";
import { ScreenHeader } from "../../src/components/screen-header.tsx";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function BookingsScreen() {
  const { api } = useSession();
  const { t } = useI18n();

  const bookings = useApiResource(
    (signal) =>
      api.get<Booking[]>("/api/v1/bookings", {
        query: { as_role: "customer", limit: 50 },
        signal,
      }),
    [],
  );

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={bookings.refreshing}
          onRefresh={bookings.reload}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader
        title={t("bookings.title")}
        subtitle={t("home.subtitle")}
      />

      {bookings.loading ? (
        <StateView kind="loading" title={t("common.loading")} />
      ) : bookings.error && !bookings.data ? (
        <StateView
          kind="error"
          title={t("bookings.loadError")}
          message={t(messageKeyFor(bookings.error))}
          actionLabel={t("common.retry")}
          onAction={bookings.reload}
        />
      ) : bookings.data && bookings.data.length > 0 ? (
        <View style={styles.list}>
          {bookings.data.map((booking) => (
            <BookingCard key={booking.id} booking={booking} />
          ))}
        </View>
      ) : (
        <StateView
          kind="empty"
          title={t("bookings.empty")}
          message={t("bookings.emptyBody")}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.md,
  },
});
