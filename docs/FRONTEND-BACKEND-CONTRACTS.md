# Frontend → Backend contracts still missing

This file tracks the API capabilities the web app deliberately does **not**
simulate. Each section names the current frontend behaviour, the backend
dependency, and the contract needed before the UI can go further.

## 1. Provider team membership and invoicing (B1)

**Current API**

- `GET /providers/me` returns only profiles the account **owns**.
- `GET /bookings?as_role=provider` returns jobs owned by those profiles **and**
  jobs where the account is a provider team member.
- Status transitions and `POST /payments/{id}/cash` authorise any member of the
  assigned provider.
- `POST /bookings/{id}/finalize` is owner-only and returns
  `403 "Only the assigned provider can invoice"` for members.
- `BookingOut` now carries two server-derived fields (M3):
  - `can_invoice: bool` — true **only** when the caller is the owner of the
    assigned provider profile. It is never derived from a client role claim.
  - `provider_owner_user_id: UUID | null` — the owner of the assigned provider,
    so a member can be told who must invoice.

**Current UI**

- Membership is inferred from `/bookings?as_role=provider`; no client-side
  bypass is possible.
- Owners and members can advance status and record cash.
- Invoice/finalize controls render only when `booking.can_invoice === true`.
  A missing, `false` or malformed capability fails closed, so an owner with a
  stale payload cannot invoice either.
- Members see an owner-only invoice notice naming the server-provided owner (or
  a neutral “owner details unavailable” line) and must tick an acknowledgement
  before starting work. A provider party whose capability did not resolve sees
  a restricted notice instead. The provider job list also marks jobs with
  `can_invoice === false` as “Owner invoices”.
- The UI never infers invoice rights from `providerBookingRole`, local roles or
  `/providers/me`; those only decide whether to show the notice.

**Future contract**

1. Add `GET /providers/{id}/members` (or a `role` field on each provider in
   `/providers/me`) so the UI can name the member's role without guessing.
2. Decide whether members may invoice. If yes, replace the owner-only check in
   `finalize` with an explicit permission (`provider.invoice`) and return that
   permission to the client; `can_invoice` would then reflect that permission.
3. Return `owner_provider_id` and `member_role` on the booking detail payload so
   the invoice limitation can be shown before the user tries.

## 2. KYC evidence: uploads, object storage and signed URLs (B5)

**Current API**

- `POST /providers/{id}/kyc` accepts `document_type` and an optional
  `identifier_masked` string.
- `file_key` exists on the model but no upload endpoint writes it.
- Admin review can only approve/reject the submitted identifier.

**Current UI**

- The provider form says “Identifier only — this build has no file upload or
  storage”.
- Admin and provider KYC copy says a masked number is not proof of a document,
  that no document file is uploaded or stored, and that approving the
  identifier does not verify an unavailable document.
- The admin KYC card no longer reads or renders `file_key`. `file_key` is
  absent from the admin presentation type, every card shows the localised
  “No document file stored in this build” message, and a legacy storage key is
  never presented as uploaded or verified document evidence.
- No document preview, download or approval capability is fabricated.

**Future contract**

1. `POST /uploads` (or `/providers/{id}/kyc/upload`) returning a short-lived
   signed URL and an opaque `file_key`, with content-type and size limits.
2. Private object storage; the bucket is never public.
3. `GET /admin/kyc/{id}/file` returning a short-lived signed URL, scoped to
   admins, with an audit entry for every view.
4. Store checksum, MIME type, byte size and uploader on the KYC row; reject
   mismatched or oversized files server-side.
5. Only then enable a review UI that shows the real document next to the
   submitted identifier.

## 3. Password-reset delivery (B2)

**Current API**

- `POST /auth/password/forgot` always returns `{ sent: true }` and includes
  `debug_code` only when `AUTH_DEBUG_CODES=true`.
- `POST /auth/password/reset` returns `204` or `400 invalid_code`.

**Current UI**

- `/forgot` shows a generic success message and never reads `debug_code`.
- `/reset` maps `invalid_code` to a localised “invalid or expired” message.
- Registration and reset mirror the API policy of 10–128 characters with
  upper/lower case and a digit. The 128-character limit is a validation message
  rather than an HTML `maxLength`, so a long paste is never silently truncated.
