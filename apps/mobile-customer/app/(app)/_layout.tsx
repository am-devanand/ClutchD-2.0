import { Ionicons } from "@expo/vector-icons";
import { colors } from "@clutchd/mobile-core/theme";
import { Screen, StateView } from "@clutchd/mobile-core/ui";
import { Redirect, Tabs } from "expo-router";

import { useI18n } from "../../src/providers/i18n-provider.tsx";
import { useSession } from "../../src/providers/session-provider.tsx";

export default function AppLayout() {
  const { snapshot } = useSession();
  const { t } = useI18n();

  if (snapshot.status === "restoring") {
    // A cold-start deep link (clutchd-customer://payment/return) must survive
    // session restore; redirecting to the entry screen would drop it.
    return (
      <Screen scroll={false}>
        <StateView kind="loading" title={t("auth.restore.title")} />
      </Screen>
    );
  }
  if (snapshot.status !== "signed_in") {
    return <Redirect href="/(auth)/welcome" />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.electric,
        tabBarInactiveTintColor: colors.inkFaint,
        tabBarHideOnKeyboard: true,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.line,
        },
        tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("tabs.home"),
          tabBarAccessibilityLabel: t("tabs.home"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "home" : "home-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="bookings"
        options={{
          title: t("tabs.bookings"),
          tabBarAccessibilityLabel: t("tabs.bookings"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "calendar" : "calendar-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="vehicles"
        options={{
          title: t("tabs.vehicles"),
          tabBarAccessibilityLabel: t("tabs.vehicles"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "car" : "car-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: t("tabs.account"),
          tabBarAccessibilityLabel: t("tabs.account"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "person" : "person-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      {/* Reached from Home and booking cards, not from the tab bar. */}
      <Tabs.Screen name="book" options={{ href: null }} />
      <Tabs.Screen name="booking/[id]" options={{ href: null }} />
      {/* Deep-link return from the system browser; never a visible tab. */}
      <Tabs.Screen name="payment/return" options={{ href: null }} />
    </Tabs>
  );
}
