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
- Each session carries a server-side `mfa_verified` flag set only when its
  login completed a TOTP challenge. Refresh rotation copies that flag
  verbatim — it is never re-derived from `users.mfa_enabled` — and the access
  token's `mfa` claim is honoured only when the session flag agrees.
- `POST /auth/mfa/enable` enables MFA **and revokes every existing session
  for the user, including the current one**, in the same transaction. The
  caller must then log in again with password + TOTP; pre-enrolment access
  tokens fail with `401 session_revoked` and pre-enrolment refresh tokens are
  rejected. Clients must treat a successful enable as a logout.
- `AuthDep` resolves the user from the bearer token or cookie; a missing/invalid
  session is `401` with `{"error": {"code": "unauthenticated"}}`.
- Admin routes require the `admin` role **and** verified MFA when
  `ADMIN_MFA_REQUIRED=true`: `users.mfa_enabled` must be true *and* the
  session must be MFA-verified (`auth.mfa` claim on an `mfa_verified`
  session). The account flag alone never grants admin access.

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
10/min, webhook 120/min, checkout-token exchange 20/min. Limits are per client;
`429` is returned with `Retry-After`.

### Idempotency

`POST /payments/bookings/{id}` accepts `Idempotency-Key` (the web client sends a
fresh `crypto.randomUUID()` per attempt). The key must be 1–80 printable ASCII
characters; anything else is rejected with `422 invalid_idempotency_key` before
the booking is touched. The key is unique in `payments`:

- replaying the same key with the same booking, method and amount returns the
  existing intent (201) without a second charge;
- reusing it for another booking, method or amount returns `409
  idempotency_conflict`;
- reusing it for a `failed`/`cancelled` attempt returns `409 idempotency_closed`
  so the client starts a new attempt with a new key.

Requests without a key reuse the one active intent for the booking. If the
invoice total/currency changed after that intent was created, the stale intent
is cancelled (`failure_reason = invoice_changed`) and a fresh intent is minted
for the new invoice. A second active intent with a different method returns
`409 payment_method_conflict`; a booking that already has a captured payment
returns `409 already_paid`.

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
| POST | `/mfa/enable` | user | verifies a TOTP code, enables MFA, revokes all sessions for the user (incl. current); 204 — re-login with password + TOTP required |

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
| GET | `/search?lat&lon&issue_tag&service_id&kind&limit` | proximity + expertise/kind filter, deterministic rank |
| POST | `` | 201; create mechanic / virtual_garage / physical_garage; grants provider role; `expertise` and `services` are canonical ids |
| GET | `/me` | all providers owned/membered by caller |
| GET | `/{provider_id}` | provider detail |
| PATCH | `/{provider_id}` | owner/manager only; availability, location, profile, `expertise`, `services` (a supplied list replaces the saved rows; a services-only write unions with the saved expertise) |
| POST | `/{provider_id}/kyc/upload` | 201 (200 on idempotent replay); bounded multipart evidence upload (PDF/JPEG/PNG, max 8 MiB, magic-byte sniff, SHA-256 verify, pinned version ID, per-provider quotas) |
| POST | `/{provider_id}/kyc` | 201 (`evidence_required: true`) while `KYC_ALLOW_LEGACY_IDENTIFIER_ONLY=true`; `410 kyc_upload_required` when retired |
| GET | `/{provider_id}/kyc` | owner/manager/admin; safe status summary (`upload_status`, `scan_status`, `is_legacy`, `mime_type`, `size_bytes`; never exposes `storage_key`/`file_key`) |

`search` requires authentication in the current build (it is marketplace data,
not public). `kind` must be one of the three provider kinds; `limit` 1–30.
`service_id` uses the same resolution as dispatch (see below), so search and
offer creation can never disagree about which providers are eligible.

**Provider capabilities.** `POST /providers` and `PATCH /providers/{id}` accept
`expertise: list[str]` and `services: list[str]`. Every id is validated against
`packages/domain/taxonomy.json`: an unknown expertise id raises
`422 unknown_expertise` and an unknown service id raises `422 unknown_service`,
both with `details.unknown` / `details.service_id`. The persisted expertise is
the union of the submitted expertise and the expertise implied by the submitted
services (`app/services/providers.py::_validate_tags`). A capabilities `PATCH`
replaces a supplied list, so no stale `ProviderExpertise` or `ProviderService`
row is left behind; when only `services` is sent, the saved expertise is kept and
unioned with the expertise of the new services. The route re-checks ownership
through the existing `owned_provider` dependency. A provider may still declare an
expertise that its services do not imply. That is the existing V1 business rule
(expertise, not service, is the dispatch signal) and this milestone does not
change it.

