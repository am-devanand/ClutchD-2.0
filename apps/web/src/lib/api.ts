"use client";

import { API_URL, CSRF_COOKIE, CSRF_HEADER } from "./config";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

type RequestOptions = Omit<RequestInit, "body"> & { body?: unknown };

const AUTH_PATHS = [
  "/api/v1/auth/login",
  "/api/v1/auth/register",
  "/api/v1/auth/refresh",
];

async function refreshSession(): Promise<boolean> {
  const response = await fetch(`${API_URL}/api/v1/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return response.ok;
}

async function request<T>(path: string, options: RequestOptions = {}, retry = true): Promise<T> {
  const method = options.method ?? "GET";
  const headers = new Headers(options.headers);
  headers.set("Accept", "application/json");
  const isForm = options.body instanceof FormData;
  if (options.body !== undefined && !isForm) {
    headers.set("Content-Type", "application/json");
  }
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) headers.set(CSRF_HEADER, csrf);
  }

  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    method,
    headers,
    credentials: "include",
    body:
      options.body === undefined
        ? undefined
        : isForm
          ? (options.body as FormData)
          : JSON.stringify(options.body),
  });

  if (
    response.status === 401 &&
    retry &&
    !AUTH_PATHS.some((authPath) => path.startsWith(authPath)) &&
    (await refreshSession())
  ) {
    return request<T>(path, options, false);
  }

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (!response.ok) {
    const body = typeof payload === "object" && payload !== null ? payload : {};
    const error = (body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } })
      .error;
    throw new ApiError(
      response.status,
      error?.code ?? "http_error",
      error?.message ?? `Request failed (${response.status})`,
      error?.details,
    );
  }

  return payload as T;
}

/**
 * Narrow an untrusted JSON payload to a list.
 *
 * `request()` returns whatever the server sent. If a proxy, a captive portal or
 * a misconfigured `NEXT_PUBLIC_API_URL` answers with an HTML page or an error
 * object, casting it to `T[]` would let a page call `.slice()` on a non-array
 * and blank the screen. Callers that expect a list use this so a bad shape is
 * treated as "no rows" — the honest empty or error state — instead of a crash.
 */
export function asList<T>(payload: unknown): T[] {
  return Array.isArray(payload) ? (payload as T[]) : [];
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
    request<T>(path, { method: "POST", body, headers }),
  patch: <T>(path: string, body?: unknown) => request<T>(path, { method: "PATCH", body }),
  put: <T>(path: string, body?: unknown) => request<T>(path, { method: "PUT", body }),
  del: <T = void>(path: string) => request<T>(path, { method: "DELETE" }),
};

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

type Translate = (key: import("@/locales/en").TranslationKey) => string;

/**
 * API error codes that the UI can explain in the active locale. Anything not
 * listed here falls back to a generic localised message, so a Tamil screen
 * never leaks a raw English backend string.
 */
const ERROR_KEYS: Record<string, import("@/locales/en").TranslationKey> = {
  invalid_credentials: "error.invalid_credentials",
  account_disabled: "error.account_disabled",
  email_taken: "error.email_taken",
  unauthenticated: "error.unauthenticated",
  forbidden: "error.forbidden",
  not_found: "error.not_found",
  invalid_payload: "error.invalid_payload",
  invalid_code: "error.invalid_code",
  weak_password: "error.weak_password",
  vehicle_exists: "error.vehicle_exists",
  vehicle_not_found: "error.vehicle_not_found",
  offer_expired: "error.offer_expired",
  offer_closed: "error.offer_closed",
  invalid_amount: "error.invalid_amount",
  amount_mismatch: "error.amount_mismatch",
  currency_mismatch: "error.currency_mismatch",
  already_paid: "error.already_paid",
  manual_reference_conflict: "error.manual_reference_conflict",
  duplicate_capture: "error.duplicate_capture",
  validation_error: "error.validation_error",
  invalid_payment: "error.invalid_payment",
  payment_method_conflict: "error.payment_method_conflict",
  idempotency_closed: "error.idempotency_closed",
  idempotency_conflict: "error.idempotency_conflict",
  payment_conflict: "error.payment_conflict",
  provider_upi_missing: "error.provider_upi_missing",
  not_collected: "error.not_collected",
  invalid_status: "error.invalid_status",
  unknown_issue: "error.unknown_issue",
  unknown_service: "error.unknown_service",
  out_of_area: "error.out_of_area",
  scheduled_too_soon: "error.scheduled_too_soon",
  booking_window_closed: "error.booking_window_closed",
  already_reviewed: "error.already_reviewed",
  kyc_required: "error.kyc_required",
  kyc_upload_required: "error.kyc_upload_required",
  kyc_upload_quota_exceeded: "error.kyc_upload_quota_exceeded",
  kyc_evidence_not_eligible: "error.kyc_evidence_not_eligible",
  invalid_kyc_transition: "error.invalid_kyc_transition",
  preview_unavailable: "error.preview_unavailable",
  payload_too_large: "error.payload_too_large",
  invalid_file: "error.invalid_file",
  unsupported_media_type: "error.unsupported_media_type",
  checksum_mismatch: "error.checksum_mismatch",
  storage_versioning_required: "error.storage_versioning_required",
  booking_not_payable: "error.booking_not_payable",
  duplicate_gateway_payment: "error.duplicate_gateway_payment",
  duplicate_gateway_payment_id: "error.duplicate_gateway_payment_id",
  payment_not_active: "error.payment_not_active",
  gateway_error: "error.gateway_error",
  gateway_not_configured: "error.gateway_not_configured",
  invalid_method: "error.invalid_method",
  checkout_session_invalid: "error.checkout_session_invalid",
  checkout_stale: "error.checkout_stale",
  checkout_unavailable: "error.checkout_unavailable",
  invalid_idempotency_key: "error.invalid_idempotency_key",
  invalid_signature: "error.invalid_signature",
  missing_event_id: "error.missing_event_id",
  provider_exists: "error.provider_exists",
  unknown_expertise: "error.unknown_expertise",
  virtual_garage_only: "error.virtual_garage_only",
  invalid_virtual_garage_details: "error.invalid_virtual_garage_details",
  physical_garage_only: "error.physical_garage_only",
  invalid_physical_garage_details: "error.invalid_physical_garage_details",
  member_exists: "error.member_exists",
  cannot_remove_owner: "error.cannot_remove_owner",
  penalty_reason_required: "error.penalty_reason_required",
  invalid_payment_state: "error.invalid_payment_state",
  refund_attestation_required: "error.refund_attestation_required",
  duplicate_refund_reference: "error.duplicate_refund_reference",
  delete_confirmation_required: "error.delete_confirmation_required",
  service_not_dispatchable: "error.service_not_dispatchable",
  use_cancel: "error.use_cancel",
  self_lockout: "error.self_lockout",
  mfa_required: "error.mfa_required",
  mfa_invalid: "error.mfa_invalid",
  mfa_not_started: "error.mfa_not_started",
  mfa_already_enabled: "error.mfa_already_enabled",
  session_revoked: "error.session_revoked",
  refresh_expired: "error.session_revoked",
  refresh_reused: "error.session_revoked",
  invalid_refresh: "error.session_revoked",
  rate_limited: "error.rate_limited",
};

export function errorMessage(error: unknown, t?: Translate): string {
  if (error instanceof ApiError) {
    const known = ERROR_KEYS[error.code];
    if (t && known) return t(known);
    // With a translator a Tamil screen should never show an English backend
    // message for an unmapped code.
    if (t) return t("errors.generic");
    return error.message;
  }
  // `fetch` rejects with a TypeError whose message ("Failed to fetch") is
  // browser-English. Keep the user-facing fallback localised.
  if (error instanceof TypeError && t) return t("errors.generic");
  if (error instanceof Error) return error.message;
  return t ? t("errors.generic") : "Something went wrong. Please try again.";
}
