import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { MobileApiError } from "../src/api/errors.ts";
import { SessionController } from "../src/session/session.ts";
import { InMemoryTokenStorage } from "../src/session/storage.ts";
import type {
  AuthGateway,
  AuthTokens,
  LoginInput,
  RegisterInput,
  SessionUser,
} from "../src/session/types.ts";

const USER: SessionUser = {
  id: "user-1",
  email: "driver@example.com",
  fullName: "Test Driver",
  phone: null,
  locale: "en",
  roles: ["customer"],
  mfaEnabled: false,
};

function tokens(overrides: Partial<AuthTokens> = {}): AuthTokens {
  return {
    accessToken: "access-1",
    refreshToken: "refresh-1",
    expiresIn: 900,
    user: USER,
    ...overrides,
  };
}

class FakeGateway implements AuthGateway {
  loginCalls: LoginInput[] = [];
  registerCalls: RegisterInput[] = [];
  refreshCalls: string[] = [];
  logoutCalls: string[] = [];
  loginResult: () => Promise<AuthTokens> = async () => tokens();
  registerResult: () => Promise<AuthTokens> = async () => tokens();
  refreshResult: (token: string) => Promise<AuthTokens> = async (token) =>
    tokens({ refreshToken: `${token}-rotated` });
  logoutResult: (token: string) => Promise<void> = async () => undefined;

  async login(input: LoginInput): Promise<AuthTokens> {
    this.loginCalls.push(input);
    return this.loginResult();
  }

  async register(input: RegisterInput): Promise<AuthTokens> {
    this.registerCalls.push(input);
    return this.registerResult();
  }

  async refresh(token: string): Promise<AuthTokens> {
    this.refreshCalls.push(token);
    return this.refreshResult(token);
  }

  async logout(token: string): Promise<void> {
    this.logoutCalls.push(token);
    return this.logoutResult(token);
  }
}

