/**
 * Refresh-token persistence.
 *
 * The apps implement this on top of `expo-secure-store` (iOS Keychain, Android
 * Keystore). Access tokens are never persisted anywhere: they live in memory
 * for the lifetime of the process and are re-minted from the refresh token on
 * launch. Nothing in this package touches AsyncStorage or the filesystem.
 */

export interface SecureTokenStorage {
  getRefreshToken(): Promise<string | null>;
  setRefreshToken(token: string): Promise<void>;
  clear(): Promise<void>;
}

/** Test double and a safe fallback for platforms without secure storage. */
export class InMemoryTokenStorage implements SecureTokenStorage {
  private token: string | null = null;

  constructor(initial: string | null = null) {
    this.token = initial;
  }

  async getRefreshToken(): Promise<string | null> {
    return this.token;
  }

  async setRefreshToken(token: string): Promise<void> {
    this.token = token;
  }

  async clear(): Promise<void> {
    this.token = null;
  }
}
