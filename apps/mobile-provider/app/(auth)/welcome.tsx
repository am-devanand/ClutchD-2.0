import { spacing } from "@clutchd/mobile-core/theme";
import { AppText, Button, Card, Screen } from "@clutchd/mobile-core/ui";
import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { Brand } from "../../src/components/brand.tsx";
import { LanguageToggle } from "../../src/components/language-toggle.tsx";
import { useI18n } from "../../src/providers/i18n-provider.tsx";

export default function WelcomeScreen() {
  const router = useRouter();
  const { t } = useI18n();

  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Brand />
        <LanguageToggle />
      </View>

      <View style={styles.hero}>
        <AppText variant="display">{t("auth.welcome.title")}</AppText>
        <AppText variant="body" tone="inkSoft">
          {t("auth.welcome.subtitle")}
        </AppText>
      </View>

      <Card style={styles.actions}>
        <Button
          label={t("auth.welcome.signIn")}
          onPress={() => router.push("/(auth)/login")}
        />
        <Button
          label={t("auth.welcome.createAccount")}
          variant="secondary"
          onPress={() => router.push("/(auth)/register")}
        />
      </Card>

      <AppText variant="caption" tone="inkFaint" align="center">
        {t("common.tagline")}
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    justifyContent: "space-between",
    paddingVertical: spacing.xxl,
  },
  top: {
    gap: spacing.lg,
  },
  hero: {
    gap: spacing.md,
    marginTop: spacing.xxl,
  },
  actions: {
    gap: spacing.md,
  },
});
