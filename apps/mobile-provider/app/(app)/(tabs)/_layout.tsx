import { Ionicons } from "@expo/vector-icons";
import { colors } from "@clutchd/mobile-core/theme";
import { Tabs } from "expo-router";

import { useI18n } from "../../../src/providers/i18n-provider.tsx";

export default function TabsLayout() {
  const { t } = useI18n();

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
              name={focused ? "speedometer" : "speedometer-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="offers"
        options={{
          title: t("tabs.offers"),
          tabBarAccessibilityLabel: t("tabs.offers"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "pricetag" : "pricetag-outline"}
              color={color as string}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="jobs"
        options={{
          title: t("tabs.jobs"),
          tabBarAccessibilityLabel: t("tabs.jobs"),
          tabBarIcon: ({ color, size, focused }) => (
            <Ionicons
              name={focused ? "briefcase" : "briefcase-outline"}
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
    </Tabs>
  );
}
