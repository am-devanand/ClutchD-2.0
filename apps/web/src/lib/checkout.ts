/**
 * Public hosted-checkout helpers.
 *
 * This module is deliberately independent of the authenticated `api` wrapper.
 * The native Customer app opens `/pay#t=…` in a system browser, where there is
 * no ClutchD cookie, CSRF token or Web session. The single-use token in the URL
 * fragment is the only credential: it is exchanged once, kept in memory only
 * and never written to storage, a query parameter or a log.
 */

import { API_URL } from "./config.ts";

export const CHECKOUT_TOKEN_PARAM = "t";
export const RAZORPAY_SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";
export const RAZORPAY_BRAND_COLOR = "#2563ff";
export const CUSTOMER_APP_RETURN_URL = "clutchd-customer://payment/return";

const EXCHANGE_PATH = "/api/v1/payments/checkout-sessions/exchange";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RAZORPAY_KEY_PATTERN = /^rzp_(test|live)_[A-Za-z0-9]+$/;
const GATEWAY_ORDER_PATTERN = /^order_[A-Za-z0-9_-]+$/;

/** The non-secret payload returned by the public token exchange. */
export interface CheckoutSession {
  payment_id: string;
  method: "razorpay";
  amount_paise: number;
  currency: "INR";
  gateway_order_id: string;
  razorpay_key_id: string;
  expires_at: string;
  booking_reference: string;
}

export type CheckoutErrorKind =
  | "missing_token"
  | "invalid_token"
  | "expired"
  | "stale"
  | "unavailable"
  | "rate_limited"
  | "network"
  | "malformed"
  | "unknown";

/**
 * A checkout failure that is safe to show to the customer.
 *
 * Messages never contain the token, the submitted body or a raw gateway error;
 * the UI maps `kind` to localised recovery copy instead.
 */
export class CheckoutError extends Error {
  readonly kind: CheckoutErrorKind;
  readonly status: number | undefined;

  constructor(kind: CheckoutErrorKind, message: string, status?: number) {
    super(message);
    this.name = "CheckoutError";
    this.kind = kind;
    this.status = status;
  }
}

export interface CheckoutWindow {
  location: Pick<Location, "pathname" | "search" | "hash">;
  history: Pick<History, "state" | "replaceState">;
}

/**
 * Read the token from a URL fragment. Only the fragment is a valid source; the
 * caller passes `window.location.hash`, so a query parameter can never be
 * mistaken for a token.
 */
export function extractCheckoutToken(hash: string | null | undefined): string | null {
  if (!hash) return null;
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const token = new URLSearchParams(raw).get(CHECKOUT_TOKEN_PARAM)?.trim();
  return token ? token : null;
}

/**
 * Remove the fragment from the visible URL and from the current history entry.
 * The path and any query string are preserved; the token never moves into the
 * query.
 */
export function stripCheckoutFragment(win?: CheckoutWindow): void {
  const target = win ?? (typeof window === "undefined" ? null : window);
  if (!target || !target.location.hash) return;
  target.history.replaceState(
    target.history.state,
    "",
    `${target.location.pathname}${target.location.search}`,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function malformed(field: string): CheckoutError {
  return new CheckoutError("malformed", `Invalid checkout response field: ${field}`);
}

function requiredString(
  record: Record<string, unknown>,
  field: string,
  maxLength = 256,
): string {
  const value = record[field];
  if (typeof value !== "string") throw malformed(field);
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) throw malformed(field);
  return trimmed;
}

/**
 * Validate the exchange response before any of it reaches Razorpay or the UI.
 * The amount, order, key and currency are server-owned; a malformed or
 * mismatched response is rejected rather than partially rendered.
 */
export function parseCheckoutSession(value: unknown): CheckoutSession {
  const record = asRecord(value);
  if (!record) throw malformed("body");

  const paymentId = requiredString(record, "payment_id", 64);
  if (!UUID_PATTERN.test(paymentId)) throw malformed("payment_id");

  const method = requiredString(record, "method", 32);
  if (method !== "razorpay") throw malformed("method");

  const amountPaise = record.amount_paise;
  if (
    typeof amountPaise !== "number" ||
    !Number.isSafeInteger(amountPaise) ||
    amountPaise <= 0
  ) {
    throw malformed("amount_paise");
  }

  const currency = requiredString(record, "currency", 3).toUpperCase();
  if (currency !== "INR") throw malformed("currency");

  const gatewayOrderId = requiredString(record, "gateway_order_id", 128);
  if (!GATEWAY_ORDER_PATTERN.test(gatewayOrderId)) throw malformed("gateway_order_id");

  const razorpayKeyId = requiredString(record, "razorpay_key_id", 128);
  if (!RAZORPAY_KEY_PATTERN.test(razorpayKeyId)) throw malformed("razorpay_key_id");

  const expiresAt = requiredString(record, "expires_at", 64);
  if (!Number.isFinite(Date.parse(expiresAt))) throw malformed("expires_at");

  const bookingReference = requiredString(record, "booking_reference", 64);

  return {
    payment_id: paymentId,
    method: "razorpay",
    amount_paise: amountPaise,
    currency: "INR",
    gateway_order_id: gatewayOrderId,
    razorpay_key_id: razorpayKeyId,
    expires_at: expiresAt,
    booking_reference: bookingReference,
  };
}

export function isCheckoutExpired(
  session: Pick<CheckoutSession, "expires_at">,
  now: number = Date.now(),
): boolean {
  const expiresAt = Date.parse(session.expires_at);
  return !Number.isFinite(expiresAt) || expiresAt <= now;
}

export function checkoutExchangeUrl(): string {
  return `${API_URL}${EXCHANGE_PATH}`;
}

export type CheckoutFetch = (url: string, init: RequestInit) => Promise<Response>;

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    const record = asRecord(body);
    const error = record ? asRecord(record.error) : null;
    const code = error?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

function kindForStatus(status: number, code: string | null): CheckoutErrorKind {
  if (code === "checkout_session_invalid") return "invalid_token";
  if (code === "checkout_stale") return "stale";
  if (code === "checkout_unavailable" || code === "gateway_not_configured") {
    return "unavailable";
  }
  if (status === 404) return "invalid_token";
  if (status === 409) return "stale";
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  return "unknown";
}

/**
 * Exchange the single-use token.
 *
 * The request is credential-free by design: no cookie, Authorization or CSRF
 * header, no cache, no referrer and no query-string token. Callers must invoke
 * this once per token; the page guards against React Strict Mode re-running the
 * effect.
 */
export async function exchangeCheckoutToken(
  token: string,
  fetchImpl: CheckoutFetch = fetch,
): Promise<CheckoutSession> {
  const value = token.trim();
  if (!value) throw new CheckoutError("missing_token", "Checkout token is missing");

  let response: Response;
  try {
    response = await fetchImpl(checkoutExchangeUrl(), {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: value }),
    });
  } catch {
    throw new CheckoutError("network", "The checkout service could not be reached");
  }

  if (!response.ok) {
    const code = await readErrorCode(response);
    throw new CheckoutError(
      kindForStatus(response.status, code),
      "The checkout exchange failed",
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new CheckoutError("malformed", "The checkout response was not JSON");
  }

  const session = parseCheckoutSession(body);
  if (isCheckoutExpired(session)) {
    throw new CheckoutError("expired", "The checkout link has expired");
  }
  return session;
}

