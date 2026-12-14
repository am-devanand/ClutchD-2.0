import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { ApiClient } from "@clutchd/mobile-core/api";
import { MobileApiError } from "@clutchd/mobile-core/api";

import {
  bookingPaymentsPath,
  cancelPaymentAttempt,
  cancelPaymentPath,
  checkoutSessionPath,
  createCheckoutSession,
  fetchBookingPayments,
} from "../src/lib/payment-api.ts";

const BOOKING_ID = "22222222-2222-4222-8222-222222222222";
const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";

interface Call {
  method: "get" | "post";
  path: string;
  options: Record<string, unknown>;
}

function fakeApi(
  responder: (call: Call) => unknown = () => ({}),
): { api: ApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const api = {
    get: async (path: string, options: Record<string, unknown>) => {
      const call = { method: "get" as const, path, options };
      calls.push(call);
      return responder(call);
    },
    post: async (path: string, options: Record<string, unknown>) => {
      const call = { method: "post" as const, path, options };
      calls.push(call);
      return responder(call);
    },
  } as unknown as ApiClient;
  return { api, calls };
}

function validPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    method: "razorpay",
    status: "created",
    amount_paise: 125_000,
    currency: "INR",
    gateway_order_id: "order_1",
    gateway_payment_id: null,
    manual_reconciliation_required: false,
    failure_reason: null,
    captured_at: null,
    refunded_at: null,
    created_at: "2026-12-14T10:00:00.000Z",
    ...overrides,
  };
}

function validCheckout() {
  return {
    payment_id: PAYMENT_ID,
    method: "razorpay",
    amount_paise: 125_000,
    currency: "INR",
    checkout_url: "https://pay.clutchd.com/pay#t=token_123",
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
  };
}

describe("checkout-session API wrapper", () => {
  it("uses the authenticated checkout-session endpoint and sends only the method", async () => {
    const { api, calls } = fakeApi(() => validCheckout());
    const session = await createCheckoutSession(api, BOOKING_ID, "key-123");

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.method, "post");
    assert.equal(
      calls[0]!.path,
      `/api/v1/payments/bookings/${BOOKING_ID}/checkout-session`,
    );
    assert.deepEqual(calls[0]!.options.body, { method: "razorpay" });
    assert.deepEqual(calls[0]!.options.headers, {
      "Idempotency-Key": "key-123",
    });
    assert.equal("auth" in calls[0]!.options, false);
    assert.equal(session.payment_id, PAYMENT_ID);
  });

  it("exposes stable path helpers", () => {
    assert.equal(
      checkoutSessionPath(BOOKING_ID),
      `/api/v1/payments/bookings/${BOOKING_ID}/checkout-session`,
    );
    assert.equal(
      bookingPaymentsPath(BOOKING_ID),
      `/api/v1/payments/bookings/${BOOKING_ID}`,
    );
    assert.equal(
      cancelPaymentPath(PAYMENT_ID),
      `/api/v1/payments/${PAYMENT_ID}/cancel`,
    );
  });

  it("rejects an invalid idempotency key before calling the API", async () => {
    const { api, calls } = fakeApi(() => validCheckout());
    await assert.rejects(
      () => createCheckoutSession(api, BOOKING_ID, "bad\nkey"),
      (error: unknown) =>
        error instanceof MobileApiError &&
        error.code === "invalid_idempotency_key",
    );
    assert.equal(calls.length, 0);
  });

  it("rejects a malformed checkout response", async () => {
    const { api } = fakeApi(() => ({ ...validCheckout(), currency: "USD" }));
    await assert.rejects(
      () => createCheckoutSession(api, BOOKING_ID, "key-123"),
      (error: unknown) =>
        error instanceof MobileApiError && error.code === "malformed",
    );
  });
});

describe("booking payments API wrapper", () => {
  it("reads the newest-first payment list from the booking endpoint", async () => {
    const { api, calls } = fakeApi(() => [validPayment()]);
    const payments = await fetchBookingPayments(api, BOOKING_ID);

    assert.equal(calls[0]!.method, "get");
    assert.equal(calls[0]!.path, `/api/v1/payments/bookings/${BOOKING_ID}`);
    assert.equal(payments.length, 1);
    assert.equal(payments[0]!.id, PAYMENT_ID);
  });

  it("propagates a request failure instead of returning an empty list", async () => {
    const { api } = fakeApi(() => {
      throw new MobileApiError({ kind: "network", code: "network" });
    });
    await assert.rejects(
      () => fetchBookingPayments(api, BOOKING_ID),
      (error: unknown) =>
        error instanceof MobileApiError && error.kind === "network",
    );
  });

  it("rejects a malformed body instead of returning an empty list", async () => {
    const { api } = fakeApi(() => ({ payments: [] }));
    await assert.rejects(
      () => fetchBookingPayments(api, BOOKING_ID),
      (error: unknown) =>
        error instanceof MobileApiError && error.code === "malformed",
    );
  });
});

describe("cancel attempt API wrapper", () => {
  it("posts to the cancel endpoint without inventing a body", async () => {
    const { api, calls } = fakeApi(() =>
      validPayment({ status: "cancelled" }),
    );
    const result = await cancelPaymentAttempt(api, PAYMENT_ID);

    assert.equal(calls[0]!.method, "post");
    assert.equal(calls[0]!.path, `/api/v1/payments/${PAYMENT_ID}/cancel`);
    assert.equal(Object.hasOwn(calls[0]!.options, "body"), false);
    assert.equal(result.status, "cancelled");
  });
});
