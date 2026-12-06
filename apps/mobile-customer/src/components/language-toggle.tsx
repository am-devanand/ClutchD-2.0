import { Pressable, StyleSheet, View } from "react-native";

import { colors, radius, spacing, touchTarget } from "@clutchd/mobile-core/theme";
import { AppText } from "@clutchd/mobile-core/ui";
import type { Locale } from "@clutchd/mobile-core/i18n";

import { useI18n } from "../providers/i18n-provider.tsx";

const OPTIONS: ReadonlyArray<{ locale: Locale; labelKey: "common.english" | "common.tamil" }> = [
  { locale: "en", labelKey: "common.english" },
  { locale: "ta", labelKey: "common.tamil" },
];

export function LanguageToggle() {
  const { locale, setLocale, t } = useI18n();

  return (
    <View style={styles.row} accessibilityRole="tablist">
      {OPTIONS.map((option) => {
        const selected = locale === option.locale;
        return (
          <Pressable
            key={option.locale}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={t(option.labelKey)}
            onPress={() => setLocale(option.locale)}
            style={[styles.option, selected ? styles.selected : null]}
          >
            <AppText
              variant="label"
              tone={selected ? "white" : "inkSoft"}
            >
              {t(option.labelKey)}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignSelf: "flex-start",
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.xs,
    gap: spacing.xs,
  },
  option: {
    minHeight: touchTarget - spacing.md,
    minWidth: 64,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
  },
  selected: {
    backgroundColor: colors.royal,
  },
});
