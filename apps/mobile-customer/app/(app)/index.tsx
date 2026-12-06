import type { Booking, Vehicle } from "@clutchd/contracts";
import { labelFor, serviceCategories } from "@clutchd/domain";
import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useApiResource } from "@clutchd/mobile-core/hooks";
import { useRouter } from "expo-router";
import { RefreshControl, StyleSheet, View } from "react-native";

import { BookingCard } from "../../src/components/booking-card.tsx";
import { LanguageToggle } from "../../src/components/language-toggle.tsx";
import { ScreenHeader } from "../../src/components/screen-header.tsx";
import { VehicleCard } from "../../src/components/vehicle-card.tsx";
import { findActiveBooking } from "../../src/lib/bookings.ts";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function HomeScreen() {
  const { api, snapshot } = useSession();
  const { t, locale } = useI18n();
  const router = useRouter();

  const bookings = useApiResource(
    (signal) =>
      api.get<Booking[]>("/api/v1/bookings", {
        query: { as_role: "customer", limit: 5 },
        signal,
      }),
    [],
  );
  const vehicles = useApiResource(
    (signal) => api.get<Vehicle[]>("/api/v1/vehicles", { signal }),
    [],
  );

  const firstName = snapshot.user?.fullName?.trim().split(/\s+/)[0] ?? "";
  const activeBooking = bookings.data ? findActiveBooking(bookings.data) : null;
  const recentBookings = bookings.data?.slice(0, 3) ?? [];
  const featuredServices = serviceCategories.slice(0, 4);

  const reloadAll = () => {
    bookings.reload();
    vehicles.reload();
  };

  const loadError = bookings.error ?? vehicles.error;
  const loading = bookings.loading && vehicles.loading;

  return (
    <Screen
      refreshControl={
        <RefreshControl
          refreshing={bookings.refreshing || vehicles.refreshing}
          onRefresh={reloadAll}
          tintColor={colors.electric}
        />
      }
    >
      <ScreenHeader
        title={t("home.greeting", { name: firstName || "there" })}
        subtitle={t("home.subtitle")}
        right={<LanguageToggle />}
      />

      <Button
        label={t("book.title")}
        onPress={() => router.push("/(app)/book")}
        testID="home-book-service"
      />

      {loading ? (
        <StateView kind="loading" title={t("common.loading")} />
      ) : loadError && !bookings.data && !vehicles.data ? (
        <StateView
          kind="error"
          title={t("common.error")}
          message={t(messageKeyFor(loadError))}
          actionLabel={t("common.retry")}
          onAction={reloadAll}
        />
      ) : (
        <>
          <View style={styles.section}>
            <AppText variant="heading">{t("home.activeBooking")}</AppText>
            {activeBooking ? (
              <BookingCard booking={activeBooking} />
            ) : (
              <Card style={styles.emptyCard}>
                <AppText variant="bodyStrong">
                  {t("home.noActiveBooking")}
                </AppText>
                <AppText variant="caption" tone="inkSoft">
                  {t("home.noActiveBookingBody")}
                </AppText>
              </Card>
            )}
          </View>

          <View style={styles.section}>
            <AppText variant="heading">{t("home.services")}</AppText>
            <View style={styles.grid}>
              {featuredServices.map((category) => (
                <View key={category.id} style={styles.serviceCard}>
                  <AppText variant="bodyStrong">
                    {labelFor(category, locale)}
                  </AppText>
                  <AppText variant="caption" tone="inkFaint">
                    {category.services.length} services
                  </AppText>
                </View>
              ))}
            </View>
          </View>

          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <AppText variant="heading">{t("home.vehicles")}</AppText>
              <Button
                label={t("home.addVehicle")}
                variant="ghost"
                fullWidth={false}
                onPress={() => router.push("/(app)/vehicles")}
              />
            </View>
            {vehicles.data && vehicles.data.length > 0 ? (
              <View style={styles.list}>
                {vehicles.data.slice(0, 2).map((vehicle) => (
                  <VehicleCard key={vehicle.id} vehicle={vehicle} />
                ))}
              </View>
            ) : (
              <Card style={styles.emptyCard}>
                <AppText variant="bodyStrong">{t("home.noVehicles")}</AppText>
                <AppText variant="caption" tone="inkSoft">
                  {t("home.noVehiclesBody")}
                </AppText>
                <Button
                  label={t("home.addVehicle")}
                  variant="secondary"
                  onPress={() => router.push("/(app)/vehicles")}
                />
              </Card>
            )}
          </View>

          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <AppText variant="heading">
                {t("home.recentBookings")}
              </AppText>
              {recentBookings.length > 0 ? (
                <Button
                  label={t("home.viewBookings")}
                  variant="ghost"
                  fullWidth={false}
                  onPress={() => router.push("/(app)/bookings")}
                />
              ) : null}
            </View>
            {recentBookings.length > 0 ? (
              <View style={styles.list}>
                {recentBookings.map((booking) => (
                  <BookingCard key={booking.id} booking={booking} />
                ))}
              </View>
            ) : (
              <Card style={styles.emptyCard}>
                <AppText variant="bodyStrong">{t("bookings.empty")}</AppText>
                <AppText variant="caption" tone="inkSoft">
                  {t("bookings.emptyBody")}
                </AppText>
              </Card>
            )}
          </View>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.md,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
  },
  serviceCard: {
    flexGrow: 1,
    flexBasis: "45%",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.md,
    gap: spacing.xs,
  },
  list: {
    gap: spacing.md,
  },
  emptyCard: {
    gap: spacing.sm,
  },
});
