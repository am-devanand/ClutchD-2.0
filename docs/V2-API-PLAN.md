# V2 API Plan

**Base URL:** `/api/v1` for product routes. Health (`/health`,
`/health/ready`) and the WebSocket (`/ws/bookings/{id}`) are unversioned.
OpenAPI and `/docs` are enabled outside production.

**Style:** JSON over HTTPS. Snake_case wire fields. UUID identifiers as
strings. Money always integer `*_paise`. Timestamps ISO-8601 UTC.

---

## 1. Conventions

### Authentication

- Web: httpOnly cookies (`clutchd_access`, `clutchd_refresh`) plus the
  non-httpOnly `clutchd_csrf` cookie. Unsafe requests must send
  `X-CSRF-Token` equal to the CSRF cookie and an allowed `Origin`.
- Mobile/API clients: `Authorization: Bearer <access token>`; no CSRF.
- `POST /auth/refresh` rotates the refresh token. Replaying an already-rotated
  token revokes the whole session family.
- `AuthDep` resolves the user from the bearer token or cookie; a missing/invalid
  session is `401` with `{"error": {"code": "unauthenticated"}}`.
- Admin routes require the `admin` role **and** an `mfa: true` claim when
  `ADMIN_MFA_REQUIRED=true`.

### Authorization

- Resource ownership is checked in the service/router: a customer sees their
  bookings/vehicles/payments; a provider member sees bookings assigned to their
  provider; admin sees all.
- Status changes derive the actor from the authenticated identity, never from
  the body. `POST /bookings/{id}/status` rejects customers with `403
  use_cancel`; they must call `/cancel`.
- Expected failures use `ApiError(code, message, status_code, details)`.

### Error shape

```json
{
  "error": {
    "code": "offer_expired",
    "message": "This offer has expired",
    "details": null
  },
  "request_id": "0b0c…"
}
```

| Status | When |
| --- | --- |
| 400 | malformed/invalid input |
| 401 | missing/expired session |
| 403 | authenticated but not allowed (role, origin, CSRF) |
| 404 | missing or not visible to the caller |
| 409 | state conflict (closed offer, duplicate review, wrong status) |
| 413 | body over `MAX_UPLOAD_MB` |
| 422 | Pydantic validation |
| 429 | rate limit (includes `Retry-After`) |
| 500 | unexpected; generic message, request id only |

### Rate limits

Login 10/min, register 5/min, refresh 60/min, password 5/min, payment capture
10/min, webhook 120/min. Limits are per client; `429` is returned with
`Retry-After`.

### Idempotency

`POST /payments/bookings/{id}` accepts `Idempotency-Key`. The key is unique in
`payments`; replaying it returns the existing intent rather than creating a
second charge.

---

## 2. Endpoint catalogue

### 2.1 Health (unversioned)

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| GET | `/health` | none | liveness: status, service, env |
| GET | `/health/ready` | none | database check; 503 when unavailable |

### 2.2 Auth — `/api/v1/auth`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/register` | none | 201; creates user + `customer` role + session; 5/min |
| POST | `/login` | none | email + password; optional TOTP code; 10/min |
| POST | `/refresh` | refresh token | rotates refresh; returns new access/CSRF |
| POST | `/logout` | refresh token | 204; revokes session and clears cookies |
| POST | `/password/forgot` | none | always generic; stores hashed code; 5/min |
| POST | `/password/reset` | none | code + new password; 204 |
| POST | `/mfa/setup` | user | returns TOTP secret + `otpauth://` URI once |
| POST | `/mfa/enable` | user | verifies a TOTP code and enables MFA; 204 |

`TokenOut` returns user, roles, expiry and (for non-web clients) the access and
refresh tokens. Web clients rely on cookies; tokens are never written to
`localStorage`.

### 2.3 Account — `/api/v1/me`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `` | current user, roles, locale, MFA state |
| PATCH | `` | update name/locale/phone (validated) |
| GET | `/notifications?limit=50` | newest first |
| POST | `/notifications/{id}/read` | 204 |
| POST | `/notifications/read-all` | 204 |
| POST | `/device-tokens` | 201; register FCM/APNs token |
| DELETE | `/device-tokens/{token_id}` | 204 |
| GET | `/sessions` | active sessions with device metadata |
| DELETE | `/sessions/{session_id}` | 204; revoke one session |

### 2.4 Catalog — `/api/v1/catalog`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/taxonomy` | full canonical JSON (issue tags, services, expertise, statuses, labels en/ta) |
| GET | `/issues?locale=en\|ta` | localized issue catalogue with estimate bands |
| GET | `/services?locale=en\|ta` | localized service catalogue |
| GET | `/expertise` | sorted expertise ids |

These are public (no auth) so the landing page and booking form can render
without a session.

### 2.5 Vehicles — `/api/v1/vehicles`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `` | caller's vehicles |
| POST | `` | 201; plate normalized server-side, unique per owner |
| PATCH | `/{vehicle_id}` | owner only; partial update |
| DELETE | `/{vehicle_id}` | 204; blocked when bookings reference it |

### 2.6 Providers — `/api/v1/providers`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/search?lat&lon&issue_tag&kind&limit` | proximity + expertise/kind filter, deterministic rank |
| POST | `` | 201; create mechanic / virtual_garage / physical_garage; grants provider role |
| GET | `/me` | all providers owned/membered by caller |
| GET | `/{provider_id}` | provider detail |
| PATCH | `/{provider_id}` | owner/manager only; availability, location, profile |
| POST | `/{provider_id}/kyc` | 201; masked identifier + file key |
| GET | `/{provider_id}/kyc` | owner/manager/admin; status list |

