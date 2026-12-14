/**
 * Authenticated Customer payment endpoints.
 *
 * These wrappers deliberately do not compute amounts, choose a payment method,
 * or interpret browser redirects. They call the existing authenticated
 * `ApiClient` (bearer injection and one refresh-and-retry live there) and parse
 * the response before any caller can act on it.
 */

import type { Payment } from "@clutchd/contracts";
import type { ApiClient } from "@clutchd/mobile-core/api";
import { MobileApiError } from "@clutchd/mobile-core/api";

import {
  CHECKOUT_METHOD,
  isValidIdempotencyKey,
  parseCheckoutSession,
  parsePayment,
  parsePaymentList,
  type CheckoutSession,
} from "./payments.ts";

export function checkoutSessionPath(bookingId: string): string {
  return `/api/v1/payments/bookings/${encodeURIComponent(bookingId)}/checkout-session`;
}

export function bookingPaymentsPath(bookingId: string): string {
  return `/api/v1/payments/bookings/${encodeURIComponent(bookingId)}`;
}

export function cancelPaymentPath(paymentId: string): string {
  return `/api/v1/payments/${encodeURIComponent(paymentId)}/cancel`;
}

/**
 * Creates or reuses the booking's payment intent and returns a fresh hosted
 * checkout URL. The amount is always server-owned; only the method is sent.
 */
export async function createCheckoutSession(
  api: ApiClient,
  bookingId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
): Promise<CheckoutSession> {
  if (!isValidIdempotencyKey(idempotencyKey)) {
    throw new MobileApiError({
      kind: "malformed",
      code: "invalid_idempotency_key",
      status: 422,
    });
  }
  const body = await api.post<unknown>(checkoutSessionPath(bookingId), {
    body: { method: CHECKOUT_METHOD },
    headers: { "Idempotency-Key": idempotencyKey },
    signal,
  });
  return parseCheckoutSession(body);
}

/**
 * The payment list is the only payment authority. A request or parsing failure
 * throws, so callers cannot accidentally render an empty list as "no attempt".
 */
export async function fetchBookingPayments(
  api: ApiClient,
  bookingId: string,
  signal?: AbortSignal,
): Promise<Payment[]> {
  const body = await api.get<unknown>(bookingPaymentsPath(bookingId), {
    signal,
  });
  return parsePaymentList(body);
}

/**
 * Cancels an unpaid attempt. The endpoint takes no request body; sending one
 * would be an invented contract.
 */
export async function cancelPaymentAttempt(
  api: ApiClient,
  paymentId: string,
  signal?: AbortSignal,
): Promise<Payment> {
  const body = await api.post<unknown>(cancelPaymentPath(paymentId), {
    signal,
  });
  return parsePayment(body);
}
