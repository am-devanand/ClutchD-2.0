import * as SecureStore from "expo-secure-store";

import { createExpoSecureStorage } from "@clutchd/mobile-core/session/expo";

import type { RecoveryStore } from "./payment-recovery-storage.ts";

/**
 * iOS Keychain / Android Keystore-backed storage for the refresh token.
 * The key is namespaced per app so Customer and Provider never collide even if
 * they share a device backup.
 */
export const REFRESH_TOKEN_KEY = "clutchd.customer.refresh-token";

export const secureTokenStorage = createExpoSecureStorage(
  SecureStore,
  REFRESH_TOKEN_KEY,
);

/** Device-backed store for the pending payment booking id only. */
export const paymentRecoveryStore: RecoveryStore = {
  getItemAsync: (key) => SecureStore.getItemAsync(key),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
};
