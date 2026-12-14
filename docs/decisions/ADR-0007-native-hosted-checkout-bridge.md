# ADR-0007 — Native hosted checkout bridge

- **Status:** Accepted
- **Date:** 2026-12-14
- **Deciders:** ClutchD engineering
- **Parent:** `docs/decisions/ADR-0006-payments-and-new-architecture.md`
- **Related:** `apps/api/app/services/payments.py`,
  `apps/api/app/api/v1/payments.py`,
  `apps/api/migrations/versions/0007_payment_checkout_sessions.py`

## Context

ADR-0006 requires native payments to open Razorpay Checkout in a **system
browser session**, never an embedded WebView and never a native SDK in the first
release. The existing Web checkout lives inside the authenticated
`apps/web/src/app/bookings/[id]/page.tsx` page: it depends on the Web cookie
session, CSRF, and a full booking UI. A native app cannot hand that page to a
system browser safely.

The backend already owns the payment intent: it creates the Razorpay order,
copies the amount from the booking, and marks the booking paid only from a
signed webhook. The missing piece is a public, short-lived capability that lets
the system browser load one checkout surface without a Web login.

This ADR adds that capability. It does **not** replace ADR-0006 or introduce a
second payment state machine.

## Decision

### Token-bound checkout bridge

1. The authenticated Customer app calls
   `POST /api/v1/payments/bookings/{booking_id}/checkout-session` with
   `{"method":"razorpay"}`.
2. The API reuses `create_intent()` — the authoritative creation/reuse path —
   and issues a 256-bit opaque token.
3. The API returns `{checkout_url, expires_at, ...}` where `checkout_url` is
   `{PUBLIC_CHECKOUT_ORIGIN}/pay#t={token}`.
4. The app opens that URL with `expo-web-browser`
   (`openAuthSessionAsync`), not a WebView.
5. The public Web page exchanges the token at
   `POST /api/v1/payments/checkout-sessions/exchange` for non-secret checkout
   data, then loads Razorpay Checkout with the server-created order.
6. Razorpay returns to a public return page, which deep-links to
   `clutchd-customer://payment/return`.
7. The app ignores the return payload's status and refetches booking and
   payments. The signed webhook remains the only capture authority.

### Token lifecycle

- Generated with `secrets.token_urlsafe(32)` (256 bits).
- Only the SHA-256 hash is stored in `payment_checkout_sessions.token_hash`.
  The raw token is never persisted or logged.
- Bound to `payment_id`, `booking_id`, `customer_id`, `amount_paise`,
  `currency`, `method = "razorpay"` and `expires_at`.
- Lifetime: **15 minutes**.
- Single-use. Exchange atomically sets `consumed_at`.
- A fresh checkout-session request consumes older unused sessions for that
  payment and issues a new token. The payment intent and Razorpay order are
  reused; no duplicate order is created.
- Unknown, expired and already-consumed tokens return the same
  `404 checkout_session_invalid`. A live token whose booking, payment or
  invoice has moved on returns `409 checkout_stale`.

### Locking and concurrency

- Creation composes `create_intent()`, which locks the booking row, then locks
  the payment row and consumes older checkout sessions.
- Exchange performs a non-locking lookup to discover ids, then locks
  **booking → payment → checkout session**, re-reads every row and consumes the
  token while the locks are held.
- The existing capture/cancellation lock order is unchanged. A late capture
  continues through the existing refund/reconciliation behaviour.

### Public checkout origin

- Configured with `PUBLIC_CHECKOUT_ORIGIN`.
- No guessed production domain and no default.
- Must be an origin only (no path, query, fragment or credentials).
- Must be HTTPS in production.
- Never derived from the request `Host` header.
- When unset, checkout-session creation fails closed with
  `409 checkout_unavailable`.
- The origin is added to the restricted CORS allow-list and to the
  browser-origin validation allow-list. A request with no origin is accepted
  only because the exchange is token-authenticated; wildcard CORS is never
  used.

### Endpoint contracts

#### `POST /api/v1/payments/bookings/{booking_id}/checkout-session`

Auth: customer only. Optional `Idempotency-Key` with the existing 1–80
printable-ASCII validation.

Request:

```json
{ "method": "razorpay" }
```

Response `201`:

```json
{
  "payment_id": "uuid",
  "method": "razorpay",
  "amount_paise": 303378,
  "currency": "INR",
  "checkout_url": "https://configured-origin/pay#t=opaque-token",
  "expires_at": "2026-12-14T12:15:00Z"
}
```

No gateway secret and no customer PII are returned.

#### `POST /api/v1/payments/checkout-sessions/exchange`

Auth: none. Token-only; no cookie, CSRF or bearer token.

Request:

```json
{ "token": "opaque-token" }
```

Response `200`:

```json
{
  "payment_id": "uuid",
  "method": "razorpay",
  "amount_paise": 303378,
  "currency": "INR",
  "gateway_order_id": "order_...",
  "razorpay_key_id": "rzp_live_...",
  "expires_at": "2026-12-14T12:15:00Z",
  "booking_reference": "A1B2C3D4"
}
```

The exchange never captures a payment, changes booking status, modifies the
invoice, or creates another Razorpay order. Rate limit: `20/minute` per client.

### Browser handoff and capture

- Checkout runs in a real system browser.
- The Razorpay handler callback is only a UX hint; the app refetches.
- The signed webhook remains the only path that marks a payment `captured` and
  completes the booking.
- No card data, UPI credentials or Razorpay secret enters the app bundle.

### Explicit exclusions

- No embedded WebView.
- No native Razorpay SDK in the first release.
- No customer cash confirmation. Cash remains provider-authorized.
- No customer QR confirmation. QR remains admin-authorized.
- No PDF receipt. A receipt is a view over booking + payment data.
- No client-claimed success, no client-chosen amount, no client-driven booking
  status change.
- No `payment.failed` lifecycle change and no refund executor in this PR.

## Consequences

- The native app needs no Web session and no new npm dependency; the API exposes
  one small public surface.
- The token is a bearer capability for a short window, so it is delivered in the
  URL fragment, stored hashed, never logged and expires quickly.
- A system-browser redirect can be slow or unreliable for some UPI flows; the
  app must poll/refetch and offer a manual refresh rather than show success.
- The public page and token table are new operational surfaces that need
  staging verification before any production claim.
- Razorpay sandbox end-to-end is **not** claimed by this ADR or by PR 1. It is a
  later staging acceptance step.

## Open items

- The production checkout origin is a deployment value; this repository does not
  contain a guessed domain.
- Universal links versus the `clutchd-customer://` scheme are a later hardening
  decision. Return parameters are always untrusted.
- The public checkout page (PR 2) and native payment experience (PR 3) are out
  of scope here.
