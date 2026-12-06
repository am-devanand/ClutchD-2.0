import { StyleSheet, View } from "react-native";

import { radius, spacing, statusTone } from "../theme/index.ts";
import { AppText } from "./text.tsx";

export interface BadgeProps {
  label: string;
  status?: string;
  testID?: string;
}

export function Badge({ label, status = "", testID }: BadgeProps) {
  const tone = statusTone(status);
  return (
    <View
      testID={testID}
      style={[styles.badge, { backgroundColor: tone.background }]}
    >
      <AppText variant="overline" style={{ color: tone.foreground }}>
        {label.toUpperCase()}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: "flex-start",
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
});
