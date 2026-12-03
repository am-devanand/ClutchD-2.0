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

**Current UI**

- Membership is inferred from `/bookings?as_role=provider`; no client-side
  bypass is possible.
- Owners and members can advance status and record cash.
- Members see an explicit explanation instead of the invoice form. The owner
  must create the invoice.

**Future contract**

1. Add `GET /providers/{id}/members` (or a `role` field on each provider in
   `/providers/me`) so the UI can name the member's role without guessing.
2. Decide whether members may invoice. If yes, replace the owner-only check in
   `finalize` with an explicit permission (`provider.invoice`) and return that
   permission to the client.
3. Return `owner_provider_id` and `member_role` on the booking detail payload so
   the invoice limitation can be shown before the user tries.

## 2. KYC evidence: uploads, object storage and signed URLs (B5)

**Current API**

- `POST /providers/{id}/kyc` accepts `document_type` and an optional
  `identifier_masked` string.
- `file_key` exists on the model but no upload endpoint writes it.
- Admin review can only approve/reject the submitted identifier.

**Current UI**

- The provider form says “Identifier only — this build has no file upload”.
- Admin KYC copy says a masked number is not proof of a document and that no
  document file is stored.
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
- No email is simulated.

**Dependency**

The M2a email worker must deliver the code. Until then the flow is complete but
the user will not receive an email outside local debug mode.

## 4. Refunds and reconciliation actions (B3)

**Current API**

- `GET /admin/payments/reconciliation` is read-only and returns payments plus
  outbox topics that need human handling.

**Current UI**

- Admin shows payment status, booking, amount, gateway evidence and the
  reconciliation reason, plus pending outbox topics.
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