**Virtual Garage details.** `virtual_garage` providers carry a
`virtual_garage_details` row (`storage_capacity` non-negative int,
`access_hours` free text ≤80 chars, `pickup_available` bool) in the existing
`virtual_garage_details` table — no new table. `POST /providers` accepts the
three fields (validated; rejected with 422 for other kinds);
`PATCH /providers/{id}` accepts them partially (only submitted keys change;
a missing details row on a legacy VG provider is created on first VG update).
`ProviderOut.virtual_garage_details` is the nested object or `null` for
non-VG providers. `PATCH` also accepts `city` and maps wire `lat`/`lon` onto
`base_lat`/`base_lon` (omitted coordinates leave the saved location intact).

### 2.7 Bookings and offers — `/api/v1`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/bookings` | customer | 201; validates vehicle ownership, taxonomy (including a dispatchable service), service area and a tz-aware future `scheduled_at`, dispatches service-aware offers; optional `client_request_id` makes a retry idempotent |
| POST | `/bookings/estimate` | customer | pre-booking price band (`kind: "estimate"`); integer paise; never a confirmed quote |
| GET | `/bookings?as_role=customer\|provider&limit` | user | customer's or assigned-provider's list; admin sees all; includes public provider identity once assigned |
| GET | `/bookings/{id}` | party | customer, assigned provider, provider member or admin; includes public provider identity. A dispatched-but-unaccepted provider gets `404` |
| GET | `/bookings/{id}/events` | party | append-only timeline |
| POST | `/bookings/{id}/status` | provider/system | state machine; customers get `403 use_cancel`; cannot set `payment_pending` without a finalized positive invoice (`409 invalid_status`) |
| POST | `/bookings/{id}/cancel` | party | role-aware cancellation and conditional fee; closes pending offers and invalidates open intents in the same transaction |
| POST | `/bookings/{id}/finalize` | assigned provider (owner) | `{service_paise}`; locks the booking row, re-reads it, then builds the server quote, persists it and moves to `payment_pending`; rejects a zero total and gives a concurrent duplicate `409 invalid_status` |
| POST | `/bookings/{id}/review` | customer | 201; completed booking only; one per booking |
| GET | `/offers/mine` | provider | live offers only: `status = pending`, `expires_at > now` and the booking still `searching`; each with a non-identifying `booking` job summary |
| POST | `/offers/{id}/accept` | provider | atomic accept under a booking-row lock; 409 if closed/expired/cancelled |
| POST | `/offers/{id}/decline` | provider | 204; conditional on the offer still being `pending` (409 otherwise) |
| POST | `/bookings/{id}/redispatch` | customer/admin | re-run dispatch while still `searching`; a scheduled booking is rejected after its cutoff with `409 booking_window_closed` |

Request bodies never include prices, totals, provider assignment or
authoritative status. `BookingStatusIn` carries only `status`, optional `note`
and `reason`. `client_request_id` is a client-generated UUID used solely for
idempotency; the unique key is `(customer_id, client_request_id)`, so a repeated
create returns the original booking instead of opening a second job.

**Invoice invariant.** `payment_pending` is the payable state. It may be entered
only by `POST /bookings/{id}/finalize`, which writes the server-built invoice
(components sum to `subtotal_paise`; `total_paise = subtotal_paise +
gst_paise`; `total_paise > 0`). `POST /bookings/{id}/status` with
`payment_pending` is rejected with `409 invalid_status` unless that invoice is
already persisted, so a client cannot skip finalisation and leave a zero-total
booking that intent creation must reject. Payment amounts remain
`booking.total_paise` as stored; the check lives in
`apps/api/app/services/bookings.py::has_payable_invoice`, not in a client.
Finalization takes the booking row lock before that check, so two simultaneous
requests cannot both write an invoice: the winner commits and the loser
re-reads `payment_pending` and receives `409 invalid_status`.

