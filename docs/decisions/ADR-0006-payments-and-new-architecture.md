# ADR-0006 — Payments and New Architecture compatibility

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering
- **Related:** `apps/api/app/services/payments.py`, `docs/V2-ARCHITECTURE.md` §8

## Context

ClutchD sells **physical vehicle-care services** (mechanics, Virtual Garage,
physical garage). The backend already creates Razorpay orders and verifies
webhooks; money is integer paise and pricing is server-owned.

The mobile apps must not introduce a second pricing or payment path, and must
not trigger store billing for a real-world service.

## Decision

### Payment flow

1. The app asks the server for a quote/order.
2. The server creates the Razorpay order.
3. The app opens the hosted checkout in a **system browser session** using
   `expo-web-browser` (`openAuthSessionAsync`), not an embedded WebView.
4. The server verifies the webhook/signature and marks the booking paid.
5. The app refetches the booking; it never trusts a client-side "paid" flag.

No card data, UPI credentials or Razorpay secret ever enters the app bundle.
No client-side amount is trusted.

### Store billing

- Physical services are **not** digital goods, so Apple/Google in-app purchase
  is not used. This must be stated in the review notes.
- If ClutchD later sells a **digital** subscription (e.g. a maintenance plan
  with digital benefits), that product needs a separate ADR and must use store
  billing where required. It must not be bundled into the service payment flow.

### New Architecture

- Expo SDK 58 runs the New Architecture by default; no legacy opt-out is set.
- Before adding a payment or map SDK, verify it publishes a New Architecture
  compatible version and a config plugin. Prefer Expo-maintained modules.
- Razorpay's hosted checkout avoids a native SDK entirely in the first release,
  which removes the largest New Architecture compatibility risk.

### Failure handling

- Cancelled checkout returns to the booking with a "payment not completed"
  state; the booking is not marked paid.
- Network failure during verification shows a retry/refresh action; the server
  webhook is authoritative.
- No fake "success" screen and no client-side order amount editing.

## Consequences

- Fewer native dependencies and no PCI scope in the app.
- Hosted checkout styling is limited; acceptable for launch.
- A future native Razorpay SDK requires a compatibility and review pass.

## Open items

- Production Razorpay key IDs and webhook secrets are deployment secrets and are
  not in the repository.
- Refund/cancellation fee display on mobile is part of the Customer milestone 3.
