/**
 * Payment presentation helpers.
 *
 * The fake gateway is only useful locally, so the "simulate capture" control is
 * gated behind an explicit build flag. Production builds show an honest
 * "online payment not configured" message instead of a button that could look
 * like a real payment.
 */

import type { PaymentIntent } from "@clutchd/contracts";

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