`POST /bookings/estimate` accepts the same non-money inputs as create
(`vehicle_id`, `issue_tag`, `service_id`, `lat`, `lon`, `scheduled_at`) and
returns `service_paise_min/max`, `distance_*`, `convenience_fee_paise`,
`gst_*`, `subtotal_*`, `total_paise_min/max`, `is_night`,
`provider_available`, `nearest_provider_distance_m`, `search_radius_km` and the
service-area bbox. It also returns `scheduled_min_lead_minutes`: the minimum
advance notice for a scheduled booking, derived from `OFFER_TTL_MINUTES` so the
client shows exactly the number the server enforces. The taxonomy supplies the
service band; distances and fees
come from the same `build_quote` used for the final invoice. A location outside
`GEOCODER_SERVICE_AREA` is rejected with `422 out_of_area` on both estimate and
create. `scheduled_at` must carry a timezone offset and be in the future; a
naive or past value is rejected with `422`, because the night-rate window and
the cancellation notice are derived from it. A scheduled instant that cannot
fit a complete acceptance window (`scheduled_at < now + 2 × TTL`) is rejected
with `422 scheduled_too_soon` and `details` carrying `scheduled_at`,
`minimum_lead_minutes` and `offer_ttl_minutes`.

#### Service-aware provider matching

Dispatch (`POST /bookings`, `POST /bookings/{id}/redispatch`), estimate and
`GET /providers/search` share one rule, in
`app/domain/taxonomy.py::dispatch_expertise`. The taxonomy is the only source of
the ``service → expertise`` mapping; no service name or id pair is duplicated in
the dispatch service.

| Booking inputs | Implemented behaviour |
| --- | --- |
| `issue_tag` only | Unchanged: the issue tag maps to its expertise (`issue_tag_to_expertise`) and only providers whose expertise set contains it are candidates. A tag without an expertise (`other`) and an unknown tag still add no filter, exactly as before. |
| `service_id` only, `issue_tag` null | The canonical service resolves to its expertise and only providers with that expertise are candidates. Availability, verification, penalisation, radius and ranking are unchanged. An unrelated provider is never offered the job. |
| Both present | The issue tag wins when it carries an expertise, so the candidate pool never widens; `service_id` is used only when the tag maps to no expertise (for example `other`). No combined AND filter and no new intersection rule was introduced, because `taxonomy.json` defines no such constraint. |
| Unknown `service_id` | Fails closed: `422 unknown_service` on create and estimate, `422 unknown_service` on search. Dispatch never receives it because create validates first. |
| Service with no expertise (`towing`) | Fails closed: `422 service_not_dispatchable` with `details.service_id` on create and estimate, `422 service_not_dispatchable` on search. No fallback expertise is invented, so the job is never broadcast to every available provider. |

Because a booking cannot be created without a resolvable expertise, the
"broadcast to everyone" fallback is gone for both service and tag inputs.
`towing` is therefore not bookable yet; mapping it needs a product decision
(dedicated dispatch rule or a taxonomy expertise) and is recorded as a
limitation rather than silently widened.

#### Pending-offer privacy boundary

A `searching` booking dispatches one offer to several providers, including
providers who never win it. `GET /offers/mine` therefore returns an
`OfferBookingOut` containing only `id`, `issue_tag`, `service_id`,
`scheduled_at` and `created_at`; the distance comes from `OfferOut`. The
customer's free-text `description`, street `address`, exact
`location_lat`/`location_lon` and customer identity are withheld until that
provider's offer is accepted. Accepting returns the full `BookingOut`. A
pending provider hitting `/bookings/{id}` or `/bookings/{id}/events` directly
gets `404`, not a redacted partial. The email/phone/name are never on either
shape.

#### Atomic offer acceptance

`POST /offers/{id}/accept` locks the booking row first and then the offer row,
matching `cancel_booking` and the expiry sweep. The winning write is conditional
on `Booking.status = 'searching'` and `BookingOffer.status = 'pending'`, so:

- two providers tapping accept at once produce exactly one `assigned` booking
  and one `booking_events` row; the loser re-reads the committed state and gets
  `409 offer_closed`;
- a cancellation or expiry that wins the lock cannot be resurrected by a late
  accept, and their conditional updates cannot overwrite each other;
- the winner's competing pending offers are closed to `declined` in the same
  transaction, and `decline_offer` is itself conditional so it cannot overwrite
  an offer that was accepted concurrently.

#### Offer expiry and scheduled acceptance

Offers carry `expires_at` (`OFFER_TTL_MINUTES`, 15 minutes by default). The TTL
is the acceptance-window duration for both immediate and scheduled bookings,
but the cutoff differs:

