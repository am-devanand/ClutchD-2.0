import assert from "node:assert/strict";
import test from "node:test";
import type { Payment, PaymentIntent } from "@clutchd/contracts";
import {
  activePaymentAttempt,
  canOpenRazorpay,
  canSimulateCapture,
  capturedPayment,
  classifyPaymentError,
  isActivePaymentAttempt,
  isCapturedPayment,
  isPaymentTestMode,
  needsReconciliation,
  paymentPlan,
  paymentRecovery,
  paymentSwitchSteps,
  razorpayCheckoutOptions,
  reconciliationPayment,
  shouldRefreshPaymentState,
  switchPaymentMethod,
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

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: "pay1",
    booking_id: "b1",
    method: "razorpay",
    status: "created",
    amount_paise: 123_400,
    currency: "INR",
    gateway_order_id: "order_1",
    gateway_payment_id: null,
    created_at: "2026-06-01T10:00:00Z",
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

// ── H2: reload / restore an existing attempt ───────────────────────────────

test("created and pending attempts are active; terminal rows are not", () => {
  assert.equal(isActivePaymentAttempt(payment({ status: "created" })), true);
  assert.equal(isActivePaymentAttempt(payment({ status: "pending" })), true);
  for (const status of [
    "captured",
    "failed",
    "cancelled",
    "refund_pending",
    "refunded",
  ]) {
    assert.equal(isActivePaymentAttempt(payment({ status })), false, status);
  }
  assert.equal(isActivePaymentAttempt(null), false);
  assert.equal(isActivePaymentAttempt(undefined), false);
});

test("activePaymentAttempt uses the API's newest-first ordering", () => {
  const rows = [
    payment({ id: "new", status: "pending" }),
    payment({ id: "old", status: "created" }),
  ];
  assert.equal(activePaymentAttempt(rows)?.id, "new");
  assert.equal(
    activePaymentAttempt([
      payment({ id: "closed", status: "cancelled" }),
      payment({ id: "live", status: "created" }),
    ])?.id,
    "live",
  );
  assert.equal(activePaymentAttempt([]), null);
  assert.equal(activePaymentAttempt(null), null);
});

test("a reload with an existing intent recovers the active attempt, not a new one", () => {
  // This mirrors `test_pending_intent_is_reused_after_reload`: the page must
  // render the saved attempt and never fall through to "create a payment".
  const rows = [
    payment({ id: "stored", method: "razorpay", status: "created" }),
    payment({ id: "older", method: "cash", status: "failed" }),
  ];
  const recovery = paymentRecovery(rows);
  assert.equal(recovery.kind, "active");
  assert.equal(recovery.kind === "active" && recovery.payment.id, "stored");

  const plan = paymentPlan(rows, "razorpay");
  assert.equal(plan.kind, "resume");
  assert.equal(plan.kind === "resume" && plan.payment.id, "stored");
});

test("a different method plans a switch instead of creating a second order", () => {
  const rows = [payment({ id: "stored", method: "razorpay", status: "pending" })];
  const plan = paymentPlan(rows, "cash");
  assert.equal(plan.kind, "switch");
  assert.equal(plan.kind === "switch" && plan.from.id, "stored");
  assert.equal(plan.kind === "switch" && plan.method, "cash");
});

test("an empty payment list plans a fresh intent", () => {
  assert.deepEqual(paymentPlan([], "qr"), { kind: "create", method: "qr" });
  assert.deepEqual(paymentPlan(null, "cash"), { kind: "create", method: "cash" });
});

// ── H2: captured / reconciliation states block new payments ────────────────

test("captured wins over an older active row after a reload", () => {
  const rows = [
    payment({ id: "paid", status: "captured", gateway_payment_id: "pay_x" }),
    payment({ id: "attempt", status: "created" }),
  ];
  const recovery = paymentRecovery(rows);
  assert.equal(recovery.kind, "paid");
  assert.equal(recovery.kind === "paid" && recovery.payment.id, "paid");
  assert.equal(paymentPlan(rows, "cash").kind, "paid");
  assert.equal(capturedPayment(rows)?.id, "paid");
  assert.equal(isCapturedPayment(payment({ status: "captured" })), true);
  assert.equal(isCapturedPayment(payment({ status: "created" })), false);
});

test("refund/reconciliation states block a second payment", () => {
  const rows = [payment({ id: "held", status: "refund_pending" })];
  assert.equal(needsReconciliation(rows[0]), true);
  assert.equal(reconciliationPayment(rows)?.id, "held");
  assert.equal(paymentRecovery(rows).kind, "reconciliation");
  assert.equal(paymentPlan(rows, "razorpay").kind, "reconciliation");
  assert.equal(paymentRecovery([payment({ status: "refunded" })]).kind, "reconciliation");
  assert.equal(
    reconciliationPayment([payment({ manual_reconciliation_required: true })])?.id,
    "pay1",
  );
});

test("a late capture after cancellation is flagged for operator review", () => {
  const recovery = paymentRecovery([
    payment({
      status: "refund_pending",
      gateway_payment_id: "pay_late",
      failure_reason: "payment_not_active",
    }),
  ]);
  assert.equal(recovery.kind, "reconciliation");
  assert.equal(recovery.kind === "reconciliation" && recovery.lateCapture, true);
});

test("a normal refund-pending row is not reported as a late capture", () => {
  const recovery = paymentRecovery([
    payment({ status: "refund_pending", failure_reason: "amount_mismatch" }),
  ]);
  assert.equal(recovery.kind === "reconciliation" && recovery.lateCapture, false);
});

// ── H2: switch ordering and failure handling ───────────────────────────────

test("switch steps are ordered cancel then create", () => {
  assert.deepEqual(paymentSwitchSteps("razorpay", "cash"), [
    { step: "cancel", method: "razorpay" },
    { step: "create", method: "cash" },
  ]);
});

test("switchPaymentMethod cancels, refreshes, then creates", async () => {
  const calls: string[] = [];
  const outcome = await switchPaymentMethod({
    method: "cash",
    cancel: async () => {
      calls.push("cancel");
    },
    refresh: async () => {
      calls.push("refresh");
      return [];
    },
    create: async (method) => {
      calls.push(`create:${method}`);
      return intent({ method });
    },
  });
  assert.deepEqual(calls, ["cancel", "refresh", "create:cash"]);
  assert.equal(outcome.kind, "created");
});

test("a failed cancel never creates the replacement intent", async () => {
  let created = false;
  const outcome = await switchPaymentMethod({
    method: "cash",
    cancel: async () => {
      throw Object.assign(new Error("network down"), { status: 500 });
    },
    refresh: async () => {
      throw new Error("refresh must not run after a failed cancel");
    },
    create: async () => {
      created = true;
      return intent({ method: "cash" });
    },
  });
  assert.equal(created, false);
  assert.equal(outcome.kind, "cancel_failed");
});

test("a captured row appearing after cancel blocks the replacement", async () => {
  let created = false;
  const outcome = await switchPaymentMethod({
    method: "cash",
    cancel: async () => {},
    refresh: async () => [payment({ status: "captured" })],
    create: async () => {
      created = true;
      return intent({ method: "cash" });
    },
  });
  assert.equal(created, false);
  assert.deepEqual(outcome, { kind: "blocked", reason: "captured" });
});

test("a late reconciliation row appearing after cancel blocks the replacement", async () => {
  let created = false;
  const outcome = await switchPaymentMethod({
    method: "cash",
    cancel: async () => {},
    refresh: async () => [payment({ status: "refund_pending" })],
    create: async () => {
      created = true;
      return intent({ method: "cash" });
    },
  });
  assert.equal(created, false);
  assert.deepEqual(outcome, { kind: "blocked", reason: "reconciliation" });
});

test("an already-paid cancel is classified without creating a payment", async () => {
  const outcome = await switchPaymentMethod({
    method: "razorpay",
    cancel: async () => {
      throw Object.assign(new Error("Paid already"), {
        status: 409,
        code: "already_paid",
      });
    },
    refresh: async () => [],
    create: async () => {
      throw new Error("must not create");
    },
  });
  assert.equal(outcome.kind, "cancel_failed");
  assert.equal(
    outcome.kind === "cancel_failed" && outcome.errorKind,
    "already_paid",
  );
});

test("duplicate cancellation of a closed attempt is treated as closed", () => {
  // The API is idempotent for closed intents; if it returns the conflict code
  // the UI still refreshes rather than creating a new attempt.
  assert.equal(
    classifyPaymentError({ status: 409, code: "idempotency_closed" }),
    "closed",
  );
  assert.equal(shouldRefreshPaymentState("closed"), true);
});

test("payment errors map to stable, refresh-aware UI states", () => {
  assert.equal(classifyPaymentError({ code: "payment_method_conflict" }), "method_conflict");
  assert.equal(classifyPaymentError({ code: "already_paid" }), "already_paid");
  assert.equal(classifyPaymentError({ code: "duplicate_capture" }), "already_paid");
  assert.equal(classifyPaymentError({ code: "invalid_status" }), "invalid");
  assert.equal(classifyPaymentError({ code: "not_found" }), "not_found");
  assert.equal(classifyPaymentError({ code: "forbidden" }), "forbidden");
  assert.equal(classifyPaymentError(null), "network");
  assert.equal(classifyPaymentError({ status: 403 }), "forbidden");
  assert.equal(classifyPaymentError({ status: 404 }), "not_found");
  assert.equal(classifyPaymentError({ status: 500 }), "unknown");

  for (const kind of ["already_paid", "closed", "not_found", "invalid"] as const) {
    assert.equal(shouldRefreshPaymentState(kind), true, kind);
  }
  for (const kind of ["method_conflict", "forbidden", "network", "unknown"] as const) {
    assert.equal(shouldRefreshPaymentState(kind), false, kind);
  }
});
