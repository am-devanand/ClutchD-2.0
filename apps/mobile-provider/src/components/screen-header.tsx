import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { spacing } from "@clutchd/mobile-core/theme";
import { AppText } from "@clutchd/mobile-core/ui";

export interface ScreenHeaderProps {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}

export function ScreenHeader({ title, subtitle, right }: ScreenHeaderProps) {
  return (
    <View style={styles.row}>
      <View style={styles.text}>
        <AppText variant="title">{title}</AppText>
        {subtitle ? (
          <AppText variant="body" tone="inkSoft">
            {subtitle}
          </AppText>
        ) : null}
      </View>
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  text: {
    flex: 1,
    gap: spacing.xs,
  },
});