- **Immediate** (`scheduled_at` absent): `expires_at = created_at + TTL`, the
  original behaviour.
- **Scheduled**: `expires_at = scheduled_at − TTL`, so a booking made days ahead
  stays actionable until one full window before the slot instead of lapsing 15
  minutes after the customer confirmed.
- **Minimum notice**: a scheduled booking needs `2 × TTL` (30 minutes at the
  default), one full window to accept plus one to expire before the slot. A
  nearer instant is rejected with `422 scheduled_too_soon`.
- All arithmetic is performed on timezone-aware UTC instants by
  `app/domain/scheduling.py`; a naive datetime raises rather than being guessed.

Expiry is enforced on read: `/offers/mine` hides lapsed offers and offers on
non-`searching` bookings, and accept rejects a lapsed offer with
`409 offer_expired`. Acceptance also derives the booking-level cutoff from the
*current* `OFFER_TTL_MINUTES` and rejects a scheduled booking at or after
`scheduled_at − TTL` with `409 booking_window_closed`, even when its offer row
is still live. A legacy offer written under a shorter TTL (and therefore
expiring later than the current cutoff) can no longer bypass the window.
Immediate bookings (`scheduled_at` absent) keep the offer-only behaviour. A
sweep then persists the change:

- `python -m app.jobs.expire_offers` opens its own session, expires lapsed
  pending offers, moves searching bookings with no remaining live offer to
  `expired` (one `system` event each) and exits. `python -m
  app.jobs.expire_offers_worker` runs the same sweep every
  `OFFER_EXPIRY_INTERVAL_SECONDS` (default 60) until `SIGTERM`/`SIGINT`; a
  failed sweep is logged and retried with a capped backoff. Both paths take a
  PostgreSQL session-scoped advisory lease on a dedicated connection and run
  the entire sweep on that same connection, committing and then unlocking it,
  so a second worker, an overlapping systemd tick or a manual run cannot sweep
  concurrently and the lock is provably held for the whole transaction. The
  sweep is also idempotent, so repeated or overlapping ticks are safe even
  without the lease. One sweep processes at most 500 bookings (about 500/min at
  the default interval); a larger backlog drains across ticks.
- A scheduled booking is only closed once `scheduled_at − TTL <= now`, even if
  its offer rows are missing or were written with the shorter immediate TTL by
  an older build. The sweep cannot end a scheduled acceptance window early.
- The sweep's candidate query excludes every booking whose cutoff is still in
  the future (`scheduled_at > now + TTL`), for both the "searching with no live
  offer" and "lapsed pending offer" branches. A backlog of future scheduled
  bookings therefore cannot occupy the `limit` window and starve an immediate
  booking that is genuinely ready to expire. Their offers are already hidden by
  `expires_at`; when the cutoff arrives the booking and its offers are expired
  in one pass. Future scheduled rows are not merely skipped inside the loop,
  which would still let them consume candidate slots.
- With the existing `ix_bookings_status` and `ix_booking_offers_booking_id`
  indexes the two branches are served without a new composite index; the cutoff
  predicate is a cheap comparison in the same row filter, and the support query
  is a per-candidate `EXISTS`. No migration was added for this change.
- `POST /bookings/{id}/redispatch` takes the booking row lock first, matching
  accept, cancel and the sweep, then re-reads the status. It cannot create
  offers for a booking that was assigned, cancelled or expired while the
  request waited. For a scheduled booking it also rejects a call at or after
  `scheduled_at − TTL` with `409 booking_window_closed`, so re-dispatch never
  inserts an offer that is already invisible/expired. Immediate bookings keep
  their existing `searching` behaviour.
- A scheduled booking is not expired merely because its initial offers were all
  declined early: it stays `searching` until the cutoff, when the sweep closes
  it. There is no automatic repeated-dispatch round in this milestone.
- `infra/systemd/clutchd-expire-offers.timer` is **configured in the repository,
  not deployed or observed running**. Once deployed it must be enabled (for
  example `systemctl enable --now clutchd.target`, which `Wants` the timer, or
  `systemctl enable --now clutchd-expire-offers.timer`); enabling
  `clutchd.target` is what starts its `Wants=` units at boot.
- `Persistent=true` on this timer is inert for catch-up. systemd only applies
  `Persistent=` to `OnCalendar=` timers; for this `OnBootSec` /
  `OnUnitActiveSec` pair a missed tick is not replayed, which is acceptable only
  because the sweep is idempotent and the next minute's tick catches up.
