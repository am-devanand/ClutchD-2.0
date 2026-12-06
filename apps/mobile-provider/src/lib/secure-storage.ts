import * as SecureStore from "expo-secure-store";

import { createExpoSecureStorage } from "@clutchd/mobile-core/session/expo";

/**
 * iOS Keychain / Android Keystore-backed storage for the refresh token.
 * Namespaced per app so Customer and Provider never collide.
 */
export const REFRESH_TOKEN_KEY = "clutchd.provider.refresh-token";

export const secureTokenStorage = createExpoSecureStorage(
  SecureStore,
  REFRESH_TOKEN_KEY,
);