`search` requires authentication in the current build (it is marketplace data,
not public). `kind` must be one of the three provider kinds; `limit` 1–30.

### 2.7 Bookings and offers — `/api/v1`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/bookings` | customer | 201; validates vehicle ownership, taxonomy, dispatches offers |
| GET | `/bookings?as_role=customer\|provider&limit` | user | customer's or assigned-provider's list; admin sees all |
| GET | `/bookings/{id}` | party | customer, provider member or admin |
| GET | `/bookings/{id}/events` | party | append-only timeline |
| POST | `/bookings/{id}/status` | provider/system | state machine; customers get `403 use_cancel` |
| POST | `/bookings/{id}/cancel` | party | role-aware cancellation and conditional fee |
| POST | `/bookings/{id}/finalize` | assigned provider | `{service_paise}`; builds server quote, moves to `payment_pending` |
| POST | `/bookings/{id}/review` | customer | 201; completed booking only; one per booking |
| GET | `/offers/mine` | provider | pending/expired offers for caller's providers (`booking_id` included) |
| POST | `/offers/{id}/accept` | provider | atomic accept; 409 if closed/expired |
| POST | `/offers/{id}/decline` | provider | 204 |
| POST | `/bookings/{id}/redispatch` | customer/admin | re-run dispatch while still `searching` |

Request bodies never include prices, totals, provider assignment or
authoritative status. `BookingStatusIn` carries only `status`, optional `note`
and `reason`.

### 2.8 Payments — `/api/v1/payments`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/bookings/{booking_id}` | party | 201; `{method}`, optional `Idempotency-Key`; amount server-side |
| GET | `/bookings/{booking_id}` | party | all payment attempts for the booking |
| GET | `/{payment_id}` | party | one payment |
| POST | `/{payment_id}/cash` | assigned provider | provider/member only |
| POST | `/{payment_id}/confirm-qr` | admin | manual UPI confirmation, audited |
| POST | `/{payment_id}/capture` | customer | **fake gateway only**; disabled in production |
| POST | `/webhook` | Razorpay signature | raw-body signature + amount check; idempotent |

Payment statuses: `created`, `pending`, `captured`, `failed`, `refunded`.
A successful capture completes the booking as `system` and appends the event.

### 2.9 Admin — `/api/v1/admin`

All routes require `admin` + MFA claim (when enabled) and write audit entries
for mutations.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/stats` | users, providers, verified providers, bookings, open bookings, captured revenue |
| GET | `/providers?status&limit` | provider list with KYC context |
| POST | `/providers/{id}/verify` | verify/unverify with reason; audited |
| GET | `/kyc?status=pending&limit` | KYC queue |
| POST | `/kyc/{document_id}/review` | approve/reject with notes; audited |
| GET | `/bookings?status&limit` | cross-market booking list |
| POST | `/users/{id}/roles` | grant/revoke a role; audited |
| GET | `/audit?limit` | newest audit entries |

### 2.10 WebSocket

`GET /ws/bookings/{booking_id}` (upgrade). The client offers the subprotocol
list `["bearer", "<access token>"]` (not a query string, so the token is not
logged in URLs). The server validates the token, session and booking
visibility, accepts with subprotocol `bearer`, sends a `booking.snapshot`, then
pushes status updates. Clients send a heartbeat every 25 s. Close codes: `4401` unauthenticated,
`4403` not allowed.

The manager is in-process; multi-worker fan-out is a roadmap item.

---

## 3. Contract types

`packages/contracts/src/index.ts` mirrors the wire shape for the web client:
`User`, `TokenResponse`, `Vehicle`, `Booking`, `BookingOffer`, `Quote`,
`Payment`, `Provider`, `Review`, admin stats. It is types-only (no runtime),
so it cannot drift into a second business-rule implementation. Domain rules stay
in `packages/domain` and `apps/api/app/domain`.

---

## 4. Status codes by flow

| Flow | Success | Expected failures |
| --- | --- | --- |
| Register | 201 | 409 email exists, 422 weak password |
| Login | 200 | 401 bad credentials, 429 rate limit, 401 MFA required |
| Refresh | 200 | 401 expired/revoked/replayed |
| Create booking | 201 | 404 vehicle, 422 taxonomy, 401 |
| Accept offer | 200 | 404, 409 closed/expired, 403 not your provider |
| Status change | 200 | 403 actor/role, 409 invalid transition |
| Finalize | 200 quote | 403 not assigned, 409 not in progress, 422 amount |
| Payment intent | 201 | 404 booking, 409 not payable, 400 gateway config |
| Capture (fake) | 200 | 404 disabled/not found, 403 not customer, 409 amount |
| Review | 201 | 403 not owner, 409 not completed/duplicate |
| Admin mutation | 200 | 401, 403 role/MFA, 404 |

---

## 5. Versioning and compatibility

- `/api/v1` is the compatibility boundary. Additive fields are safe; removing
  or renaming a field requires `/api/v2`.
- Enums are strings; clients must tolerate unknown values rather than crash.
- `packages/contracts` is updated in the same commit as a wire change.
- Deprecations are announced in `docs/MIGRATION-LOG.md` and kept for at least
  one mobile release.

---

## 6. Deliberately absent endpoints

No endpoints exist yet for: Google OAuth, push delivery, chat/messages,
payouts/settlement, marketplace products/orders, fleet, warranty claims,
disputes/tickets, referrals, or media upload beyond KYC metadata. Adding them
requires a schema migration, service, tests and updates to
`docs/V2-DATABASE-PLAN.md` and this file.
