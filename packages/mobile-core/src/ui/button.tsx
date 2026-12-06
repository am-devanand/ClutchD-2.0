import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import { colors, radius, spacing, touchTarget } from "../theme/index.ts";
import { AppText } from "./text.tsx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityHint?: string;
  testID?: string;
}

const SURFACES: Record<
  ButtonVariant,
  { background: string; border: string; text: "white" | "electric" | "royal" }
> = {
  primary: {
    background: colors.electric,
    border: colors.electric,
    text: "white",
  },
  secondary: {
    background: colors.surface,
    border: colors.lineStrong,
    text: "royal",
  },
  ghost: {
    background: colors.transparent,
    border: colors.transparent,
    text: "electric",
  },
  danger: {
    background: colors.danger,
    border: colors.danger,
    text: "white",
  },
};

export function Button({
  label,
  onPress,
  variant = "primary",
  loading = false,
  disabled = false,
  fullWidth = true,
  icon,
  style,
  accessibilityHint,
  testID,
}: ButtonProps) {
  const surface = SURFACES[variant];
  const isDisabled = disabled || loading;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: surface.background,
          borderColor: surface.border,
          opacity: isDisabled ? 0.55 : pressed ? 0.82 : 1,
          width: fullWidth ? "100%" : undefined,
        },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          color={surface.text === "white" ? colors.white : colors.electric}
        />
      ) : (
        <View style={styles.content}>
          {icon}
          <AppText variant="label" tone={surface.text}>
            {label}
          </AppText>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: touchTarget,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
});
