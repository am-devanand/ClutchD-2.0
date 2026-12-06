/**
 * PII-safe mobile API errors.
 *
 * Server error envelopes are parsed for a machine code, HTTP status and request
 * id only. The server's human message, the request body and any token are never
 * copied onto the error object, so an error can be rendered or logged without
 * leaking an email address, phone number or credential.
 */

export type MobileErrorKind =
  | "http"
  | "network"
  | "timeout"
  | "aborted"
  | "malformed"
  | "storage"
  | "configuration";

export const AUTH_FAILURE_CODES: ReadonlySet<string> = new Set([
  "invalid_credentials",
  "invalid_refresh",
  "refresh_reused",
  "refresh_expired",
  "session_revoked",
  "unauthorized",
  "mfa_required",
]);

const SAFE_MESSAGES: Readonly<Record<string, string>> = {
  invalid_credentials: "The email or password is incorrect.",
  invalid_refresh: "Your session has expired. Please sign in again.",
  refresh_reused:
    "Your session was ended for security reasons. Please sign in again.",
  refresh_expired: "Your session has expired. Please sign in again.",
  session_revoked: "Your session was ended. Please sign in again.",
  unauthorized: "Please sign in to continue.",
  mfa_required: "Enter your two-factor authentication code to continue.",
  rate_limited: "Too many attempts. Please wait a moment and try again.",
  validation_error: "Please check the details you entered.",
  not_found: "We could not find what you were looking for.",
  forbidden: "You do not have access to this action.",
  invalid_status: "This action is not available in the current state.",
  conflict: "That action conflicts with the current state. Please refresh.",
  network: "Check your internet connection and try again.",
  timeout: "The request took too long. Please try again.",
  aborted: "The request was cancelled.",
  malformed: "The server sent an unexpected response.",
  storage: "Secure storage is unavailable on this device.",
  missing_api_url: "The app is missing its API address configuration.",
  configuration: "The app is not configured correctly.",
};

const KIND_MESSAGES: Readonly<Record<MobileErrorKind, string>> = {
  http: "The request could not be completed.",
  network: SAFE_MESSAGES.network!,
  timeout: SAFE_MESSAGES.timeout!,
  aborted: SAFE_MESSAGES.aborted!,
  malformed: SAFE_MESSAGES.malformed!,
  storage: SAFE_MESSAGES.storage!,
  configuration: SAFE_MESSAGES.configuration!,
};

export interface MobileApiErrorInit {
  kind: MobileErrorKind;
  code: string;
  status?: number | null;
  requestId?: string | null;
  retryAfterSeconds?: number | null;
  cause?: unknown;
}

export class MobileApiError extends Error {
  readonly kind: MobileErrorKind;
  readonly code: string;
  readonly status: number | null;
  readonly requestId: string | null;
  readonly retryAfterSeconds: number | null;

  constructor(init: MobileApiErrorInit) {
    super(SAFE_MESSAGES[init.code] ?? KIND_MESSAGES[init.kind]);
    this.name = "MobileApiError";
    this.kind = init.kind;
    this.code = init.code;
    this.status = init.status ?? null;
    this.requestId = init.requestId ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    if (init.cause !== undefined) {
      (this as { cause?: unknown }).cause = init.cause;
    }
  }

  get isAuthFailure(): boolean {
    if (this.kind !== "http") return false;
    if (this.status === 401) return true;
    return AUTH_FAILURE_CODES.has(this.code);
  }

  get isRetryable(): boolean {
    if (this.kind === "network" || this.kind === "timeout") return true;
    if (this.kind !== "http" || this.status === null) return false;
    return this.status === 429 || this.status >= 500;
  }

  /** Translation key the apps can resolve against their dictionaries. */
  get displayKey(): string {
    return `errors.${this.code}`;
  }

  /**
   * Structured, PII-free projection for logging and support tickets. The
   * message is deliberately excluded because it may be localised or contain
   * user-entered text in a future revision.
   */
  toLogRecord(): {
    name: string;
    kind: MobileErrorKind;
    code: string;
    status: number | null;
    requestId: string | null;
  } {
    return {
      name: this.name,
      kind: this.kind,
      code: this.code,
      status: this.status,
      requestId: this.requestId,
    };
  }
}

export function isAuthFailure(error: unknown): error is MobileApiError {
  return error instanceof MobileApiError && error.isAuthFailure;
}

export function asMobileError(error: unknown): MobileApiError {
  if (error instanceof MobileApiError) return error;
  if (error instanceof Error && error.name === "AbortError") {
    return new MobileApiError({
      kind: "aborted",
      code: "aborted",
      cause: error,
    });
  }
  return new MobileApiError({ kind: "network", code: "network", cause: error });
}

export function storageError(cause: unknown): MobileApiError {
  return new MobileApiError({ kind: "storage", code: "storage", cause });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export interface ErrorResponseLike {
  status: number;
  headers?: { get(name: string): string | null };
}

/**
 * Build an error from a non-2xx response. Only the machine code, request id and
 * retry hint are retained; the server message is discarded.
 */
export function errorFromResponse(
  response: ErrorResponseLike,
  body: unknown,
): MobileApiError {
  const envelope =
    isRecord(body) && isRecord(body.error) ? body.error : undefined;
  const code =
    readString(envelope?.code) ??
    (response.status === 401
      ? "unauthorized"
      : response.status === 404
        ? "not_found"
        : response.status === 403
          ? "forbidden"
          : response.status === 429
            ? "rate_limited"
            : `http_${response.status}`);

  const requestId =
    (isRecord(body) ? readString(body.request_id) : null) ??
    response.headers?.get("x-request-id") ??
    null;

  const retryAfterHeader = response.headers?.get("retry-after") ?? null;
  const retryAfterSeconds = retryAfterHeader
    ? Number.parseInt(retryAfterHeader, 10)
    : null;

  return new MobileApiError({
    kind: "http",
    code,
    status: response.status,
    requestId,
    retryAfterSeconds:
      retryAfterSeconds !== null && Number.isFinite(retryAfterSeconds)
        ? retryAfterSeconds
        : null,
  });
}