- Locally `infra/docker-compose.yml` runs a long-lived `expire-offers` worker
  after `migrate`, restarting it if it exits. This is deliberately not an
  in-process timer, so scaling API workers cannot multiply it, and the advisory
  lease keeps it safe alongside the systemd timer. Operational checks (logs,
  lease skips, backlog SQL) are in `docs/STAGING-OPERATIONS.md`.
- `POST /admin/offers/sweep` is the audited manual trigger for operations and
  tests and calls the same `expire_stale_offers()` function. It deliberately
  runs inside the request transaction without the advisory lease; the booking
  row locks and conditional updates keep it safe alongside a worker.

The sweep locks each candidate booking before touching its offers, the same
order as accept and cancel, so an accept holding a booking row cannot deadlock
with a sweep that is closing that booking's offers.

Expiry is not a push notification: no worker sends the customer alert yet. No
deployment, enablement or production observation of the timer is claimed.

### 2.8 Payments — `/api/v1/payments`

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/bookings/{booking_id}` | party | 201; `{method}`, optional `Idempotency-Key`; amount server-side |
| GET | `/bookings/{booking_id}` | party | all payment attempts for the booking |
| GET | `/{payment_id}` | party | one payment |
| POST | `/{payment_id}/cash` | assigned provider | provider/member only; booking must be `payment_pending` |
| POST | `/{payment_id}/confirm-qr` | admin | manual UPI confirmation; booking/amount/state re-checked |
| POST | `/{payment_id}/capture` | customer | **fake gateway only**; disabled in production |
| POST | `/webhook` | Razorpay signature | raw-body HMAC, `x-razorpay-event-id` dedupe, retry `503` |
| POST | `/bookings/{booking_id}/checkout-session` | customer | 201; `{method: "razorpay"}` + optional `Idempotency-Key`; returns a single-use hosted-checkout URL |
| POST | `/checkout-sessions/exchange` | none (token) | public, token-only; consumes the URL token and returns non-secret checkout data |

Payment statuses: `created`, `pending`, `captured`, `failed`, `cancelled`,
`refund_pending`, `refunded`. A successful capture completes the booking as
`system` and appends exactly one `booking.completed` outbox event; repeated
delivery is idempotent. Cash and admin-QR confirmations write an `audit_logs`
entry attributed to the acting provider/admin user, and their `booking_events`
row carries that user id (with role `provider`/`admin`) instead of an anonymous
system actor.

Settlement rules:

- Capture locks the booking row and then the payment row, so it serialises with
  cancellation (which locks the booking and invalidates open intents in the same
  transaction).
- Capture re-reads the invoice and rejects a stale amount or currency. Cash/QR/
  fake rejections are persisted as `failed` with a `payment.capture_rejected`
  outbox event before the 4xx is returned.
- A gateway-confirmed charge that cannot be settled (late capture after
  cancellation, duplicate capture, amount/currency mismatch) is stored as
  `refund_pending` with a `payment.refund_required` outbox event. A duplicate
  gateway identifier is treated as a reconciliation, not proof of a second
  collection, and writes `payment.reconciliation_required` with both database
  references. **No refund is performed or claimed**; execution is a documented
  next phase.
- A different gateway payment id arriving while the row is already
  `refund_pending`/`refunded` is a second real charge: it gets its own durable
  extra-charge event, and the original row's gateway id, amount, currency and
  capture timestamp are never overwritten.
- Refund/reconciliation instructions are deduped in the database per actual
  gateway charge (`outbox_events.dedupe_key`). `payment.captured` followed by
  `order.paid` for one charge yields exactly one `payment.refund_required`;
  concurrent distinct event ids behave the same, while distinct charges remain
  separate rows.
- If cash is collected after the gateway already settled the same payment, the
  manual collection is rejected with `409 already_paid` and durable audit plus
  `payment.manual_settlement_conflict` outbox evidence records the booking,
  payment, acting user/role and reason. The payment is not settled again.
- Manual cash or admin QR confirmation against a `refund_pending`/`refunded`
  payment is rejected the same way (`409 already_paid`) with reason
  `payment_awaiting_refund`. The audit/outbox evidence records the booking,
  payment, actor, role and gateway id, and the payment status and original
  settlement evidence stay unchanged.
- A normalised UPI/bank reference (casefold plus collapsed whitespace) can
  settle at most one payment. Reusing a reference that already settled another
  payment returns `409 manual_reference_conflict` and records
  `payment.manual_settlement_conflict` with reason
  `duplicate_manual_reference`; the partial unique index catches the genuinely
  concurrent case. A same-reference replay against the same settled payment is
  still an idempotent success, while a different reference is a conflict.
- Payment-intent reuse is restricted to an active `created`/`pending` intent
  with the same method/amount that is not flagged for manual reconciliation.
  Settled/refund/reconciliation rows return `409 already_paid`; closed rows
  return `409 idempotency_closed`; a key reused with another method or amount
  returns `409 idempotency_conflict`.
- Gateway evidence is persisted before the settlement decision:
  `gateway_amount_paise`, `gateway_currency`, `gateway_payment_id`,
  `gateway_order_id` and `gateway_captured_at`. Outbox payloads use the actual
  gateway amount/currency; the expected invoice amount stays alongside. A
  legacy row with no recorded gateway amount is marked
  `manual_reconciliation_required` and its payload says
  `amount_source: "invoice_expected"`.
- Razorpay order creation happens while the booking row is locked, so intent
  creation stays serialised. The accepted lock duration is bounded by the 10s
  HTTP timeout. Order creation moves no money; an unpaid order left by a later
  rollback is an orphan carrying `receipt`/`notes.booking_id` for
  reconciliation and expires if never paid.
- Webhook events are deduped by `x-razorpay-event-id` in
  `payment_webhook_events`. A duplicate returns 200 without reprocessing.
  Unknown orders are retried for at most eight deliveries or fifteen minutes
  from first observation; every delivery updates `attempts`/`last_seen_at` and
  returns `503` while retryable. On exhaustion the event becomes terminal
  (`ignored`, outcome `unknown_order`), records durable
  `payment.webhook_unknown_order` evidence, and is acknowledged with `200` so
  the gateway stops redelivering. Unsupported events are stored `ignored`.
  A signed but malformed payload is terminal (`ignored`, outcome
  `malformed_payload`) with a `payment.webhook_malformed` outbox signal — it is
  never retried forever. Non-ASCII signature headers are rejected as a normal
  `400 invalid_signature`, not a 500.

#### Hosted checkout bridge (native Customer)

The native Customer app cannot use the authenticated Web booking page as a
checkout surface. Two endpoints bridge it to Razorpay hosted checkout without a
second payment path:

1. `POST /payments/bookings/{booking_id}/checkout-session` (customer only)
   accepts `{"method": "razorpay"}` plus the usual `Idempotency-Key`. It
   composes the authoritative `create_intent()` reuse logic, so amount,
   ownership, `payment_pending`, active-intent reuse and conflict rules are
   unchanged. It returns `201` with `payment_id`, `method`, `amount_paise`,
   `currency`, `checkout_url` and `expires_at`. `checkout_url` is
   `{PUBLIC_CHECKOUT_ORIGIN}/pay#t={opaque_token}`; the token is in the fragment,
   never a query parameter.