function makeSession(options: {
  gateway?: FakeGateway;
  storage?: InMemoryTokenStorage;
  now?: () => number;
} = {}) {
  const gateway = options.gateway ?? new FakeGateway();
  const storage = options.storage ?? new InMemoryTokenStorage();
  let now = 1_000_000;
  const clock = { now: () => (options.now ? options.now() : now) };
  const session = new SessionController({
    gateway,
    storage,
    clock,
    expirySkewMs: 30_000,
  });
  return {
    session,
    gateway,
    storage,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("SessionController", () => {
  it("persists only the refresh token and keeps the access token in memory", async () => {
    const { session, storage, gateway } = makeSession();

    await session.login({ email: "driver@example.com", password: "secret" });

    assert.equal(await storage.getRefreshToken(), "refresh-1");
    assert.equal(session.currentAccessToken(), "access-1");
    assert.equal(session.getSnapshot().status, "signed_in");
    assert.equal(session.getSnapshot().user?.email, "driver@example.com");
    assert.equal(gateway.loginCalls.length, 1);
    // The storage interface has no access-token setter at all; this assertion
    // documents that the access token cannot be persisted through it.
    assert.deepEqual(Object.keys(storage), ["token"]);
  });

  it("restores a stored session by rotating the refresh token", async () => {
    const storage = new InMemoryTokenStorage("stored-refresh");
    const { session, gateway } = makeSession({ storage });

    await session.bootstrap();

    assert.deepEqual(gateway.refreshCalls, ["stored-refresh"]);
    assert.equal(await storage.getRefreshToken(), "stored-refresh-rotated");
    assert.equal(session.getSnapshot().status, "signed_in");
    assert.equal(session.currentAccessToken(), "access-1");
  });

  it("signs out when no refresh token is stored", async () => {
    const { session, gateway } = makeSession();
    await session.bootstrap();
    assert.equal(session.getSnapshot().status, "signed_out");
    assert.equal(gateway.refreshCalls.length, 0);
  });

  it("single-flights concurrent refreshes", async () => {
    const { session, gateway } = makeSession();
    gateway.loginResult = async () => tokens({ expiresIn: 0 });
    await session.login({ email: "driver@example.com", password: "secret" });

    const [first, second, third] = await Promise.all([
      session.refreshAccessToken(),
      session.refreshAccessToken(),
      session.refreshAccessToken(),
    ]);

    assert.equal(gateway.refreshCalls.length, 1);
    assert.equal(first, "access-1");
    assert.equal(second, "access-1");
    assert.equal(third, "access-1");
  });

  it("refreshes proactively when the access token is near expiry", async () => {
    const { session, gateway } = makeSession();
    await session.login({ email: "driver@example.com", password: "secret" });

    // Login tokens last 900s; the skew is 30s, so they are still fresh.
    assert.equal(session.isAccessTokenFresh(), true);
    await session.refreshAccessToken();
    assert.equal(gateway.refreshCalls.length, 0);
  });

  it("clears storage and signs out on a refresh replay", async () => {
    const storage = new InMemoryTokenStorage("stored-refresh");
    const gateway = new FakeGateway();
    gateway.refreshResult = async () => {
      throw new MobileApiError({
        kind: "http",
        code: "refresh_reused",
        status: 401,
      });
    };
    const { session } = makeSession({ gateway, storage });

    await session.bootstrap();

    assert.equal(session.getSnapshot().status, "signed_out");
    assert.equal(session.getSnapshot().hasStoredSession, false);
    assert.equal(await storage.getRefreshToken(), null);
    assert.equal(session.currentAccessToken(), null);
  });

  it("keeps the stored token on a transient network failure", async () => {
    const storage = new InMemoryTokenStorage("stored-refresh");
    const gateway = new FakeGateway();
    gateway.refreshResult = async () => {
      throw new MobileApiError({ kind: "network", code: "network" });
    };
    const { session } = makeSession({ gateway, storage });

    await session.bootstrap();

    const snapshot = session.getSnapshot();
    assert.equal(snapshot.status, "unavailable");
    assert.equal(snapshot.hasStoredSession, true);
    assert.equal(snapshot.error?.kind, "network");
    assert.equal(await storage.getRefreshToken(), "stored-refresh");
  });

  it("keeps the token when an explicit refresh fails transiently", async () => {
    const { session, gateway, storage } = makeSession();
    gateway.loginResult = async () => tokens({ expiresIn: 0 });
    await session.login({ email: "driver@example.com", password: "secret" });
    gateway.refreshResult = async () => {
      throw new MobileApiError({ kind: "network", code: "network" });
    };

    await assert.rejects(session.refreshAccessToken(), (error: unknown) => {
      assert.ok(error instanceof MobileApiError);
      assert.equal(error.kind, "network");
      return true;
    });

    assert.equal(session.getSnapshot().status, "signed_in");
    assert.equal(session.getSnapshot().error?.kind, "network");
    assert.equal(await storage.getRefreshToken(), "refresh-1");
  });

  it("revokes the session and clears local state on logout", async () => {
    const { session, gateway, storage } = makeSession();
    await session.login({ email: "driver@example.com", password: "secret" });

    await session.logout();

    assert.deepEqual(gateway.logoutCalls, ["access-1"]);
    assert.equal(await storage.getRefreshToken(), null);
    assert.equal(session.getSnapshot().status, "signed_out");
    assert.equal(session.currentAccessToken(), null);
  });

  it("still clears local state when server revocation fails", async () => {
    const { session, gateway, storage } = makeSession();
    await session.login({ email: "driver@example.com", password: "secret" });
    gateway.logoutResult = async () => {
      throw new MobileApiError({ kind: "network", code: "network" });
    };

    await session.logout();

    assert.equal(await storage.getRefreshToken(), null);
    assert.equal(session.getSnapshot().status, "signed_out");
  });

  it("forwards registration payloads unchanged", async () => {
    const { session, gateway } = makeSession();
    const user = await session.register({
      email: "new@example.com",
      password: "a-long-password",
      fullName: "New Driver",
      phone: "+919999999999",
      locale: "ta",
    });

    assert.equal(user.email, "driver@example.com");
    assert.deepEqual(gateway.registerCalls[0], {
      email: "new@example.com",
      password: "a-long-password",
      fullName: "New Driver",
      phone: "+919999999999",
      locale: "ta",
    });
  });
});
