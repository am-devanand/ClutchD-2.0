# ADR-0007 — Native hosted checkout bridge

- **Status:** Accepted
- **Date:** 2026-12-14
- **Deciders:** ClutchD engineering
- **Parent:** `docs/decisions/ADR-0006-payments-and-new-architecture.md`
- **Related:** `apps/api/app/services/payments.py`,
  `apps/api/app/api/v1/payments.py`,
  `apps/api/migrations/versions/0007_payment_checkout_sessions.py`,
  `apps/web/src/app/pay/page.tsx`,
  `apps/web/src/app/pay/return/page.tsx`,
  `apps/web/src/lib/checkout.ts`,
  `apps/web/next.config.ts`,
  `apps/mobile-customer/app/(app)/booking/[id].tsx`,
  `apps/mobile-customer/app/(app)/payment/return.tsx`,
  `apps/mobile-customer/src/lib/payment-api.ts`,
  `apps/mobile-customer/src/lib/payment-flow.ts`,
  `apps/mobile-customer/src/lib/payments.ts`,
  `apps/mobile-customer/src/components/payment-panel.tsx`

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

### Public Web checkout (PR 2)

The public Web surface is two routes in `apps/web`:

- `/pay` — reads the capability token from the URL **fragment** (`#t=…`),
  immediately removes it with `history.replaceState`, exchanges it exactly once
  and renders Razorpay Standard Checkout.
- `/pay/return` — a neutral handoff page. It never reads a status, payment id,
  signature or other query parameter and always links to
  `clutchd-customer://payment/return`.

The routes are deliberately outside the authenticated Web shell:

- No cookie session, CSRF header, session refresh or `/api/v1/me` request.
- No marketing header, customer navigation, login controls or footer.
- No `ServiceLocationProvider`, so a checkout visit cannot trigger GPS or a
  geocode lookup.
- `SessionProvider` and `RootShell` skip their authenticated bootstrap for
  `isPublicCheckoutRoute()`.

#### Token handling in the browser

- The token is read only from `window.location.hash`.
- The fragment is stripped before the exchange; the token is never moved into
  the query string, storage, a log or a referrer.
- The exchange uses a direct `fetch` with `credentials: "omit"`,
  `cache: "no-store"` and `referrerPolicy: "no-referrer"`.
- A React ref guard keeps the exchange to one request even when Strict Mode
  double-invokes the mount effect.
- Missing, invalid, expired and stale tokens show localised recovery copy and a
  return-to-app link; they do not retry automatically or create a new session.
- The response is validated before use: payment UUID, method, positive safe
  integer `amount_paise`, `INR`, `order_` id, `rzp_test_`/`rzp_live_` key,
  parseable future expiry and a non-empty booking reference. A malformed
  response is rejected rather than partially rendered.

#### Gateways and handler behaviour

- Checkout uses Razorpay **Standard Web Checkout**
  (`https://checkout.razorpay.com/v1/checkout.js`) loaded on the payment button
  press and at most once per document.
- The amount, order, currency and Razorpay key come only from the exchange
  response; there is no editable amount field.
- The integration uses `handler` and `modal.ondismiss`. It does **not** set
  `callback_url` and does not prefill customer PII.
- The `handler` is a browser UX event only. It navigates to `/pay/return`
  without a status or sensitive parameter. It does not capture a payment, verify
  a signature, claim success or change booking state.
- Dismissing the modal shows a recovery state with return-to-app and refresh
  options; it does not request a new checkout session or exchange the token
  again.
- A failed script load shows a safe retry state; a retry may reload the script
  but never re-exchanges the token.

#### Deployment configuration and headers

- `PUBLIC_CHECKOUT_ORIGIN` must equal the deployed Web origin exactly (scheme,
  host and port); it is both the `checkout_url` origin and an allowed CORS /
  browser origin for the exchange.
- `NEXT_PUBLIC_API_URL` must be the API origin at build and runtime. The Next.js
  CSP derives `connect-src` from it, so a mismatched value blocks the exchange.
- `/pay` and `/pay/return` send `Cache-Control: no-store`, `Pragma: no-cache`,
  `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`,
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, a restrictive
  `Permissions-Policy` and a `frame-ancestors 'none'` CSP.
- The CSP names every source explicitly — no wildcard. It allows the Web origin,
  the configured API origin, Razorpay Checkout (`checkout.razorpay.com`),
  Razorpay API (`api.razorpay.com`), the Razorpay Lumberjack telemetry origins
  and `cdn.razorpay.com` for images. `'unsafe-eval'` is development-only.
- Razorpay dashboard prerequisites (staging): the deployed public checkout
  origin must be allowlisted for Checkout, test keys must be issued for the
  staging account, and the webhook endpoint/secret must be configured. The
  `rzp_test_…` key is the only gateway value that reaches the browser.

### Browser handoff and capture

- Checkout runs in a real system browser.
- The Razorpay handler callback is only a UX hint; the app refetches.
- The signed webhook remains the only path that marks a payment `captured` and
  completes the booking.
- No card data, UPI credentials or Razorpay secret enters the app bundle.

### Native Customer app (PR 3)

The Customer app consumes the authenticated endpoints only. It never calls the
public exchange, the token endpoint from the browser, the legacy intent endpoint
first, or any capture/verification endpoint.

#### Booking payment panel

- `app/(app)/booking/[id].tsx` keeps its existing timeline, cancellation,
  provider and navigation behaviour and adds one payment panel plus the
  server-owned invoice lines (service, travel, convenience fee, cancellation fee
  when present, subtotal, GST and total). Amounts remain integer paise rendered
  with `formatPaise()`; the client never recomputes a total.
