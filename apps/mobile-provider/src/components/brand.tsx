import { StyleSheet, View } from "react-native";

import { colors, radius, spacing } from "@clutchd/mobile-core/theme";
import { AppText } from "@clutchd/mobile-core/ui";

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <View style={styles.row}>
      <View
        style={[styles.mark, compact ? styles.markCompact : null]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <AppText variant="label" tone="white">
          CD
        </AppText>
      </View>
      <View style={styles.text}>
        <AppText variant={compact ? "heading" : "title"}>ClutchD</AppText>
        {!compact ? (
          <AppText variant="caption" tone="inkSoft">
            Provider
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  mark: {
    width: 56,
    height: 56,
    borderRadius: radius.lg,
    backgroundColor: colors.royal,
    alignItems: "center",
    justifyContent: "center",
  },
  markCompact: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
  },
  text: {
    gap: 2,
  },
});
