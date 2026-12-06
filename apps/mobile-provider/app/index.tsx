import { StateView } from "@clutchd/mobile-core/ui";
import { Redirect } from "expo-router";

import { useI18n } from "../src/providers/i18n-provider.tsx";
import { useSession } from "../src/providers/session-provider.tsx";
import { Screen } from "@clutchd/mobile-core/ui";

export default function EntryScreen() {
  const { snapshot, retryRestore } = useSession();
  const { t } = useI18n();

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
    return (
      <Screen scroll={false}>
        <StateView
          kind="error"
          title={t("auth.restore.unavailable")}
          message={t("auth.restore.unavailableBody")}
          actionLabel={t("common.retry")}
          onAction={() => {
            retryRestore().catch(() => {
              // The snapshot already carries the failure.
            });
          }}
        />
      </Screen>
    );
  }

  return <Redirect href="/(auth)/welcome" />;
}
