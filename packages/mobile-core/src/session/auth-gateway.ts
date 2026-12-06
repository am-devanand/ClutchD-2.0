import type { AuthResponse, User } from "@clutchd/contracts";

import { MobileApiError } from "../api/errors.ts";
import type { ApiClient } from "../api/client.ts";
import type {
  AuthGateway,
  AuthTokens,
  LoginInput,
  RegisterInput,
  SessionUser,
} from "./types.ts";

export function mapUser(user: User): SessionUser {
  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    phone: user.phone,
    locale: user.locale,
    roles: user.roles ?? [],
    mfaEnabled: user.mfa_enabled,
  };
}

/**
 * Mobile clients must receive a refresh token in the body. If the server ever
 * omits it, fail closed instead of holding a session that cannot rotate.
 */
export function mapAuthResponse(response: AuthResponse): AuthTokens {
  if (!response.access_token || !response.user?.id) {
    throw new MobileApiError({ kind: "malformed", code: "malformed" });
  }
  if (!response.refresh_token) {
    throw new MobileApiError({ kind: "malformed", code: "malformed" });
  }
  if (!Number.isFinite(response.expires_in) || response.expires_in <= 0) {
    throw new MobileApiError({ kind: "malformed", code: "malformed" });
  }
  return {
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    expiresIn: response.expires_in,
    user: mapUser(response.user),
  };
}

/** FastAPI `/api/v1/auth/*` gateway shared by both native apps. */
export function createAuthGateway(client: ApiClient): AuthGateway {
  return {
    async login(input: LoginInput): Promise<AuthTokens> {
      const response = await client.post<AuthResponse>("/api/v1/auth/login", {
        auth: false,
        body: {
          email: input.email.trim(),
          password: input.password,
          ...(input.totpCode ? { totp_code: input.totpCode } : {}),
        },
      });
      return mapAuthResponse(response);
    },

    async register(input: RegisterInput): Promise<AuthTokens> {
      const response = await client.post<AuthResponse>(
        "/api/v1/auth/register",
        {
          auth: false,
          body: {
            email: input.email.trim(),
            password: input.password,
            full_name: input.fullName.trim(),
            phone: input.phone?.trim() || null,
            locale: input.locale,
          },
        },
      );
      return mapAuthResponse(response);
    },

    async refresh(refreshToken: string): Promise<AuthTokens> {
      const response = await client.post<AuthResponse>("/api/v1/auth/refresh", {
        auth: false,
        skipRefresh: true,
        body: { refresh_token: refreshToken },
      });
      return mapAuthResponse(response);
    },

    async logout(accessToken: string): Promise<void> {
      await client.post<void>("/api/v1/auth/logout", {
        auth: false,
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    },
  };
}