2. `POST /payments/checkout-sessions/exchange` (public) accepts `{"token": ...}`
   and returns only `payment_id`, `method`, `amount_paise`, `currency`,
   `gateway_order_id`, `razorpay_key_id`, `expires_at` and `booking_reference`.
   It never returns gateway secrets, JWTs or customer PII.

Token rules:

- 256-bit opaque token (`secrets.token_urlsafe(32)`); only its SHA-256 hash is
  stored in `payment_checkout_sessions`.
- Bound to `payment_id`, `booking_id`, `customer_id`, `amount_paise`,
  `currency`, `method = "razorpay"` and `expires_at`; lifetime 15 minutes.
- Single-use. Exchange locks booking then payment then checkout session, re-reads
  and validates every binding and the live booking/payment/invoice state, then
  sets `consumed_at`. A replay sees the consumed row.
- Unknown, expired and consumed tokens all return `404 checkout_session_invalid`.
  A live token whose booking, payment or invoice moved on returns
  `409 checkout_stale`. Missing gateway configuration returns
  `409 gateway_not_configured`; a missing checkout origin returns
  `409 checkout_unavailable`.
- A new session request consumes older unused sessions for the same payment and
  issues a fresh token; the payment intent and Razorpay order are reused, never
  duplicated.
- Neither endpoint captures, changes booking status, modifies the invoice or
  creates another Razorpay order. The signed webhook remains the only capture
  authority. Both responses send `Cache-Control: no-store`.

