import {
  MobileApiError,
  asMobileError,
  storageError,
} from "../api/errors.ts";
import type { SecureTokenStorage } from "./storage.ts";
import type {
  AuthGateway,
  AuthTokens,
  LoginInput,
  RegisterInput,
  SessionUser,
} from "./types.ts";

export type SessionStatus =
  | "restoring"
  | "signed_out"
  | "signed_in"
  /** A stored session exists but could not be refreshed (usually offline). */
  | "unavailable";

export interface SessionSnapshot {
  status: SessionStatus;
  user: SessionUser | null;
  /** Epoch milliseconds. Access tokens are never persisted. */
  expiresAt: number | null;
  error: MobileApiError | null;
  hasStoredSession: boolean;
}

export interface Clock {
  now(): number;
}

export interface SessionControllerOptions {
  gateway: AuthGateway;
  storage: SecureTokenStorage;
  clock?: Clock;
  /** Refresh proactively this many ms before the access token expires. */
  expirySkewMs?: number;
}

type Listener = (snapshot: SessionSnapshot) => void;

const DEFAULT_SKEW_MS = 30_000;

const INITIAL_SNAPSHOT: SessionSnapshot = {
  status: "restoring",
  user: null,
  expiresAt: null,
  error: null,
  hasStoredSession: false,
};

/**
 * Owns the mobile authentication lifecycle.
 *
 * Security properties:
 * - only the opaque refresh token is persisted, through SecureTokenStorage;
 * - the access token is held in memory only;
 * - refresh calls are single-flight, so two concurrent 401s cannot race a
 *   rotation (which the API treats as replay and revokes the family);
 * - `invalid_refresh`, `refresh_reused`, `refresh_expired` and `session_revoked`
 *   clear local state immediately;
 * - transient network failures keep the stored token so the user can retry.
 */
export class SessionController {
  private readonly gateway: AuthGateway;
  private readonly storage: SecureTokenStorage;
  private readonly clock: Clock;
  private readonly expirySkewMs: number;

  private accessToken: string | null = null;
  private refreshToken: string | null = null;
  private expiresAt: number | null = null;

  private refreshPromise: Promise<string | null> | null = null;
  private bootstrapPromise: Promise<void> | null = null;

  private snapshot: SessionSnapshot = { ...INITIAL_SNAPSHOT };
  private readonly listeners = new Set<Listener>();

  constructor(options: SessionControllerOptions) {
    this.gateway = options.gateway;
    this.storage = options.storage;
    this.clock = options.clock ?? { now: () => Date.now() };
    this.expirySkewMs = options.expirySkewMs ?? DEFAULT_SKEW_MS;
  }

  getSnapshot(): SessionSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The access token currently in memory, if any. May be expired. */
  currentAccessToken(): string | null {
    return this.accessToken;
  }

  isAccessTokenFresh(): boolean {
    if (!this.accessToken || this.expiresAt === null) return false;
    return this.expiresAt - this.expirySkewMs > this.clock.now();
  }

  /**
   * Restore a persisted session by rotating the refresh token. Safe to call
   * more than once; concurrent calls share one attempt.
   */
  bootstrap(): Promise<void> {
    if (!this.bootstrapPromise) {
      this.bootstrapPromise = this.runBootstrap().finally(() => {
        this.bootstrapPromise = null;
      });
    }
    return this.bootstrapPromise;
  }

  async login(input: LoginInput): Promise<SessionUser> {
    const tokens = await this.gateway.login(input);
    await this.applyTokens(tokens);
    return tokens.user;
  }

  async register(input: RegisterInput): Promise<SessionUser> {
    const tokens = await this.gateway.register(input);
    await this.applyTokens(tokens);
    return tokens.user;
  }