- No email is simulated.

**Dependency**

The M2a email worker must deliver the code. Until then the flow is complete but
the user will not receive an email outside local debug mode.

## 4. Refunds and reconciliation actions (B3)

**Current API**

- `GET /admin/payments/reconciliation?limit=` is read-only and returns:
  - `payments[]`: `id`, `booking_id`, `method`, `status`, `amount_paise`,
    `currency`, `gateway_order_id`, `gateway_payment_id`,
    `gateway_amount_paise`, `gateway_currency`, `gateway_captured_at`,
    `manual_reference`, `manual_reconciliation_required`, `failure_reason`,
    `captured_at`, `refunded_at`, `created_at`.
  - `outbox[]`: `id`, `topic`, `dedupe_key`, `payload`, `created_at`,
    `published_at`.

**Current UI**

- Admin renders each payment as an evidence card: internal and gateway
  amounts/currencies, mismatch and difference, gateway ids, capture/refund
  times, manual settlement reference, reconciliation reason and booking link.
- Queued actions show the localised topic, dedupe key, publication state and
  instruction payload. Absent evidence is shown as “Not available”; the UI
  never invents a gateway reference.
- There is no refund button and no fake settlement.

**Future contract**

Refunds need a dedicated, audited endpoint with idempotency keys, gateway
status reconciliation and an explicit operator permission. The UI must not
become the source of truth for money movement.

## 5. Payment test mode (B4)

`NEXT_PUBLIC_PAYMENT_TEST_MODE` is a **build-time** flag (`next build` inlines
it). It defaults to `false` in both `.env.example` files. Only local/dev builds
against `PAYMENT_GATEWAY=fake` should set it to `true`, and it only reveals the
“simulate payment” control. The API still refuses `PAYMENT_GATEWAY=fake` in
production; that server check is the authoritative protection.

## 6. Admin UPI QR settlement (H1, implemented)

**Current API**

- `GET /admin/payments/qr-pending?limit=` (admin only) returns only QR
  payments in `created` or `pending` status. Each row contains `id`,
  `booking_id`, `status`, `amount_paise`, `currency`, `booking_total_paise`,
  `booking_currency`, `booking_status` and `created_at`.
- `POST /payments/{payment_id}/confirm-qr` (admin only) accepts
  `{amount_paise, upi_reference}`. The service re-checks the exact server-owned
  invoice amount and currency, persists the trimmed reference, and writes
  `payment.qr_confirmed` to the audit log. It never moves money.
- Repeating the same reference is idempotent. A different reference against an
  already-settled payment returns `409 already_paid`, records a durable
  `payment.manual_settlement_conflict`, and leaves the original evidence
  untouched.
- A normalised reference can settle at most one payment
  (`uq_payments_manual_reference_normalized`, predicate
  `manual_reference_normalized IS NOT NULL`; normalisation is casefold plus
  collapsed whitespace). Using a reference that already settled another
  payment returns `409 manual_reference_conflict` and records
  `payment.manual_settlement_conflict` with reason
  `duplicate_manual_reference`. The same check catches a true concurrent reuse
  through the partial unique index, with only the settlement savepoint rolled
  back.
- A manual attempt against a payment the gateway already settled returns
  `409 already_paid`, records reason `already_settled_by_gateway`, and never
  reports a manual settlement or overwrites gateway evidence.
- Other contract errors: `400 amount_mismatch` / `currency_mismatch`,
  `403 forbidden`, `404 not_found`, `409 already_paid` /
  `manual_reference_conflict` / `duplicate_capture` /
  `booking_not_payable` / `invalid_status` / `invalid_payment`, and `422
  validation_error` for an invalid amount or a reference outside 4–120
  characters.

**Current UI**

- Admin shows expected invoice amount, intent amount, booking status, payment
  status and the customer id when the admin bookings list is available.
- The operator must enter the exact amount and bank/UPI reference and tick an
  explicit acknowledgement that they independently verified the receipt. The
  copy states that a customer screenshot or self-report is not proof.
