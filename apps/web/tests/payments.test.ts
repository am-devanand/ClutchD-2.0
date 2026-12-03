import assert from "node:assert/strict";
import test from "node:test";
import type { PaymentIntent } from "@clutchd/contracts";
import {
  canOpenRazorpay,
  canSimulateCapture,
  isPaymentTestMode,
  razorpayCheckoutOptions,
} from "../src/lib/payments.ts";

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    payment_id: "p1",
    method: "razorpay",
    status: "created",
    amount_paise: 123_400,
    currency: "INR",
    gateway_order_id: null,
    razorpay_key_id: null,
    upi_uri: null,
    ...overrides,
  };
}

test("test mode requires an explicit opt-in", () => {
  assert.equal(isPaymentTestMode("true"), true);
  assert.equal(isPaymentTestMode("1"), true);
  assert.equal(isPaymentTestMode(undefined), false);
  assert.equal(isPaymentTestMode("false"), false);
});

test("simulate capture is hidden outside test mode", () => {
  assert.equal(canSimulateCapture(intent(), false), false);
  assert.equal(canSimulateCapture(intent(), true), true);
  // A configured gateway must never offer the fake capture button.
  assert.equal(
    canSimulateCapture(intent({ razorpay_key_id: "rzp_test_123" }), true),
    false,
  );
  assert.equal(canSimulateCapture(null, true), false);
});

test("razorpay checkout requires both a public key and an order", () => {
  assert.equal(canOpenRazorpay(intent()), false);
  assert.equal(
    canOpenRazorpay(intent({ razorpay_key_id: "rzp_test_123" })),
    false,
  );
  assert.equal(
    canOpenRazorpay(
      intent({ razorpay_key_id: "rzp_test_123", gateway_order_id: "order_1" }),
    ),
    true,
  );
});

test("razorpay options carry the server amount in paise", () => {
  const options = razorpayCheckoutOptions(
    intent({ razorpay_key_id: "rzp_test_123", gateway_order_id: "order_1" }),
    {
      name: "ClutchD",
      description: "Brake service",
      onSuccess: () => {},
    },
  );
  assert.ok(options);
  assert.equal(options.key, "rzp_test_123");
  assert.equal(options.order_id, "order_1");
  assert.equal(options.amount, 123_400);
  assert.equal(options.currency, "INR");
  assert.equal(options.notes?.payment_id, "p1");
});

test("razorpay options are null when the gateway is not configured", () => {
  assert.equal(
    razorpayCheckoutOptions(intent(), {
      name: "ClutchD",
      description: "Brake service",
      onSuccess: () => {},
    }),
    null,
  );
});