  /**
   * Returns a usable access token, refreshing once if necessary.
   * Resolves null only when the session has been signed out.
   */
  async refreshAccessToken(): Promise<string | null> {
    if (this.isAccessTokenFresh()) {
      return this.accessToken;
    }
    if (!this.refreshPromise) {
      this.refreshPromise = this.performRefresh().finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  /** Revokes the server session when possible, then clears local state. */
  async logout(): Promise<void> {
    let token = this.accessToken;
    if (!token || !this.isAccessTokenFresh()) {
      try {
        token = await this.refreshAccessToken();
      } catch {
        token = null;
      }
    }
    try {
      if (token) await this.gateway.logout(token);
    } catch {
      // Revocation is best effort. A network failure must not strand the user
      // in a signed-in UI after they asked to sign out.
    }
    await this.clearLocal();
  }

  /** Clears local state without contacting the server (e.g. after replay). */
  async clearLocal(): Promise<void> {
    this.accessToken = null;
    this.refreshToken = null;
    this.expiresAt = null;
    try {
      await this.storage.clear();
    } catch {
      // The token is already gone from memory; a storage failure cannot make
      // the local session usable again.
    }
    this.setSnapshot({
      status: "signed_out",
      user: null,
      expiresAt: null,
      error: null,
      hasStoredSession: false,
    });
  }

  setUser(user: SessionUser): void {
    this.setSnapshot({ ...this.snapshot, user });
  }

  private async runBootstrap(): Promise<void> {
    this.setSnapshot({
      status: "restoring",
      user: null,
      expiresAt: null,
      error: null,
      hasStoredSession: this.snapshot.hasStoredSession,
    });

    let stored: string | null = null;
    try {
      stored = await this.storage.getRefreshToken();
    } catch (error) {
      // A secure-storage read can fail transiently (locked device, Keychain
      // hiccup). Do not treat it as "no session": that would silently drop the
      // user to sign-in. Stay on the restore screen so the retry can recover.
      this.setSnapshot({
        status: "unavailable",
        user: null,
        expiresAt: null,
        error: storageError(error),
        hasStoredSession: true,
      });
      return;
    }

    if (!stored) {
      this.accessToken = null;
      this.refreshToken = null;
      this.expiresAt = null;
      this.setSnapshot({
        status: "signed_out",
        user: null,
        expiresAt: null,
        error: null,
        hasStoredSession: false,
      });
      return;
    }

    this.refreshToken = stored;
    this.setSnapshot({
      status: "restoring",
      user: null,
      expiresAt: null,
      error: null,
      hasStoredSession: true,
    });

    try {
      const tokens = await this.gateway.refresh(stored);
      await this.applyTokens(tokens);
    } catch (error) {
      const failure = asMobileError(error);
      if (failure.isAuthFailure) {
        await this.clearLocal();
        return;
      }
      // Offline or server unavailable: keep the stored token so the user can
      // retry without re-entering credentials.
      this.accessToken = null;
      this.expiresAt = null;
      this.setSnapshot({
        status: "unavailable",
        user: null,
        expiresAt: null,
        error: failure,
        hasStoredSession: true,
      });
    }
  }

  private async performRefresh(): Promise<string | null> {
    let token = this.refreshToken;
    if (!token) {
      try {
        token = await this.storage.getRefreshToken();
      } catch (error) {
        throw storageError(error);
      }
    }
    if (!token) {
      await this.clearLocal();
      return null;
    }
    this.refreshToken = token;

    try {
      const tokens = await this.gateway.refresh(token);
      await this.applyTokens(tokens);
      return tokens.accessToken;
    } catch (error) {
      const failure = asMobileError(error);
      if (failure.isAuthFailure) {
        await this.clearLocal();
        return null;
      }
      this.setSnapshot({ ...this.snapshot, error: failure });
      throw failure;
    }
  }

  private async applyTokens(tokens: AuthTokens): Promise<void> {
    this.accessToken = tokens.accessToken;
    this.refreshToken = tokens.refreshToken;
    this.expiresAt =
      this.clock.now() + Math.max(0, tokens.expiresIn) * 1000;

    let persistenceError: MobileApiError | null = null;
    try {
      await this.storage.setRefreshToken(tokens.refreshToken);
    } catch (error) {
      // The rotated refresh token is only valid in memory now. The session
      // still works until the process exits, but the user is warned.
      persistenceError = storageError(error);
    }

    this.setSnapshot({
      status: "signed_in",
      user: tokens.user,
      expiresAt: this.expiresAt,
      error: persistenceError,
      hasStoredSession: true,
    });
  }

  private setSnapshot(next: SessionSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener(next);
  }
}
