/**
 * Customer payment recovery and hosted-checkout validation.
 *
 * Everything in this module is pure: the server's payment list is the only
 * authority, and every decision is derived from it without a second payment
 * state machine. The screen owns the network calls and the browser; this file
 * owns the rules that can be unit-tested in plain Node.
 */

import type { Booking, Payment } from "@clutchd/contracts";
import { MobileApiError } from "@clutchd/mobile-core/api";

import { bookingReference } from "./format.ts";

export const CHECKOUT_METHOD = "razorpay" as const;
export const CHECKOUT_PATH = "/pay";
export const CUSTOMER_PAYMENT_RETURN_URL =
  "clutchd-customer://payment/return";

/** SecureStore key for the pending booking only; never a URL or token. */
export const PAYMENT_RECOVERY_STORAGE_KEY =
  "clutchd.customer.payment-recovery";
/** A checkout token lives 15 minutes; a kill/relaunch recovery context is
 * bounded generously enough for a slow UPI/3-D Secure flow, but not forever. */
export const PAYMENT_RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RECOVERY_FUTURE_SKEW_MS = 5 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[\x20-\x7e]{1,80}$/;
const PAYMENT_METHODS = ["razorpay", "cash", "qr"] as const;
const PAYMENT_STATUSES = [
  "created",
  "pending",
  "captured",
  "failed",
  "cancelled",
  "refund_pending",
  "refunded",
] as const;

/** Checkout conflicts mean the server's state already moved on. */
const CHECKOUT_CONFLICT_CODES = ["already_paid", "payment_conflict"] as const;
/** Cancelling a stale attempt can race the gateway/webhook state. */
const CANCEL_PAYMENT_CONFLICT_CODES = [
  "already_paid",
  "payment_not_active",
] as const;

export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface CheckoutSession {
  payment_id: string;
  method: "razorpay";
  amount_paise: number;
  currency: "INR";
  checkout_url: string;
  expires_at: string;
}

export interface PaymentRecoveryContext {
  booking_id: string;
  /** Epoch milliseconds. */
  created_at: number;
}

export type PaymentRecoveryKind =
  | "paid"
  | "reconciliation"
  | "refunded"
  | "razorpay_active"
  | "cash_waiting"
  | "qr_waiting"
  | "none";

export interface PaymentRecovery {
  kind: PaymentRecoveryKind;
  /** The payment that determined the state, when there is one. */
  payment: Payment | null;
}

export interface PaymentReceipt {
  bookingReference: string;
  serviceDescription: string;
  providerName: string | null;
  amountPaise: number;
  currency: string;
  method: PaymentMethod;
  capturedAt: string | null;
  gatewayPaymentId: string | null;
  status: string;
}

function malformed(field: string): MobileApiError {
  return new MobileApiError({
    kind: "malformed",
    code: "malformed",
    cause: new Error(`Invalid payment response field: ${field}`),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(
  record: Record<string, unknown>,
  field: string,
  maxLength = 256,
): string {
  const value = record[field];
  if (typeof value !== "string") throw malformed(field);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw malformed(field);
  }
  return trimmed;
}

function optionalString(
  record: Record<string, unknown>,
  field: string,
  maxLength = 512,
): string | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > maxLength) {
    throw malformed(field);
  }
  return value || null;
}

function optionalSafeInteger(
  record: Record<string, unknown>,
  field: string,
): number | null {
  const value = record[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw malformed(field);
  }
  return value;
}

function isPaymentMethod(value: string): value is PaymentMethod {
  return (PAYMENT_METHODS as readonly string[]).includes(value);
}

function isPaymentStatus(value: string): boolean {
  return (PAYMENT_STATUSES as readonly string[]).includes(value);
}

/**
 * The backend emits `${PUBLIC_CHECKOUT_ORIGIN}/pay#t=${token}`.
 *
 * A URL parser is deliberately avoided here: React Native's URL polyfill is
 * narrower than the browser's, and the exact shape is already a contract. The
 * pattern rejects HTTP, credentials, a query, a different path, an empty token,
 * whitespace and any extra fragment parameter.
 */
export function isValidCheckoutUrl(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  return /^https:\/\/[^/?#@\s]+\/pay#t=[A-Za-z0-9_-]+$/.test(value);
}

export function parseCheckoutSession(value: unknown): CheckoutSession {
  if (!isRecord(value)) throw malformed("body");

  const paymentId = requiredString(value, "payment_id", 64);
  if (!UUID_PATTERN.test(paymentId)) throw malformed("payment_id");

  const method = requiredString(value, "method", 32);
  if (method !== CHECKOUT_METHOD) throw malformed("method");

  const amount = value.amount_paise;
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    throw malformed("amount_paise");
  }

  const currency = requiredString(value, "currency", 3).toUpperCase();
  if (currency !== "INR") throw malformed("currency");

  const checkoutUrl = requiredString(value, "checkout_url", 2048);
  if (!isValidCheckoutUrl(checkoutUrl)) throw malformed("checkout_url");

  const expiresAt = requiredString(value, "expires_at", 64);
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw malformed("expires_at");
  }

  return {
    payment_id: paymentId,
    method: CHECKOUT_METHOD,
    amount_paise: amount,
    currency: "INR",
    checkout_url: checkoutUrl,
    expires_at: expiresAt,
  };
}

