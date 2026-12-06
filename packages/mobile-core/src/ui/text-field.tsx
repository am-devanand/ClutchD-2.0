import { forwardRef, type ComponentRef } from "react";
import {
  StyleSheet,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";

import { colors, radius, spacing, touchTarget } from "../theme/index.ts";
import { AppText } from "./text.tsx";

export interface TextFieldProps extends TextInputProps {
  label: string;
  error?: string | null;
  hint?: string | null;
}

export const TextField = forwardRef<ComponentRef<typeof TextInput>, TextFieldProps>(
  function TextField(
    { label, error, hint, style, accessibilityLabel, ...rest },
    ref,
  ) {
    const describedBy = error ?? hint ?? undefined;
    return (
      <View style={styles.wrapper}>
        <AppText variant="label" tone="inkSoft">
          {label}
        </AppText>
        <TextInput
          ref={ref}
          accessibilityLabel={accessibilityLabel ?? label}
          accessibilityHint={describedBy}
          placeholderTextColor={colors.inkFaint}
          style={[
            styles.input,
            error ? styles.inputError : null,
            style,
          ]}
          {...rest}
        />
        {error ? (
          <AppText
            variant="caption"
            tone="danger"
            accessibilityLiveRegion="polite"
          >
            {error}
          </AppText>
        ) : hint ? (
          <AppText variant="caption" tone="inkFaint">
            {hint}
          </AppText>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  wrapper: {
    gap: spacing.xs,
  },
  input: {
    minHeight: touchTarget,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    color: colors.ink,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    fontSize: 16,
  },
  inputError: {
    borderColor: colors.danger,
  },
});
