import { Button, Screen, StateView } from "@clutchd/mobile-core/ui";
import { Redirect, useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useI18n } from "../src/providers/i18n-provider.tsx";
import { useSession } from "../src/providers/session-provider.tsx";

export default function EntryScreen() {
  const { snapshot, retryRestore } = useSession();
  const { t } = useI18n();
  const router = useRouter();

  if (snapshot.status === "signed_in") {
    return <Redirect href="/(app)" />;
  }

  if (snapshot.status === "restoring") {
    return (
      <Screen scroll={false}>
        <StateView kind="loading" title={t("auth.restore.title")} />
      </Screen>
    );
  }

  if (snapshot.status === "unavailable") {
    // A Keychain/Keystore failure is not the same as being offline: the saved
    // token exists but cannot be read. Say so, and always offer sign-in as the
    // documented way forward instead of trapping the customer on retry.
    const storageFailure = snapshot.error?.kind === "storage";
    return (
      <Screen scroll={false}>
        <View style={styles.stack}>
          <StateView
            kind="error"
            title={t("auth.restore.unavailable")}
            message={t(
              storageFailure
                ? "auth.restore.storageBody"
                : "auth.restore.unavailableBody",
            )}
            actionLabel={t("common.retry")}
            onAction={() => {
              retryRestore().catch(() => {
                // The snapshot already carries the failure.
              });
            }}
          />
          <Button
            label={t("auth.restore.signIn")}
            variant="secondary"
            onPress={() => router.replace("/(auth)/login")}
          />
        </View>
      </Screen>
    );
  }

  return <Redirect href="/(auth)/welcome" />;
}

const styles = StyleSheet.create({
  stack: {
    gap: 12,
  },
});