function validatePayment(value: unknown): Payment {
  if (!isRecord(value)) throw malformed("payment");
  const id = requiredString(value, "id", 64);
  if (!UUID_PATTERN.test(id)) throw malformed("payment.id");
  const bookingId = requiredString(value, "booking_id", 64);
  if (!UUID_PATTERN.test(bookingId)) throw malformed("payment.booking_id");

  const method = requiredString(value, "method", 32);
  if (!isPaymentMethod(method)) throw malformed("payment.method");
  const status = requiredString(value, "status", 40);
  // Fail closed: an unrecognised status must surface as a verification error,
  // never silently fall through to "no payment" and expose a Pay button.
  if (!isPaymentStatus(status)) throw malformed("payment.status");
  const amount = value.amount_paise;
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  ) {
    throw malformed("payment.amount_paise");
  }
  requiredString(value, "currency", 8);
  optionalString(value, "gateway_order_id", 128);
  optionalString(value, "gateway_payment_id", 128);
  optionalSafeInteger(value, "gateway_amount_paise");
  optionalString(value, "gateway_currency", 8);
  optionalString(value, "gateway_captured_at", 64);
  optionalString(value, "manual_reference", 256);
  optionalString(value, "failure_reason", 256);
  optionalString(value, "captured_at", 64);
  optionalString(value, "refunded_at", 64);
  requiredString(value, "created_at", 64);

  if (
    value.manual_reconciliation_required !== undefined &&
    typeof value.manual_reconciliation_required !== "boolean"
  ) {
    throw malformed("payment.manual_reconciliation_required");
  }

  return value as unknown as Payment;
}

/**
 * A payment-list failure must never become an empty list. The API client throws
 * on HTTP/network failures; this function additionally rejects a malformed
 * body, so the screen can show a verification error instead of a Pay button.
 */
export function parsePaymentList(value: unknown): Payment[] {
  if (!Array.isArray(value)) throw malformed("payments");
  return value.map((item) => validatePayment(item));
}

export function parsePayment(value: unknown): Payment {
  return validatePayment(value);
}

/**
 * Recovery precedence, matching the Web payment recovery semantics:
 * captured (without a reconciliation flag) wins; reconciliation/refund-pending
 * blocks anything else; an explicit refund is next; then the active attempt.
 */
export function derivePaymentRecovery(
  payments: readonly Payment[],
): PaymentRecovery {
  const captured = payments.find(
    (payment) =>
      payment.status === "captured" &&
      payment.manual_reconciliation_required !== true,
  );
  if (captured) return { kind: "paid", payment: captured };

  const reconciliation = payments.find(
    (payment) =>
      payment.manual_reconciliation_required === true ||
      payment.status === "refund_pending",
  );
  if (reconciliation) {
    return { kind: "reconciliation", payment: reconciliation };
  }

  const refunded = payments.find((payment) => payment.status === "refunded");
  if (refunded) return { kind: "refunded", payment: refunded };

  const active = payments.find(
    (payment) =>
      (payment.status === "created" || payment.status === "pending") &&
      payment.manual_reconciliation_required !== true,
  );
  if (active) {
    if (active.method === "razorpay") {
      return { kind: "razorpay_active", payment: active };
    }
    if (active.method === "cash") {
      return { kind: "cash_waiting", payment: active };
    }
    return { kind: "qr_waiting", payment: active };
  }

  return { kind: "none", payment: null };
}

export function paymentStateResolved(recovery: PaymentRecovery): boolean {
  return (
    recovery.kind === "paid" ||
    recovery.kind === "reconciliation" ||
    recovery.kind === "refunded"
  );
}

/**
 * True while a post-browser poll can still learn something new: the booking is
 * awaiting payment and the attempt is active (the webhook may not have arrived)
 * or not yet visible. Settled, refunded and reconciliation states stop.
 */
export function shouldContinueRecovery(
  recovery: PaymentRecovery,
  bookingStatus: string,
): boolean {
  if (paymentStateResolved(recovery)) return false;
  if (bookingStatus !== "payment_pending") return false;
  return recovery.kind === "razorpay_active" || recovery.kind === "none";
}

/**
 * A successful read is not proof that payment finished. The local recovery
 * context is only disposable once the server shows a settled/reconciliation
 * state, no active unresolved attempt, or a booking that can no longer take
 * this payment. An active Razorpay attempt on a payment-pending booking is
 * kept so a late webhook can still be reconciled after a kill/relaunch.
 */
