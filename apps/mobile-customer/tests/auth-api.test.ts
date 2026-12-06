import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { AuthResponse } from "@clutchd/contracts";
import { MobileApiError, type ApiClient } from "@clutchd/mobile-core/api";

import {
  createAuthGateway,
  mapAuthResponse,
} from "../src/lib/auth-api.ts";

const response: AuthResponse = {
  access_token: "access-1",
  token_type: "bearer",
  expires_in: 900,
  refresh_token: "refresh-1",
  user: {
    id: "user-1",
    email: "driver@example.com",
    phone: null,
    full_name: "Test Driver",
    locale: "en",
    is_active: true,
    mfa_enabled: false,
    roles: ["customer"],
    created_at: "2026-12-05T10:00:00Z",
  },
};

interface Call {
  path: string;
  options: Record<string, unknown>;
}

function fakeClient(result: unknown) {
  const calls: Call[] = [];
  const client = {
    async post(path: string, options: Record<string, unknown>) {
      calls.push({ path, options });
      return result;
    },
  } as unknown as ApiClient;
  return { client, calls };
}

describe("mobile auth gateway", () => {
  it("maps the wire response to the session token shape", () => {
    const tokens = mapAuthResponse(response);
    assert.equal(tokens.accessToken, "access-1");
    assert.equal(tokens.refreshToken, "refresh-1");
    assert.equal(tokens.expiresIn, 900);
    assert.equal(tokens.user.fullName, "Test Driver");
    assert.deepEqual(tokens.user.roles, ["customer"]);
  });

  it("fails closed when the server omits the refresh token", () => {
    assert.throws(
      () => mapAuthResponse({ ...response, refresh_token: null }),
      (error: unknown) => {
        assert.ok(error instanceof MobileApiError);
        assert.equal(error.kind, "malformed");
        return true;
      },
    );
  });

  it("fails closed on a missing access token or user", () => {
    assert.throws(
      () => mapAuthResponse({ ...response, access_token: "" }),
      MobileApiError,
    );
    assert.throws(
      () => mapAuthResponse({ ...response, user: undefined as never }),
      MobileApiError,
    );
  });

  it("sends the documented login body", async () => {
    const { client, calls } = fakeClient(response);
    const gateway = createAuthGateway(client);

    await gateway.login({
      email: "  driver@example.com ",
      password: "a-long-password",
    });

    assert.equal(calls[0]!.path, "/api/v1/auth/login");
    assert.equal(calls[0]!.options.auth, false);
    assert.deepEqual(calls[0]!.options.body, {
      email: "driver@example.com",
      password: "a-long-password",
    });
  });

  it("sends the documented registration body", async () => {
    const { client, calls } = fakeClient(response);
    const gateway = createAuthGateway(client);

    await gateway.register({
      email: "new@example.com",
      password: "a-long-password",
      fullName: "New Driver",
      phone: null,
      locale: "ta",
    });

    assert.equal(calls[0]!.path, "/api/v1/auth/register");
    assert.deepEqual(calls[0]!.options.body, {
      email: "new@example.com",
      password: "a-long-password",
      full_name: "New Driver",
      phone: null,
      locale: "ta",
    });
  });

  it("refreshes with the opaque token in the body", async () => {
    const { client, calls } = fakeClient(response);
    const gateway = createAuthGateway(client);

    await gateway.refresh("stored-refresh");

    assert.equal(calls[0]!.path, "/api/v1/auth/refresh");
    assert.equal(calls[0]!.options.auth, false);
    assert.equal(calls[0]!.options.skipRefresh, true);
    assert.deepEqual(calls[0]!.options.body, {
      refresh_token: "stored-refresh",
    });
  });

  it("logs out with an explicit bearer header", async () => {
    const { client, calls } = fakeClient(undefined);
    const gateway = createAuthGateway(client);

    await gateway.logout("access-1");

    assert.equal(calls[0]!.path, "/api/v1/auth/logout");
    assert.equal(calls[0]!.options.auth, false);
    assert.deepEqual(calls[0]!.options.headers, {
      Authorization: "Bearer access-1",
    });
  });
});