- Success is shown only after the API confirms; stale/duplicate/amount-mismatch
  failures refresh the queue so a settled row is not retried. A reused
  reference renders the distinct `manual_reference_conflict` message and does
  not refresh the still-active row; `already_paid` (including a gateway
  settlement) renders the “already settled — do not collect again” message and
  never the manual-success state.
- Queued conflict evidence localises the `reason` value through the canonical
  taxonomy (`already_settled_by_gateway`, `duplicate_manual_reference`,
  `duplicate_manual_settlement`, …) in both English and Tamil; unknown reasons
  stay visible as their raw id rather than being guessed.
- The screen is a manual verification tool. It does not integrate with a bank,
  verify UPI transaction status or execute refunds.

**Remaining dependency**

`/admin/payments/qr-pending` does not return a customer name or gateway/audit
evidence. The UI joins the admin bookings list for `customer_id` when that
section loads; if an operator needs a name or richer audit evidence in the QR
queue, the endpoint must return it explicitly.

## 6.1 Admin payment investigations (Freebuff F-1, implemented)

**Current API**

- `GET /admin/payments/investigations?limit=&offset=` (admin only) is a
  read-only, paginated view of exactly three durable topics:
  `payment.webhook_unmatched`, `payment.webhook_unknown_order` and
  `payment.manual_reference_duplicate`.
- The response is `{items, total, limit, offset, has_more}`. `limit` is 1–100
  (default 25), `offset` is zero or greater, and `items` are newest-first.
- Each item contains only explicitly selected fields: topic/category, state,
  created time, publication time, linked payment/booking ids and statuses,
  webhook event type, gateway order/payment ids, delivery attempts,
  first/last-seen times, terminal flag, and the bounded webhook status/outcome.
  Duplicate-reference items additionally expose the original and kept
  references, the normalised reference conflict, the keeper payment id,
  `manual_reconciliation_required` and `refund_executed`.
- The raw outbox payload is never echoed. Unrelated outbox topics and arbitrary
  payload keys are excluded server-side, not hidden only in the browser.
- A payment is linked through an explicit `payment_id`, or through a matching
  `gateway_order_id`. A booking is linked through the payload only when it is a
  valid UUID or through the linked payment. Identifiers that do not resolve are
  shown as unavailable rather than invented.
- `state` is `pending` for an unmatched webhook that can still be retried,
  `terminal` for an exhausted unknown-order event (webhook status `ignored`,
  outcome `unknown_order`), and `manual_review` for a duplicate manual
  reference.
- Migration `0005_duplicate_reference_reason` backfills
  `payments.failure_reason = "duplicate_manual_reference"` on rows that have a
  durable duplicate-report outbox event and remain flagged for manual
  reconciliation. The value already exists in the canonical
  `payment_failure_reasons` taxonomy; `failure_reason` has no CHECK constraint,
  so no new enum or schema change was required. Downgrade clears only that
  reason on the same evidenced rows and leaves outbox history intact.

**Operator procedure — no automatic resolution**

The queue never captures, refunds, cancels, retries or closes a payment. It is
evidence for a human decision.

- **Unmatched webhook:** the delivery arrived before a matching payment intent
  could be resolved. Check the Razorpay order and settlement report against the
  booking and gateway ids. Do not mark the booking paid or issue a refund from
  this screen. If a real collection is confirmed, follow the existing manual
  reconciliation procedure; no refund worker exists.
- **Terminal unknown-order event:** the bounded retry window (eight deliveries
  or fifteen minutes) is exhausted. The event is retained as terminal evidence;
  verify the charge in Razorpay and reconcile it manually. Acknowledging the
  webhook does not prove the money was refunded or the booking settled.
- **Legacy duplicate manual reference:** one payment keeps the normalised
  reference; the other keeps its original text with
  `manual_reconciliation_required = true` and (after `0005`) the persistent
  reason `duplicate_manual_reference`. Verify the bank/UPI transfer, confirm
  which booking was genuinely paid, and reconcile the duplicate manually. No
  refund is executed automatically and no evidence is deleted.

## 7. Customer payment recovery and method switching (H2, implemented)

**Current API**

