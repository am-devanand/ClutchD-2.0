import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import type { ApiClient } from "@clutchd/mobile-core/api";
import { registerForPush, type PushOutcome } from "@clutchd/mobile-core/push";

export const NOTIFICATION_CHANNEL_ID = "clutchd-jobs";

/** Creates the Android channel and a foreground presentation handler. */
export async function configureNotifications(): Promise<void> {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNEL_ID, {
      name: "Job updates",
      importance: Notifications.AndroidImportance.HIGH,
    });
  }
}

function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as
    | { eas?: { projectId?: string } }
    | undefined;
  return extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
}

/**
 * Registers an Expo push token with the backend. Returns an honest outcome:
 * a simulator or a build without an EAS project id cannot receive push.
 */
export async function enablePushNotifications(
  api: ApiClient,
): Promise<PushOutcome> {
  if (!Device.isDevice) {
    return { status: "unavailable", reason: "simulator" };
  }

  return registerForPush({
    getPermissions: async () => {
      const permission = await Notifications.getPermissionsAsync();
      return {
        granted: permission.granted,
        canAskAgain: permission.canAskAgain,
      };
    },
    requestPermissions: async () => {
      const permission = await Notifications.requestPermissionsAsync();
      return {
        granted: permission.granted,
        canAskAgain: permission.canAskAgain,
      };
    },
    getProjectId: projectId,
    getExpoPushToken: async (id) =>
      (await Notifications.getExpoPushTokenAsync({ projectId: id })).data,
    getPlatform: () => Platform.OS,
    registerDevice: async (token, platform) => {
      await api.post("/api/v1/me/device-tokens", {
        body: { token, platform },
      });
    },
  });
}
