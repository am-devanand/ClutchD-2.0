import { colors } from "@clutchd/mobile-core/theme";
import { Redirect, Stack } from "expo-router";

import { ProviderProvider } from "../../src/providers/provider-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function AppLayout() {
  const { snapshot } = useSession();

  if (snapshot.status === "restoring") {
    return <Redirect href="/" />;
  }
  if (snapshot.status !== "signed_in") {
    return <Redirect href="/(auth)/welcome" />;
  }

  return (
    <ProviderProvider>
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: colors.paper },
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="job/[id]" />
        <Stack.Screen
          name="capability"
          options={{ presentation: "modal", animation: "slide_from_bottom" }}
        />
        <Stack.Screen
          name="kyc"
          options={{ presentation: "modal", animation: "slide_from_bottom" }}
        />
      </Stack>
    </ProviderProvider>
  );
}