`PUBLIC_CHECKOUT_ORIGIN` must be an origin only (no path/query/fragment/
credentials) and HTTPS in production; it is never derived from the request
`Host`. It is added to the restricted CORS/origin allow-list. The exchange is
CSRF-exempt because it is token-authenticated and carries no cookie.

### 2.9 Admin — `/api/v1/admin`

All routes require `admin` + MFA. `ADMIN_MFA_REQUIRED` is on by default and
`APP_ENV=production` refuses to boot with it off. Mutations write audit entries.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/stats` | users, providers, verified providers, bookings, open bookings, captured revenue |
| GET | `/providers?status&limit` | provider list with KYC context |
| POST | `/providers/{id}/verify` | verify/unverify with reason; audited |
| GET | `/kyc?status=pending&limit` | KYC queue |
| POST | `/kyc/{document_id}/review` | approve/reject with notes; audited |
| GET | `/bookings?status&limit` | cross-market booking list |
| POST | `/offers/sweep` | run the offer/booking expiry sweep; audited as `offers.sweep` |
| GET | `/payments/reconciliation?limit` | payments/outbox needing refund or manual reconciliation; read-only |
| GET | `/payments/investigations?limit&offset` | paginated read-only evidence for unmatched/unknown-order webhooks and duplicate manual references |
| POST | `/users/{id}/roles` | grant/revoke a role; audited |
| GET | `/audit?limit` | newest audit entries |

`/payments/investigations` returns only
`payment.webhook_unmatched`, `payment.webhook_unknown_order` and
`payment.manual_reference_duplicate`. It never echoes raw outbox payloads or
unrelated topics, resolves payment/booking links from validated identifiers, and
marks exhausted unknown orders as terminal while duplicate manual references
remain `manual_review`. It performs no capture, refund or automatic resolution.

#### First-administrator bootstrap (CLI, no route)

A fresh deployment has no administrator, so the role API cannot be used. The
only exception is an out-of-band CLI:

```bash
python -m app.cli.bootstrap_admin --email first-admin@example.com
```

It requires **both** `DEPLOYMENT_ENV=staging` from the loaded configuration and
a `deployment_identity` row whose `environment` is `staging`. The database
identity is recorded once by `python -m app.cli.init_deployment_identity
--environment staging` on a newly provisioned database and cannot be relabelled.
The process marker alone is never sufficient, so an inline
`DEPLOYMENT_ENV=staging` cannot unlock a production database. Missing, unknown
or mismatched identities fail closed.

The target must be an exact, existing, active account with `mfa_enabled=true`;
the bootstrap has no parameter that relaxes MFA. It refuses if any administrator
already exists, serialises concurrent attempts with a transaction-scoped
advisory lock, and writes the `role_assignments` row and the `admin.bootstrap`
audit row in one transaction. Before writing, the CLI prints the non-secret
database identifier and identity and asks the operator to type the database name.
Exit codes are `0` granted, `1` refused and `2` wrong process environment.

### 2.10 WebSocket

`GET /ws/bookings/{booking_id}` (upgrade). The client offers the subprotocol
list `["bearer", "<access token>"]` (not a query string, so the token is not
logged in URLs). The server validates the token, session and booking
visibility, accepts with subprotocol `bearer`, sends a `booking.snapshot`, then
pushes status updates. Clients send a heartbeat every 25 s. Close codes: `4401` unauthenticated,
`4403` not allowed.

The manager is in-process; multi-worker fan-out is a roadmap item.

### 2.11 Geocoding — `/api/v1/geocode`

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/geocode?q=` | forward search; same policy as the web `/api/geocode` |
| GET | `/geocode?lat=&lon=` | reverse lookup for a GPS fix |

Both tiers share one Redis budget key (`clutchd:geocoder:budget:upstream`) and
one atomic Lua script, so they cannot double the provider's one-request-per-
second policy. Refusals are explicit: a **genuine rate limit** is `429` with
`Retry-After` and `{ limited: true, retryAfterMs }`; an **unavailable or corrupt
budget** is `503` with `{ unavailable: true, degraded: true }` and no
`Retry-After`, because an infrastructure outage is not a one-second wait. An
upstream provider failure stays `200 { degraded: true }` so local provider
matches and the map remain usable. The operator runbook is
`docs/GEOCODER-OPERATIONS.md`.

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
