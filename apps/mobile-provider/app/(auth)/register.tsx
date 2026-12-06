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

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function RegisterScreen() {
  const router = useRouter();
  const { signUp } = useSession();
  const { t, locale } = useI18n();

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    setError(null);

    if (!EMAIL_PATTERN.test(email.trim())) {
      setError(t("auth.register.emailInvalid"));
      return;
    }
    if (password.length < 10) {
      setError(t("auth.register.passwordTooShort"));
      return;
    }
    if (password !== confirmPassword) {
      setError(t("auth.register.passwordMismatch"));
      return;
    }
    if (fullName.trim().length < 2) {
      setError(t("errors.validation_error"));
      return;
    }

    setSubmitting(true);
    try {
      await signUp({
        email,
        password,
        fullName,
        phone: phone.trim() || null,
        locale,
      });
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
        <AppText variant="title">{t("auth.register.title")}</AppText>
        <AppText variant="body" tone="inkSoft">
          {t("auth.register.subtitle")}
        </AppText>
      </View>

      <Card style={styles.form}>
        <TextField
          label={t("auth.register.fullName")}
          value={fullName}
          onChangeText={setFullName}
          autoComplete="name"
          textContentType="name"
        />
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
          label={`${t("auth.register.phone")} (${t("common.optional")})`}
          value={phone}
          onChangeText={setPhone}
          autoComplete="tel"
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          placeholder="+91"
        />
        <TextField
          label={t("auth.login.password")}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          hint={t("auth.register.passwordHint")}
        />
        <TextField
          label={t("auth.register.confirmPassword")}
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
        />

        {error ? (
          <AppText variant="caption" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </AppText>
        ) : null}

        <Button
          label={t("auth.register.submit")}
          onPress={handleSubmit}
          loading={submitting}
          disabled={submitting}
        />
      </Card>

      <Pressable
        accessibilityRole="link"
        onPress={() => router.push("/(auth)/login")}
        style={styles.link}
      >
        <AppText variant="caption" tone="inkSoft">
          {t("auth.register.haveAccount")}{" "}
          <AppText variant="caption" tone="electric">
            {t("auth.register.signIn")}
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