- `GET /payments/bookings/{booking_id}` (customer, assigned provider party or
  admin) returns `PaymentOut[]` newest-first. It includes the payment status,
  amount, method, gateway ids, gateway amount/currency/capture time,
  `manual_reference`, `manual_reconciliation_required`, `failure_reason`,
  `captured_at` and `refunded_at`. It deliberately does **not** return
  `razorpay_key_id` or `upi_uri`.
- `POST /payments/bookings/{booking_id}` with `{method}` and an optional
  `Idempotency-Key` creates or resumes an intent. While a matching active intent
  exists it returns that same payment/order plus `razorpay_key_id`/`upi_uri`
  instead of minting a second Razorpay order
  (`test_pending_intent_is_reused_after_reload`). It returns
  `409 already_paid` for a captured row and `409 payment_method_conflict` for
  an active intent with another method.
- Reuse policy is identical with or without an `Idempotency-Key`. Only a
  `created`/`pending` attempt with no `manual_reconciliation_required` flag may
  return a resumable payload. A flagged row, or any `refund_pending`/`refunded`
  row, returns `409 already_paid` and never leaks `gateway_order_id`,
  `razorpay_key_id` or `upi_uri`. Closed rows return `409 idempotency_closed`
  and a key reused with another method/amount/booking returns
  `409 idempotency_conflict`.
- `POST /payments/{payment_id}/cancel` is customer-only. It locks the booking
  then the payment, returns an already-closed row unchanged (idempotent), and
  returns `409 already_paid` for captured/refund-pending/refunded rows. It never
  cancels a settled charge.
- A late gateway success after cancellation moves the row to `refund_pending`
  with `failure_reason="payment_not_active"` and a durable
  `payment.refund_required` outbox instruction. No refund worker exists, so this
  phase does not claim a refund happened.

**Current UI**

- On load, the page derives its state from the payment list, not local state:
  captured wins, then reconciliation (`refund_pending`/`refunded` or
  `manual_reconciliation_required`), then the newest active (`created`/`pending`)
  attempt.
- An active attempt is restored by re-calling the create route with its stored
  method; the returned server amount/currency/key/order are reused. No duplicate
  order is created merely to resume.
- Choosing another method opens an explicit confirmation. The switch calls
  cancel → re-reads the authoritative list → stops if a captured or
  reconciliation row appeared → only then creates the replacement. A cancel
  failure never creates a new intent.
- Late capture, refund-pending, refunded and already-paid states show a warning
  telling the customer not to pay again and that an operator must resolve it.
  The copy says no automatic refund has been issued.
- A rapid-click lock prevents concurrent payment actions. Payment error codes
  (`payment_method_conflict`, `already_paid`, `idempotency_closed`,
  `idempotency_conflict`, `invalid_status`, …) map to localised English/Tamil
  messages and trigger a refresh where the server state may have moved.
- Cash confirmation stays provider-side; the customer sees “waiting for the
  provider to confirm cash”.

**Remaining dependency**

- Real Razorpay capture/refund cannot be exercised locally. Refund execution
  still needs an audited worker/endpoint; until then reconciliation is manual.
- The payment list intentionally omits `razorpay_key_id`/`upi_uri`, so a resume
  must go through the create route. If the API later adds a dedicated “intent
  payload” read, the page can switch to it without changing the state rules.

## 8. Error-code localisation (L1, implemented)

`apps/web/src/lib/api.ts` maps every `ApiError`/`CaptureConflict` code emitted
by the API, plus the framework `validation_error` and `rate_limited` codes, to
an explicit English/Tamil message. This includes the manual-settlement codes
`already_paid` (used for gateway and same-payment conflicts) and
`manual_reference_conflict` (a reference already used by another payment).
`already_settled_by_gateway` is an outbox/audit **reason**, not a wire code; it
is localised through the canonical taxonomy when evidence is displayed. Codes
not directly reachable from a browser (webhook signature/event ids) still have
safe copy so an internal detail is never rendered. The API remains the
authority; the mapping only explains the code and never re-derives state from
it.

`apps/web/tests/api-errors.test.ts` reads the API source and fails if a code is
added without a mapping or if the critical payment/provider codes collapse to
the same message.
