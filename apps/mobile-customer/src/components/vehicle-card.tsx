import type { Vehicle } from "@clutchd/contracts";
import {
  formatIndianPlate,
  fuelTypeLabel,
  transmissionLabel,
} from "@clutchd/domain";
import { StyleSheet, View } from "react-native";

import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import { AppText } from "@clutchd/mobile-core/ui";

import { useI18n } from "../providers/i18n-provider.tsx";

export function VehicleCard({ vehicle }: { vehicle: Vehicle }) {
  const { locale } = useI18n();
  const name = vehicle.nickname || `${vehicle.make} ${vehicle.model}`;
  const details = [
    fuelTypeLabel(vehicle.fuel_type, locale),
    transmissionLabel(vehicle.transmission, locale),
    vehicle.year ? String(vehicle.year) : null,
  ].filter(Boolean);

  return (
    <View style={styles.card}>
      <View style={styles.badge}>
        <AppText variant="overline" tone="royal">
          {formatIndianPlate(vehicle.plate)}
        </AppText>
      </View>
      <View style={styles.text}>
        <AppText variant="bodyStrong">{name}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {details.join(" · ") || vehicle.plate}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.md,
  },
  badge: {
    backgroundColor: colors.ice,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  text: {
    flex: 1,
    gap: 2,
  },
});