export function shouldClearPaymentRecoveryContext(
  recovery: PaymentRecovery,
  bookingStatus: string,
): boolean {
  if (recovery.kind === "razorpay_active") {
    return bookingStatus !== "payment_pending";
  }
  return true;
}

/**
 * The stored context belongs to one booking. Another booking's detail screen
 * must never clear it just because its own payment list is settled or empty.
 */
export function shouldClearStoredPaymentRecoveryContext(
  context: PaymentRecoveryContext | null,
  bookingId: string,
  recovery: PaymentRecovery,
  bookingStatus: string,
): boolean {
  if (!context || context.booking_id !== bookingId) return false;
  return shouldClearPaymentRecoveryContext(recovery, bookingStatus);
}

export function canStartNewPayment(
  bookingStatus: string,
  recovery: PaymentRecovery,
): boolean {
  return bookingStatus === "payment_pending" && recovery.kind === "none";
}

export function canResumePayment(recovery: PaymentRecovery): boolean {
  return recovery.kind === "razorpay_active";
}

export function canCancelPaymentAttempt(recovery: PaymentRecovery): boolean {
  return recovery.kind === "razorpay_active";
}

/** Checkout refusals that prove the server state is newer than this screen. */
export function isCheckoutConflict(
  error: MobileApiError | null | undefined,
): boolean {
  return (
    error !== null &&
    error !== undefined &&
    (CHECKOUT_CONFLICT_CODES as readonly string[]).includes(error.code)
  );
}

/** Cancel refusals that prove the server state is newer than this screen. */
export function isCancelPaymentConflict(
  error: MobileApiError | null | undefined,
): boolean {
  return (
    error !== null &&
    error !== undefined &&
    (CANCEL_PAYMENT_CONFLICT_CODES as readonly string[]).includes(error.code)
  );
}

function positiveSafeInteger(value: number | null | undefined): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : null;
}

/**
 * A receipt exists only for a server-captured payment that is not flagged for
 * manual reconciliation. Uncaptured/refunded rows never become a receipt.
 */
export function buildPaymentReceipt(
  booking: Pick<Booking, "id" | "provider_name">,
  payment: Payment,
  serviceDescription: string,
): PaymentReceipt | null {
  if (
    payment.status !== "captured" ||
    payment.manual_reconciliation_required === true
  ) {
    return null;
  }
  const amountPaise =
    positiveSafeInteger(payment.gateway_amount_paise) ?? payment.amount_paise;
  return {
    bookingReference: bookingReference(booking.id),
    serviceDescription,
    providerName: booking.provider_name ?? null,
    amountPaise,
    currency: payment.gateway_currency ?? payment.currency,
    method: payment.method,
    capturedAt: payment.gateway_captured_at ?? payment.captured_at ?? null,
    gatewayPaymentId: payment.gateway_payment_id ?? null,
    status: payment.status,
  };
}

/** One printable-ASCII key per checkout-session request (backend max 80). */
export function newCheckoutIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  if (cryptoApi?.randomUUID) return `pay-${cryptoApi.randomUUID()}`;
  const random = Math.random().toString(16).slice(2, 10);
  return `pay-${Date.now().toString(16)}-${random}`;
}

export function isValidIdempotencyKey(value: string): boolean {
  return IDEMPOTENCY_PATTERN.test(value);
}

export function createPaymentRecoveryContext(
  bookingId: string,
  now: number = Date.now(),
): PaymentRecoveryContext {
  if (!UUID_PATTERN.test(bookingId)) {
    throw new Error("A valid booking id is required for payment recovery");
  }
  return { booking_id: bookingId, created_at: now };
}

export function serializePaymentRecoveryContext(
  context: PaymentRecoveryContext,
): string {
  return JSON.stringify(context);
}

/**
 * Parses the small recovery context after a kill/relaunch. Only the booking id
 * and creation time are stored; a malformed, future-dated or stale value is
 * ignored, which makes the return route fall back to its neutral message.
 */
export function parsePaymentRecoveryContext(
  raw: string | null | undefined,
  now: number = Date.now(),
  maxAgeMs: number = PAYMENT_RECOVERY_MAX_AGE_MS,
): PaymentRecoveryContext | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const bookingId = value.booking_id;
  const createdAt = value.created_at;
  if (typeof bookingId !== "string" || !UUID_PATTERN.test(bookingId)) {
    return null;
  }
  if (
    typeof createdAt !== "number" ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0
  ) {
    return null;
  }
  const age = now - createdAt;
  if (age < -RECOVERY_FUTURE_SKEW_MS || age > maxAgeMs) return null;
  return { booking_id: bookingId, created_at: createdAt };
}
