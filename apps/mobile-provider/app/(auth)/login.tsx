import { asMobileError } from "@clutchd/mobile-core/api";
import { spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  TextField,
} from "@clutchd/mobile-core/ui";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Brand } from "../../src/components/brand.tsx";
import { LanguageToggle } from "../../src/components/language-toggle.tsx";
import { messageKeyFor } from "../../src/lib/errors.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function LoginScreen() {
  const router = useRouter();
  const { signIn } = useSession();
  const { t } = useI18n();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    setError(null);
    if (!email.trim() || !password) {
      setError(t("errors.validation_error"));
      return;
    }
    setSubmitting(true);
    try {
      await signIn(email, password);
      router.replace("/(app)");
    } catch (cause) {
      setError(t(messageKeyFor(asMobileError(cause))));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Screen contentStyle={styles.content}>
      <View style={styles.top}>
        <Brand compact />
        <LanguageToggle />
      </View>

      <View style={styles.heading}>
        <AppText variant="title">{t("auth.login.title")}</AppText>
        <AppText variant="body" tone="inkSoft">
          {t("auth.login.subtitle")}
        </AppText>
      </View>

      <Card style={styles.form}>
        <TextField
          label={t("auth.login.email")}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          placeholder="you@example.com"
        />
        <TextField
          label={t("auth.login.password")}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="current-password"
          textContentType="password"
        />

        {error ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </AppText>
        ) : null}

        <Button
          label={t("auth.login.submit")}
          onPress={handleSubmit}
          loading={submitting}
          disabled={submitting}
        />
      </Card>

      <Pressable
        accessibilityRole="link"
        onPress={() => router.push("/(auth)/register")}
        style={styles.link}
      >
        <AppText variant="caption" tone="inkSoft">
          {t("auth.login.noAccount")}{" "}
          <AppText variant="caption" tone="electric">
            {t("auth.login.createAccount")}
          </AppText>
        </AppText>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
  },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  heading: {
    gap: spacing.xs,
  },
  form: {
    gap: spacing.lg,
  },
  link: {
    alignItems: "center",
    paddingVertical: spacing.md,
    minHeight: 48,
    justifyContent: "center",
  },
});
