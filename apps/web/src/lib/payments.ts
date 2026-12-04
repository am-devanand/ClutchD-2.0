/**
 * Payment presentation helpers.
 *
 * The fake gateway is only useful locally, so the "simulate capture" control is
 * gated behind an explicit build flag. Production builds show an honest
 * "online payment not configured" message instead of a button that could look
 * like a real payment.
 */

import type { Payment, PaymentIntent } from "@clutchd/contracts";

export type PaymentMethod = Payment["method"];

const ACTIVE_STATUSES = new Set(["created", "pending"]);
const CAPTURED_STATUSES = new Set(["captured"]);
const RECONCILIATION_STATUSES = new Set(["refund_pending", "refunded"]);

export function isActivePaymentAttempt(
  payment: Pick<Payment, "status"> | null | undefined,
): boolean {
  return Boolean(payment && ACTIVE_STATUSES.has(payment.status));
}

export function isCapturedPayment(
  payment: Pick<Payment, "status"> | null | undefined,
): boolean {
  return Boolean(payment && CAPTURED_STATUSES.has(payment.status));
}

/**
 * A payment that must not be treated as an ordinary unpaid row. Refund and
 * reconciliation statuses hold real (or disputed) money; the UI must explain
 * them and must not invite a second payment before an operator resolves them.
 */
export function needsReconciliation(
  payment:
    | Pick<Payment, "status" | "manual_reconciliation_required">
    | null
    | undefined,
): boolean {
  if (!payment) return false;
  return (
    RECONCILIATION_STATUSES.has(payment.status) ||
    payment.manual_reconciliation_required === true
  );
}

/** The newest active attempt, matching the API's newest-first ordering. */
export function activePaymentAttempt(
  payments: readonly Payment[] | null | undefined,
): Payment | null {
  return payments?.find(isActivePaymentAttempt) ?? null;
}

export function capturedPayment(
  payments: readonly Payment[] | null | undefined,
): Payment | null {
  return payments?.find(isCapturedPayment) ?? null;
}

/**
 * Prefer an actual refund/reconciliation row over a manual-review flag so the
 * warning names the authoritative status when both are present.
 */
export function reconciliationPayment(
  payments: readonly Payment[] | null | undefined,
): Payment | null {
  if (!payments) return null;
  return (
    payments.find((payment) => RECONCILIATION_STATUSES.has(payment.status)) ??
    payments.find((payment) => payment.manual_reconciliation_required === true) ??
    null
  );
}

export type PaymentRecovery =
  | { kind: "paid"; payment: Payment }
  | { kind: "reconciliation"; payment: Payment; lateCapture: boolean }
  | { kind: "active"; payment: Payment }
  | { kind: "none" };

/**
 * Derive the authoritative customer-facing state from the server payment list.
 * Captured wins, then reconciliation, then an active attempt. This is the only
 * source the page uses; local React state never decides that nothing is owed.
 */
export function paymentRecovery(
  payments: readonly Payment[] | null | undefined,
): PaymentRecovery {
  const paid = capturedPayment(payments);
  if (paid) return { kind: "paid", payment: paid };

  const reconciliation = reconciliationPayment(payments);
  if (reconciliation) {
    return {
      kind: "reconciliation",
      payment: reconciliation,
      lateCapture:
        reconciliation.status === "refund_pending" &&
        Boolean(reconciliation.gateway_payment_id) &&
        ["payment_not_active", "booking_cancelled", "booking_not_payable"].includes(
          reconciliation.failure_reason ?? "",
        ),
    };
  }

  const active = activePaymentAttempt(payments);
  if (active) return { kind: "active", payment: active };
  return { kind: "none" };
}

export type PaymentPlan =
  | { kind: "paid"; payment: Payment }
  | { kind: "reconciliation"; payment: Payment }
  | { kind: "resume"; payment: Payment }
  | { kind: "switch"; from: Payment; method: PaymentMethod }
  | { kind: "create"; method: PaymentMethod };

/**
 * Decide what selecting a method should do:
 * - an active attempt for the same method is resumed (never a new order),
 * - a different method requires closing the active attempt first,
 * - captured/reconciliation states never create or replace a payment.
 */
export function paymentPlan(
  payments: readonly Payment[] | null | undefined,
  requested: PaymentMethod,
): PaymentPlan {
  const recovery = paymentRecovery(payments);
  if (recovery.kind === "paid") return { kind: "paid", payment: recovery.payment };
  if (recovery.kind === "reconciliation") {
    return { kind: "reconciliation", payment: recovery.payment };
  }
  if (recovery.kind === "active") {
    return recovery.payment.method === requested
      ? { kind: "resume", payment: recovery.payment }
      : { kind: "switch", from: recovery.payment, method: requested };
  }
  return { kind: "create", method: requested };
}

export type PaymentErrorKind =
  | "method_conflict"
  | "already_paid"
  | "closed"
  | "invalid"
  | "not_found"
  | "forbidden"
  | "network"
  | "unknown";

/** Map the backend's payment conflict codes to stable UI states. */
export function classifyPaymentError(
  error: { status?: number; code?: string } | null | undefined,
): PaymentErrorKind {
  if (!error) return "network";
  switch (error.code) {
    case "payment_method_conflict":
      return "method_conflict";
    case "already_paid":
    case "duplicate_capture":
      return "already_paid";
    case "idempotency_closed":
    case "idempotency_conflict":
      return "closed";
    case "invalid_status":
    case "invalid_payment":
    case "invalid_amount":
    case "amount_mismatch":
    case "currency_mismatch":
      return "invalid";
    case "not_found":
      return "not_found";
    case "forbidden":
      return "forbidden";
    default:
      break;
  }
  if (error.status === 403) return "forbidden";
  if (error.status === 404) return "not_found";
  if (error.status === undefined) return "network";
  return "unknown";
}

