import {
  ActivityIndicator,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { colors, radius, spacing } from "../theme/index.ts";
import { Button } from "./button.tsx";
import { AppText } from "./text.tsx";

export type StateKind = "loading" | "empty" | "error";

export interface StateViewProps {
  kind: StateKind;
  title: string;
  message?: string | null;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Loading, empty and error presentation used consistently across both apps.
 * The container is announced as one accessible group so screen-reader users
 * hear the state before the retry action.
 */
export function StateView({
  kind,
  title,
  message,
  actionLabel,
  onAction,
  style,
  testID,
}: StateViewProps) {
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="summary"
      accessibilityLabel={[title, message].filter(Boolean).join(". ")}
      style={[styles.container, style]}
    >
      {kind === "loading" ? (
        <ActivityIndicator color={colors.electric} size="large" />
      ) : null}
      <AppText variant="heading" align="center">
        {title}
      </AppText>
      {message ? (
        <AppText variant="body" tone="inkSoft" align="center">
          {message}
        </AppText>
      ) : null}
      {actionLabel && onAction ? (
        <Button
          label={actionLabel}
          onPress={onAction}
          variant={kind === "error" ? "secondary" : "primary"}
          fullWidth={false}
          style={styles.action}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  action: {
    paddingHorizontal: spacing.xl,
  },
});
