import { colors } from "@clutchd/mobile-core/theme";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { configureNotifications } from "../src/lib/push.ts";
import { I18nProvider } from "../src/providers/i18n-provider.tsx";
import { SessionProvider } from "../src/providers/session-provider.tsx";

export default function RootLayout() {
  useEffect(() => {
    configureNotifications().catch(() => {
      // Notification setup must never block app launch; the Account screen
      // reports configuration problems when the user enables push.
    });
  }, []);

  return (
    <SafeAreaProvider>
      <I18nProvider>
        <SessionProvider>
          <StatusBar style="dark" />
          <Stack
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: colors.paper },
            }}
          />
        </SessionProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