/** Stale/terminal responses need a fresh server read before any retry. */
export function shouldRefreshPaymentState(kind: PaymentErrorKind): boolean {
  return (
    kind === "already_paid" ||
    kind === "closed" ||
    kind === "not_found" ||
    kind === "invalid"
  );
}

export interface PaymentSwitchStep {
  step: "cancel" | "create";
  method: PaymentMethod;
}

/**
 * The switch workflow is deliberately ordered: close the old attempt, then
 * create the replacement. Callers store this plan for retry-safe UI text and
 * never create the new intent before the cancel response succeeds.
 */
export function paymentSwitchSteps(
  from: PaymentMethod,
  to: PaymentMethod,
): PaymentSwitchStep[] {
  return [
    { step: "cancel", method: from },
    { step: "create", method: to },
  ];
}

export type SwitchOutcome =
  | { kind: "created"; intent: PaymentIntent }
  | { kind: "blocked"; reason: "reconciliation" | "captured" }
  | {
      kind: "cancel_failed";
      error: unknown;
      errorKind: PaymentErrorKind;
    };

function errorShape(error: unknown): { status?: number; code?: string } | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { status?: unknown; code?: unknown };
  return {
    status:
      typeof candidate.status === "number" ? candidate.status : undefined,
    code: typeof candidate.code === "string" ? candidate.code : undefined,
  };
}

/**
 * Execute the method switch in the only safe order:
 *
 * 1. cancel the existing attempt and wait for success,
 * 2. re-read the authoritative payment list,
 * 3. stop if a late capture/refund row appeared,
 * 4. create the replacement intent.
 *
 * A cancel failure returns without calling `create`. A captured or
 * reconciliation row after a successful cancel is reported as `blocked`, so a
 * racing late webhook can never cause a second payment attempt.
 */
export async function switchPaymentMethod(options: {
  method: PaymentMethod;
  cancel: () => Promise<unknown>;
  refresh: () => Promise<readonly Payment[]>;
  create: (method: PaymentMethod) => Promise<PaymentIntent>;
}): Promise<SwitchOutcome> {
  try {
    await options.cancel();
  } catch (error) {
    return {
      kind: "cancel_failed",
      error,
      errorKind: classifyPaymentError(errorShape(error)),
    };
  }

  const fresh = await options.refresh();
  if (reconciliationPayment(fresh)) {
    return { kind: "blocked", reason: "reconciliation" };
  }
  if (capturedPayment(fresh)) {
    return { kind: "blocked", reason: "captured" };
  }

  return { kind: "created", intent: await options.create(options.method) };
}

export interface RazorpayOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  prefill?: { name?: string; email?: string; contact?: string };
  notes?: Record<string, string>;
  theme?: { color?: string };
  handler: () => void;
  modal?: { ondismiss?: () => void };
}

export function isPaymentTestMode(
  value: string | undefined = process.env.NEXT_PUBLIC_PAYMENT_TEST_MODE,
): boolean {
  return value === "true" || value === "1";
}

/**
 * The backend exposes `/payments/{id}/capture` only when `PAYMENT_GATEWAY=fake`.
 * That state is visible to the client as a Razorpay intent without a public key.
 */
export function canSimulateCapture(
  intent: PaymentIntent | null | undefined,
  testMode: boolean = isPaymentTestMode(),
): boolean {
  return Boolean(
    intent &&
      testMode &&
      intent.method === "razorpay" &&
      !intent.razorpay_key_id,
  );
}

/** A real Razorpay Checkout needs both the public key and a gateway order. */
export function canOpenRazorpay(
  intent: PaymentIntent | null | undefined,
): intent is PaymentIntent & { razorpay_key_id: string; gateway_order_id: string } {
  return Boolean(
    intent &&
      intent.method === "razorpay" &&
      intent.razorpay_key_id &&
      intent.gateway_order_id,
  );
}

export function razorpayCheckoutOptions(
  intent: PaymentIntent | null | undefined,
  options: {
    name: string;
    description: string;
    prefill?: { name?: string; email?: string; contact?: string };
    onSuccess: () => void;
    onDismiss?: () => void;
  },
): RazorpayOptions | null {
  if (!canOpenRazorpay(intent)) return null;
  return {
    key: intent.razorpay_key_id,
    order_id: intent.gateway_order_id,
    amount: intent.amount_paise,
    currency: intent.currency,
    name: options.name,
    description: options.description,
    prefill: options.prefill,
    notes: { payment_id: intent.payment_id },
    theme: { color: "#bf4f2c" },
    handler: options.onSuccess,
    modal: options.onDismiss ? { ondismiss: options.onDismiss } : undefined,
  };
}

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";

let scriptPromise: Promise<boolean> | null = null;

/** Load Razorpay Checkout once, only in the browser and only on user action. */
export function loadRazorpayScript(): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_SCRIPT}"]`,
    );
    if (existing) {
      resolve(true);
      return;
    }
    const script = document.createElement("script");
    script.src = RAZORPAY_SCRIPT;
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      scriptPromise = null;
      resolve(false);
    };
    document.body.appendChild(script);
  });
  return scriptPromise;
}
