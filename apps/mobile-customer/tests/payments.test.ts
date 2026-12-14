import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { Booking, Payment } from "@clutchd/contracts";
import { MobileApiError } from "@clutchd/mobile-core/api";

import { formatPaise } from "../src/lib/format.ts";
import {
  buildPaymentReceipt,
  canCancelPaymentAttempt,
  canResumePayment,
  canStartNewPayment,
  createPaymentRecoveryContext,
  derivePaymentRecovery,
  isValidCheckoutUrl,
  isValidIdempotencyKey,
  newCheckoutIdempotencyKey,
  parseCheckoutSession,
  parsePayment,
  parsePaymentList,
  parsePaymentRecoveryContext,
  PAYMENT_RECOVERY_MAX_AGE_MS,
  paymentStateResolved,
  serializePaymentRecoveryContext,
  shouldContinueRecovery,
} from "../src/lib/payments.ts";

const BOOKING_ID = "22222222-2222-4222-8222-222222222222";
const PAYMENT_ID = "11111111-1111-4111-8111-111111111111";

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    method: "razorpay",
    status: "created",
    amount_paise: 125_000,
    currency: "INR",
    gateway_order_id: "order_1",
    gateway_payment_id: null,
    created_at: "2026-12-14T10:00:00.000Z",
    ...overrides,
  };
}

function checkout(overrides: Record<string, unknown> = {}) {
  return {
    payment_id: PAYMENT_ID,
    method: "razorpay",
    amount_paise: 125_000,
    currency: "INR",
    checkout_url: "https://checkout.clutchd.com/pay#t=token_abc-123",
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    ...overrides,
  };
}

function isMalformed(error: unknown): boolean {
  return (
    error instanceof MobileApiError &&
    error.kind === "malformed" &&
    error.code === "malformed"
  );
}

describe("payment recovery precedence", () => {
  it("prefers a captured payment over an active attempt", () => {
    const recovery = derivePaymentRecovery([
      payment({ id: PAYMENT_ID, status: "pending" }),
      payment({
        id: "33333333-3333-4333-8333-333333333333",
        status: "captured",
        captured_at: "2026-12-14T10:05:00.000Z",
      }),
    ]);
    assert.equal(recovery.kind, "paid");
    assert.equal(recovery.payment?.status, "captured");
  });

  it("does not treat a captured payment flagged for reconciliation as paid", () => {
    const recovery = derivePaymentRecovery([
      payment({ status: "captured", manual_reconciliation_required: true }),
    ]);
    assert.equal(recovery.kind, "reconciliation");
  });

  it("blocks active attempts while refund is pending", () => {
    const recovery = derivePaymentRecovery([
      payment({ status: "pending" }),
      payment({
        id: "33333333-3333-4333-8333-333333333333",
        status: "refund_pending",
      }),
    ]);
    assert.equal(recovery.kind, "reconciliation");
  });

  it("reports an explicit refund", () => {
    const recovery = derivePaymentRecovery([payment({ status: "refunded" })]);
    assert.equal(recovery.kind, "refunded");
  });

  it("reports an active Razorpay attempt as resumable", () => {
    for (const status of ["created", "pending"]) {
      const recovery = derivePaymentRecovery([payment({ status })]);
      assert.equal(recovery.kind, "razorpay_active");
      assert.equal(canResumePayment(recovery), true);
      assert.equal(canCancelPaymentAttempt(recovery), true);
    }
  });

  it("keeps cash and QR as informational waiting states", () => {
    assert.equal(
      derivePaymentRecovery([payment({ method: "cash" })]).kind,
      "cash_waiting",
    );
    assert.equal(
      derivePaymentRecovery([payment({ method: "qr" })]).kind,
      "qr_waiting",
    );
  });

  it("reports no active attempt for closed or empty lists", () => {
    assert.equal(derivePaymentRecovery([]).kind, "none");
    assert.equal(
      derivePaymentRecovery([payment({ status: "failed" })]).kind,
      "none",
    );
    assert.equal(
      derivePaymentRecovery([payment({ status: "cancelled" })]).kind,
      "none",
    );
  });

  it("only allows a new payment while the booking awaits payment", () => {
    const none = derivePaymentRecovery([]);
    assert.equal(canStartNewPayment("payment_pending", none), true);
    assert.equal(canStartNewPayment("completed", none), false);
    assert.equal(
      canStartNewPayment("payment_pending", derivePaymentRecovery([payment()])),
      false,
    );
  });

  it("stops polling once the server state is settled", () => {
    const paid = derivePaymentRecovery([payment({ status: "captured" })]);
    assert.equal(paymentStateResolved(paid), true);
    assert.equal(shouldContinueRecovery(paid, "payment_pending"), false);
    assert.equal(
      shouldContinueRecovery(derivePaymentRecovery([payment()]), "payment_pending"),
      true,
    );
    assert.equal(
      shouldContinueRecovery(derivePaymentRecovery([payment()]), "completed"),
      false,
    );
  });
});