export interface RazorpayPaymentResult {
  razorpay_payment_id?: string;
  razorpay_order_id?: string;
  razorpay_signature?: string;
}

/**
 * The subset of the Standard Checkout options this page uses. There is
 * deliberately no `callback_url` and no `prefill`: the handler is a browser UX
 * event only, and this release does not prefill customer PII.
 */
export interface RazorpayCheckoutOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  notes?: Record<string, string>;
  theme?: { color?: string };
  handler: (result: RazorpayPaymentResult) => void;
  modal?: { ondismiss?: () => void };
}

export interface RazorpayInstance {
  open: () => void;
}

export type RazorpayConstructor = new (
  options: RazorpayCheckoutOptions,
) => RazorpayInstance;

export function getRazorpayConstructor(
  scope: unknown,
): RazorpayConstructor | null {
  if (!scope || typeof scope !== "object") return null;
  const constructor = (scope as { Razorpay?: unknown }).Razorpay;
  if (typeof constructor !== "function") return null;
  return constructor as RazorpayConstructor;
}

export function buildRazorpayOptions(
  session: CheckoutSession,
  handlers: { onComplete: () => void; onDismiss: () => void },
): RazorpayCheckoutOptions {
  return {
    key: session.razorpay_key_id,
    order_id: session.gateway_order_id,
    amount: session.amount_paise,
    currency: session.currency,
    name: "ClutchD",
    description: `Booking ${session.booking_reference}`,
    notes: { payment_id: session.payment_id },
    theme: { color: RAZORPAY_BRAND_COLOR },
    handler: () => handlers.onComplete(),
    modal: { ondismiss: () => handlers.onDismiss() },
  };
}

export const CSP_NONCE_META = "csp-nonce";

/**
 * The per-request nonce emitted by the `/pay` layout. It is not a secret: a
 * nonce only authorises the exact scripts parsed with this document.
 */
export function readCspNonce(doc: Document): string | undefined {
  const value = doc
    .querySelector<HTMLMetaElement>(`meta[name="${CSP_NONCE_META}"]`)
    ?.content?.trim();
  return value || undefined;
}

const scriptPromises = new WeakMap<Document, Promise<boolean>>();

/**
 * Load the Standard Checkout script once per document, only in the browser and
 * only after the customer presses the payment button. A failed load removes the
 * script element and clears the cache so a retry can try again.
 *
 * The script is created by already-trusted (nonced) framework code, so
 * `'strict-dynamic'` alone would allow it in modern browsers. Tagging it with
 * the page nonce as well keeps the checkout working in CSP2 browsers that do
 * not understand `'strict-dynamic'`, and satisfies a policy that names the
 * Razorpay host instead of relying on dynamic trust.
 */
export function ensureRazorpayScript(doc: Document): Promise<boolean> {
  const cached = scriptPromises.get(doc);
  if (cached) return cached;

  const nonce = readCspNonce(doc);
  const existing = doc.querySelector<HTMLScriptElement>(
    `script[src="${RAZORPAY_SCRIPT_URL}"]`,
  );
  if (existing) {
    if (nonce && !existing.nonce) existing.nonce = nonce;
    const loaded = Promise.resolve(true);
    scriptPromises.set(doc, loaded);
    return loaded;
  }

  const promise = new Promise<boolean>((resolve) => {
    const script = doc.createElement("script");
    script.src = RAZORPAY_SCRIPT_URL;
    script.async = true;
    if (nonce) script.nonce = nonce;
    script.onload = () => resolve(true);
    script.onerror = () => {
      scriptPromises.delete(doc);
      script.remove();
      resolve(false);
    };
    doc.body.appendChild(script);
  });
  scriptPromises.set(doc, promise);
  return promise;
}
