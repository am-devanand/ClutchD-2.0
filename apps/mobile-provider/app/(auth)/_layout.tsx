import { colors } from "@clutchd/mobile-core/theme";
import { Redirect, Stack } from "expo-router";

import { useSession } from "../../src/providers/session-provider.tsx";

export default function AuthLayout() {
  const { snapshot } = useSession();

  if (snapshot.status === "signed_in") {
    return <Redirect href="/(app)" />;
  }

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.paper },
      }}
    />
  );
}