- The payment list from `GET /api/v1/payments/bookings/{booking_id}` is the only
  payment authority. Recovery precedence is: captured without a reconciliation
  flag → paid; reconciliation flag or `refund_pending` → blocked; `refunded` →
  refunded; active `created`/`pending` → resume (Razorpay) or informational
  waiting (cash/QR); otherwise no active attempt.
- Cash and QR remain informational waiting states. The Customer cannot confirm
  cash (provider-authorized) or QR (admin-authorized).
- A payment-list request or parsing failure shows a verification error and retry
  and hides the Pay CTA; it is never converted into an empty list. Statuses are
  validated against the backend's exact set (`created`, `pending`, `captured`,
  `failed`, `cancelled`, `refund_pending`, `refunded`), so an unknown value fails
  closed instead of becoming "no active attempt" or exposing Pay.
- Cancel-attempt is offered only for an active Razorpay attempt, requires an
  explicit confirmation and cancels the payment attempt, never the booking.
- A checkout `already_paid`/`payment_conflict` or cancel
  `already_paid`/`payment_not_active` refusal triggers a booking and payment
  refetch; the panel never stays on a stale active attempt after the server has
  moved on.

#### Checkout creation and system browser

- The panel calls
  `POST /api/v1/payments/bookings/{booking_id}/checkout-session` with
  `{"method":"razorpay"}` through the existing authenticated `ApiClient`, so
  bearer injection and one refresh-and-retry are unchanged.
- Each uncertain request carries one generated `Idempotency-Key` (1–80 printable
  ASCII). The key is kept while the outcome is unknown and cleared only after the
  server returns a usable session, so a retry of the same request does not create
  a second intent/order. A single-flight guard ignores duplicate taps.
- The response is validated before the browser opens: UUID `payment_id`,
  `method = razorpay`, positive safe-integer paise, `INR`, parseable future
  expiry, and an HTTPS URL whose path is exactly `/pay`, with no query or
  credentials and a non-empty `t` fragment token. The URL and token are never
  logged or displayed.
- Checkout opens with
  `WebBrowser.openAuthSessionAsync(checkoutUrl, "clutchd-customer://payment/return")`.
  The browser result type, returned URL and query parameters are ignored.

#### Recovery, deep link and receipt

- After every browser outcome (success, cancel, dismiss or launch failure) the
  app refetches the booking and its payment list immediately, then retries on a
  bounded schedule of 2s, 5s, 10s and 20s while the server still reports an
  active attempt for a `payment_pending` booking. A late webhook is discovered by
  this polling, focus refresh or the existing 15s booking poll; after the window,
  the customer can refresh manually.
- `app/(app)/payment/return.tsx` is a hidden Tabs route. It reads only the local
  recovery context, refetches booking and payments, and navigates to the booking
  detail after an authoritative read. No context, an expired context or an
  unavailable API produces a neutral retry state, never a success claim.
- SecureStore holds only `{booking_id, created_at}` under an explicit key. The
  context expires after 24 hours, is validated before use, and is cleared only
  when the authoritative read shows a settled/refund/reconciliation state or no
  active unresolved attempt. An active Razorpay attempt on a `payment_pending`
  booking is kept so a late webhook still reconciles after a kill/relaunch, and
  booking-detail polling clears it later. Checkout URL, token, signature, payment
  data and browser status are never persisted.
- The booking detail refreshes on focus and on a focused `background`/`inactive`
  → `active` AppState transition, with one guarded refresh to prevent concurrent
  refetches. The app layout renders a loading screen while the session is
  restoring so a cold-start deep link is not lost.
- A receipt is rendered only for a server-captured payment without a
  reconciliation flag. It shows booking reference, service, provider, amount and
  currency, method, capture time, gateway payment reference and status from the
  server response. No PDF and no receipt endpoint are introduced.
- English and Tamil copy covers every panel state and checkout error code through
  `messageKeyFor()`. No backend route, model, migration or Provider screen is
  changed.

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
  one small public surface and the Web app one public checkout route pair.
- The token is a bearer capability for a short window, so it is delivered in the
  URL fragment, stored hashed, never logged and expires quickly. The public page
  strips the fragment before the exchange and keeps the token in memory only.
- A system-browser redirect can be slow or unreliable for some UPI flows; the
  app must poll/refetch and offer a manual refresh rather than show success.
- The native Customer app now owns one payment panel, one hidden return route
  and a small SecureStore recovery context. It creates no payment state locally;
  every displayed state is derived from the server's booking and payment list.
- The public page and token table are new operational surfaces that need
  staging verification before any production claim.
- Razorpay sandbox end-to-end is **not** claimed by this ADR or any of PR 1–3. It
  is a later staging acceptance step.

## Open items

- The production checkout origin is a deployment value; this repository does not
  contain a guessed domain.
- Universal links versus the `clutchd-customer://` scheme are a later hardening
  decision. Return parameters are always untrusted.
- PR 1 supplied the token endpoints, PR 2 the public Web surface and PR 3 the
  native Customer panel, system-browser launch, deep-link return, SecureStore
  recovery and receipt view.
- **Outstanding security follow-up (PR 2):** the production CSP still contains
  `'unsafe-inline'`. It must be removed or nonce-scoped before staging
  acceptance. This PR does not change the Web app and does not claim that issue
  as resolved.
- Real Razorpay sandbox end-to-end remains a staging acceptance step after the
  dashboard allowlisting and keys described above. It must cover bank/UPI and
  3-D Secure returns, a delayed webhook, and a refund/reconciliation path.
