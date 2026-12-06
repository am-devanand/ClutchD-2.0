import type { SecureTokenStorage } from "./storage.ts";

/**
 * Keychain/Keystore adapter for Expo apps.
 *
 * `expo-secure-store` maps to the iOS Keychain and Android Keystore-backed
 * EncryptedSharedPreferences. The refresh token is only readable after the
 * first device unlock, which allows background refresh without exposing the
 * token to a locked device.
 *
 * Import through `@clutchd/mobile-core/session/expo` so the pure session
 * modules remain importable in a plain Node test process.
 */

interface SecureStoreModule {
  AFTER_FIRST_UNLOCK: unknown;
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string, options?: unknown): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export function createExpoSecureStorage(
  secureStore: SecureStoreModule,
  key: string,
): SecureTokenStorage {
  if (!key) {
    throw new Error("A secure storage key is required");
  }

  return {
    async getRefreshToken() {
      return secureStore.getItemAsync(key);
    },
    async setRefreshToken(token: string) {
      if (!token) throw new Error("Refusing to store an empty refresh token");
      await secureStore.setItemAsync(key, token, {
        keychainAccessible: secureStore.AFTER_FIRST_UNLOCK,
      });
    },
    async clear() {
      await secureStore.deleteItemAsync(key);
    },
  };
}
