import { Platform } from "react-native";

import {
  resolveApiBaseUrl,
  resolveAppVariant,
  type AppVariant,
} from "./config-core.ts";

export const appVariant: AppVariant = resolveAppVariant(
  process.env.EXPO_PUBLIC_APP_VARIANT,
);

export function currentApiBaseUrl(): string {
  return resolveApiBaseUrl({
    envUrl: process.env.EXPO_PUBLIC_API_URL,
    variant: appVariant,
    platform: Platform.OS,
  });
}

export { resolveApiBaseUrl, resolveAppVariant };
export type { AppVariant };