describe("payment response validation", () => {
  it("accepts a well-formed checkout session", () => {
    const parsed = parseCheckoutSession(checkout());
    assert.equal(parsed.payment_id, PAYMENT_ID);
    assert.equal(parsed.amount_paise, 125_000);
    assert.equal(parsed.currency, "INR");
  });

  it("rejects a malformed payment id", () => {
    assert.throws(
      () => parseCheckoutSession(checkout({ payment_id: "not-a-uuid" })),
      isMalformed,
    );
  });

  it("rejects a non-Razorpay method", () => {
    assert.throws(
      () => parseCheckoutSession(checkout({ method: "cash" })),
      isMalformed,
    );
  });

  it("rejects non-positive, fractional and unsafe amounts", () => {
    for (const amount of [0, -1, 10.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.throws(
        () => parseCheckoutSession(checkout({ amount_paise: amount })),
        isMalformed,
      );
    }
  });

  it("rejects a non-INR currency", () => {
    assert.throws(
      () => parseCheckoutSession(checkout({ currency: "USD" })),
      isMalformed,
    );
  });

  it("rejects past and unparseable expiry values", () => {
    for (const expires_at of [
      "not-a-date",
      new Date(Date.now() - 60_000).toISOString(),
    ]) {
      assert.throws(
        () => parseCheckoutSession(checkout({ expires_at })),
        isMalformed,
      );
    }
  });

  it("rejects an empty or non-object body", () => {
    assert.throws(() => parseCheckoutSession(null), isMalformed);
    assert.throws(() => parseCheckoutSession({}), isMalformed);
  });

  it("accepts only the exact HTTPS /pay token-fragment shape", () => {
    assert.equal(
      isValidCheckoutUrl("https://pay.clutchd.com/pay#t=abc_DEF-123"),
      true,
    );
    for (const url of [
      "http://pay.clutchd.com/pay#t=token",
      "https://pay.clutchd.com/pay?t=token",
      "https://pay.clutchd.com/pay#t=",
      "https://user:pass@pay.clutchd.com/pay#t=token",
      "https://pay.clutchd.com/checkout#t=token",
      "https://pay.clutchd.com/pay#t=token&x=1",
      "https://pay.clutchd.com/pay#token",
      "https://pay.clutchd.com/pay#t=token with space",
    ]) {
      assert.equal(isValidCheckoutUrl(url), false, url);
    }
  });

  it("rejects a checkout URL that is not the expected shape", () => {
    assert.throws(
      () =>
        parseCheckoutSession(
          checkout({ checkout_url: "https://pay.clutchd.com/pay?x=1" }),
        ),
      isMalformed,
    );
  });
});

describe("payment list parsing", () => {
  it("parses a valid list", () => {
    const list = parsePaymentList([payment()]);
    assert.equal(list.length, 1);
    assert.equal(parsePayment(list[0]).id, PAYMENT_ID);
  });

  it("never converts a malformed or failed body into an empty list", () => {
    assert.throws(() => parsePaymentList({}), isMalformed);
    assert.throws(() => parsePaymentList(null), isMalformed);
    assert.throws(
      () => parsePaymentList([payment({ id: "broken" })]),
      isMalformed,
    );
  });

  it("allows an honestly empty list", () => {
    assert.deepEqual(parsePaymentList([]), []);
  });
});

describe("idempotency keys", () => {
  it("generates unique printable-ASCII keys accepted by the backend limit", () => {
    const keys = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const key = newCheckoutIdempotencyKey();
      keys.add(key);
      assert.equal(isValidIdempotencyKey(key), true);
      assert.ok(key.length <= 80);
    }
    assert.equal(keys.size, 100);
  });

  it("rejects non-printable or oversized keys", () => {
    assert.equal(isValidIdempotencyKey("key\nwith-newline"), false);
    assert.equal(isValidIdempotencyKey("x".repeat(81)), false);
    assert.equal(isValidIdempotencyKey("good-key_123"), true);
  });
});

