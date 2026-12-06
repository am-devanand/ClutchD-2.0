/**
 * Authentication transport contract used by the session controller.
 *
 * The Customer and Provider apps provide an implementation backed by the
 * shared FastAPI `/api/v1/auth/*` endpoints. Keeping this as an interface makes
 * the rotation, replay and sign-out behaviour testable without a network.
 */

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  locale: string;
  roles: string[];
  mfaEnabled: boolean;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in seconds, as returned by the API. */
  expiresIn: number;
  user: SessionUser;
}

export interface LoginInput {
  email: string;
  password: string;
  totpCode?: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
  phone?: string | null;
  locale: "en" | "ta";
}

export interface AuthGateway {
  login(input: LoginInput): Promise<AuthTokens>;
  register(input: RegisterInput): Promise<AuthTokens>;
  refresh(refreshToken: string): Promise<AuthTokens>;
  /** Revokes the current server session. Must be safe to call with a stale token. */
  logout(accessToken: string): Promise<void>;
}
