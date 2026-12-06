import Constants from "expo-constants";
import { colors, spacing } from "@clutchd/mobile-core/theme";
import {
  AppText,
  Button,
  Card,
  Screen,
  StateView,
} from "@clutchd/mobile-core/ui";
import { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";

import { LanguageToggle } from "../../src/components/language-toggle.tsx";
import { ScreenHeader } from "../../src/components/screen-header.tsx";
import { initials } from "../../src/lib/format.ts";
import { enablePushNotifications } from "../../src/lib/push.ts";
import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

type PushState = "idle" | "working" | "enabled" | "denied" | "unavailable";

export default function AccountScreen() {
  const { api, snapshot, signOut } = useSession();
  const { t } = useI18n();
  const [pushState, setPushState] = useState<PushState>("idle");

  const user = snapshot.user;

  async function handleEnablePush() {
    setPushState("working");
    const outcome = await enablePushNotifications(api);
    if (outcome.status === "registered") setPushState("enabled");
    else if (outcome.status === "denied") setPushState("denied");
    else setPushState("unavailable");
  }

  function confirmSignOut() {
    Alert.alert(t("account.signOut"), t("account.signOutConfirm"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("account.signOut"),
        style: "destructive",
        onPress: () => {
          signOut().catch(() => {
            // Local state is cleared even when server revocation fails.
          });
        },
      },
    ]);
  }

  if (!user) {
    return (
      <Screen scroll={false}>
        <StateView kind="loading" title={t("common.loading")} />
      </Screen>
    );
  }

  return (
    <Screen>
      <ScreenHeader title={t("account.title")} />

      <Card style={styles.profile}>
        <View style={styles.identity}>
          <View style={styles.avatar}>
            <AppText variant="heading" tone="white">
              {initials(user.fullName)}
            </AppText>
          </View>
          <View style={styles.identityText}>
            <AppText variant="bodyStrong">{user.fullName}</AppText>
            <AppText variant="caption" tone="inkSoft">
              {user.email}
            </AppText>
            {user.phone ? (
              <AppText variant="caption" tone="inkFaint">
                {user.phone}
              </AppText>
            ) : null}
          </View>
        </View>
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.language")}</AppText>
        <LanguageToggle />
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.notifications")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {pushState === "enabled"
            ? t("account.notificationsEnabled")
            : pushState === "denied"
              ? t("account.notificationsDenied")
              : pushState === "unavailable"
                ? t("account.notificationsUnavailable")
                : t("account.enableNotifications")}
        </AppText>
        <Button
          label={t("account.enableNotifications")}
          variant="secondary"
          onPress={handleEnablePush}
          loading={pushState === "working"}
          disabled={pushState === "working"}
        />
      </Card>

      <Card style={styles.section}>
        <AppText variant="heading">{t("account.deleteAccount")}</AppText>
        <AppText variant="caption" tone="inkSoft">
          {t("account.deleteAccountNote")}
        </AppText>
      </Card>

      <Button
        label={t("account.signOut")}
        variant="danger"
        onPress={confirmSignOut}
      />

      <AppText variant="caption" tone="inkFaint" align="center">
        {t("account.version", {
          version: Constants.expoConfig?.version ?? "0.1.0",
        })}
      </AppText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  profile: {
    gap: spacing.md,
  },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.royal,
    alignItems: "center",
    justifyContent: "center",
  },
  identityText: {
    flex: 1,
    gap: 2,
  },
  section: {
    gap: spacing.md,
  },
});