describe("payment receipts", () => {
  const booking = { id: BOOKING_ID, provider_name: "Ravi Motors" } as Pick<
    Booking,
    "id" | "provider_name"
  >;

  it("exists only for a server-captured payment", () => {
    assert.equal(
      buildPaymentReceipt(booking, payment({ status: "pending" }), "Flat tyre"),
      null,
    );
    assert.equal(
      buildPaymentReceipt(booking, payment({ status: "failed" }), "Flat tyre"),
      null,
    );
    assert.equal(
      buildPaymentReceipt(
        booking,
        payment({ status: "captured", manual_reconciliation_required: true }),
        "Flat tyre",
      ),
      null,
    );
  });

  it("uses server amounts and timestamps without recomputation", () => {
    const receipt = buildPaymentReceipt(
      booking,
      payment({
        status: "captured",
        amount_paise: 125_000,
        gateway_amount_paise: 124_999,
        gateway_currency: "INR",
        gateway_payment_id: "pay_123",
        captured_at: "2026-12-14T10:00:00.000Z",
        gateway_captured_at: "2026-12-14T10:01:00.000Z",
      }),
      "Flat tyre",
    );
    assert.ok(receipt);
    assert.equal(receipt.amountPaise, 124_999);
    assert.equal(receipt.capturedAt, "2026-12-14T10:01:00.000Z");
    assert.equal(receipt.gatewayPaymentId, "pay_123");
    assert.equal(receipt.providerName, "Ravi Motors");
    assert.equal(receipt.status, "captured");
  });

  it("formats whole-rupee paise exactly and refuses floats", () => {
    assert.equal(formatPaise(125_000), "₹1,250");
    assert.throws(() => formatPaise(125_000.5), TypeError);
  });
});

describe("SecureStore recovery context", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");

  it("stores only the booking id and creation time", () => {
    const context = createPaymentRecoveryContext(BOOKING_ID, now);
    const raw = serializePaymentRecoveryContext(context);
    assert.deepEqual(JSON.parse(raw), {
      booking_id: BOOKING_ID,
      created_at: now,
    });
    assert.equal(raw.includes("checkout"), false);
    assert.equal(raw.includes("token"), false);
  });

  it("rejects an invalid booking id", () => {
    assert.throws(() => createPaymentRecoveryContext("not-a-uuid", now));
  });

  it("round-trips a fresh context", () => {
    const raw = serializePaymentRecoveryContext(
      createPaymentRecoveryContext(BOOKING_ID, now),
    );
    assert.deepEqual(parsePaymentRecoveryContext(raw, now + 1_000), {
      booking_id: BOOKING_ID,
      created_at: now,
    });
  });

  it("ignores malformed, future-dated and stale contexts", () => {
    assert.equal(parsePaymentRecoveryContext("not-json", now), null);
    assert.equal(parsePaymentRecoveryContext("{}", now), null);
    assert.equal(
      parsePaymentRecoveryContext(
        JSON.stringify({ booking_id: "bad", created_at: now }),
        now,
      ),
      null,
    );
    assert.equal(
      parsePaymentRecoveryContext(
        serializePaymentRecoveryContext(
          createPaymentRecoveryContext(BOOKING_ID, now),
        ),
        now - 10 * 60_000,
      ),
      null,
    );
    assert.equal(
      parsePaymentRecoveryContext(
        serializePaymentRecoveryContext(
          createPaymentRecoveryContext(BOOKING_ID, now),
        ),
        now + PAYMENT_RECOVERY_MAX_AGE_MS + 1,
      ),
      null,
    );
  });
});
