# V2 Architecture

**Status:** foundation implemented and tested. This document describes what is
actually in the repository at this commit, not an aspirational target. Items
that are not built are marked and tracked in `docs/V2-ROADMAP.md`.

---

## 1. Goals and constraints

- **Market:** vehicle care in Coimbatore, Tamil Nadu. INR only.
- **Languages:** English and Tamil, switchable and persisted.
- **Location-aware discovery:** proximity plus expertise, deterministic
  ordering, PostGIS when available.
- **One account, many capabilities:** a user can be a customer, mechanic,
  Virtual Garage and physical garage without duplicate accounts.
- **Server authority:** pricing, payment amount, status transitions and
  verification are decided server-side. Clients submit intent, not truth.
- **Expandable:** monorepo with a shared domain package and a versioned API so
  web, mobile and future integrations consume one contract.

Non-goals for this foundation: parts marketplace, fleet management, warranty
claims, payouts/settlement, disputes, Google OAuth, push delivery. These are
deferred rather than half-built.

---

## 2. Repository layout

```
ClutchD-2.0/
├── apps/
│   ├── api/                 FastAPI service (Python 3.11+)
│   ├── web/                 Next.js 16 App Router (React 19, Tailwind 4)
│   ├── mobile-customer/     Expo SDK 58 native Customer app
│   └── mobile-provider/     Expo SDK 58 native Provider app
├── packages/
│   ├── domain/              canonical taxonomy.json + pure TS helpers
│   ├── contracts/           wire-format TypeScript types
│   └── mobile-core/         shared mobile API/session/i18n/theme/UI
├── infra/                   Dockerfiles, Compose, Caddy, systemd units
├── scripts/                 secret scan and developer utilities
├── docs/                    audit, plans, decisions, migration log
└── .github/workflows/       CI
```

`packages/domain` is consumed by both runtimes. Python loads the JSON through
`apps/api/app/domain/taxonomy.py`; the web imports the TypeScript helpers. There
is no second copy of the vocabulary.

---

## 3. Runtime topology

### Development

```
browser ──► Next.js :3000 ──► FastAPI :8000 ──► PostgreSQL/PostGIS :5432
                                   │
                                   └────────────► Redis (rate limits; optional)
```

Cookies are same-site in development (`localhost:3000` → `localhost:8000` is
cross-port but same-site for cookies). `CORS_ORIGINS` lists the web origins.

### Production

```
browser ──► Caddy :443 ──┬── /api/*, /ws/* ──► API :8000
                         └── everything else ──► web :3000
```

One public origin means cookies stay same-site, CORS can be restrictive, and
there is one TLS certificate. `infra/docker-compose.yml` runs PostGIS, Redis, a
one-shot migration container, the API, the web app and Caddy.
`infra/systemd/` provides hardened units for a VM install instead.

### Process model

- API: Uvicorn workers. The WebSocket manager is **in-process**, so live
  tracking is correct on one worker only. Horizontal scaling requires the
  planned Redis fan-out (`outbox_events` is the seam).
- Background work: the recurring offer-expiry worker
  (`app/jobs/expire_offers_worker.py`) uses a PostgreSQL advisory lease to
  expire lapsed offers and bookings (bounded to 500 bookings per sweep) and is
  wired into `infra/docker-compose.yml` (`expire-offers`) and
  `infra/systemd/clutchd-expire-offers.{service,timer}` as repository assets
  (not yet confirmed deployed). Notification/email/SMS/push workers and
  Redis-backed WebSocket fan-out are not yet built; `notifications` rows and
  `outbox_events` remain the seam for them. No Celery.
- Migrations run as a separate process before the API starts.

---

## 4. Application layers (API)

```
app/api/v1/*.py     HTTP: parse, authorize, delegate, serialize
app/services/*.py   use cases: transactions, ownership, side effects
app/domain/*.py     pure rules: pricing, state machine, matching, plate, money
app/models/*.py     SQLAlchemy 2 typed mappings
app/schemas/        Pydantic v2 request/response models
app/core/           config, security, middleware, errors, logging, limiter
app/db/             async engine/session and declarative base
app/ws/             connection manager
```

Rules:

- Routers never accept a computed amount or an authoritative status from the
  body.
- Services own transactions. They raise `ApiError` for expected failures.
- Domain modules import neither FastAPI nor SQLAlchemy, so they are unit-tested
  without infrastructure.
- All money fields end in `_paise`, are `int`, and are non-negative.

### Error envelope

Every handled error returns:

```json
{
  "error": {"code": "offer_expired", "message": "This offer has expired", "details": null},
  "request_id": "…"
}
```

`X-Request-ID` is echoed (or generated) and included in logs. Unhandled
exceptions produce a generic 500 without leaking internals.

### Middleware order

From outermost to innermost: CORS → Origin/CSRF → security headers → request
context/logging → body-size limit → routes. The body limit rejects chunked
oversized uploads too, not just `Content-Length`.

---

## 5. Identity and sessions

### Account model

- `users`: email (unique), optional phone (unique), Argon2id hash, locale,
  MFA state.
- `role_assignments`: many roles per user (`customer`, `mechanic`,
  `virtual_garage`, `physical_garage`, `admin`). New registrations receive
  `customer`; provider roles are granted when a provider is created.
- `auth_sessions`: one row per login/refresh chain. Stores only the SHA-256
  hash of the opaque refresh token, plus family id, device metadata, expiry and
  revocation.

### Access tokens

Short-lived JWTs (15 minutes default) signed HS256 with `sub`, `sid`, `roles`,
`mfa`, `jti`, `iss`, `aud`, `iat`, `exp`. The API validates issuer, audience,
expiry and type. `sid` identifies the session row so revocation takes effect on
the next request.

### Refresh rotation

1. Login creates a session and returns an opaque refresh token (cookie for web,
   body for mobile).
2. Refresh hashes the presented token, finds the session, and checks expiry and
   revocation.
3. On success it revokes the old row (reason `rotated`), creates a new row in
   the same `family_id`, and links `replaced_by_id`.
4. If a token that was already rotated is presented again, the entire family is
   revoked (reason `replay`) and the request fails.

This makes a stolen refresh token single-use and detectable.

### Web vs mobile

| | Web | Native mobile |
| --- | --- | --- |
| Access token | httpOnly cookie | Bearer header, memory only |
| Refresh token | httpOnly cookie, path `/api/v1/auth` | Keychain/Keystore via `expo-secure-store` |
| CSRF | double-submit cookie + Origin check | not applicable |
| Client header | cookie session | `X-Client-Type: mobile` |
| Logout | clears cookies and revokes session | revokes session by `sid`, clears secure storage |

The web never stores tokens in `localStorage` or `sessionStorage`. The native
apps never store the access token on disk; the refresh token is the only
credential at rest and is rotated on launch and on every 401 (see ADR-0003).

### CSRF and origins

`OriginCSRFMiddleware` rejects unsafe requests with an untrusted `Origin`. When
a cookie session is used (no `Authorization` header), it requires
`X-CSRF-Token` to equal the non-httpOnly `clutchd_csrf` cookie. Login,
register, refresh, logout, password reset and the payment webhook are exempt
because they either establish the session or are signature-verified.

### Password reset

`POST /auth/password/forgot` always returns the same message. A random code is
stored only as a SHA-256 hash with expiry and attempt limits. `AUTH_DEBUG_CODES`
is false by default and refused in production. There is no code echo.

### Admin MFA

Admins enrol TOTP (`/auth/mfa/setup`, `/auth/mfa/enable`); the secret is
encrypted at rest with AES-GCM keyed from a domain-separated `JWT_SECRET`.
Admin routes require the `admin` role and an `mfa` claim when
`ADMIN_MFA_REQUIRED=true`. Rotating `JWT_SECRET` invalidates MFA enrolments by
design (documented operational consequence).

### First admin

No seeded accounts exist. Promote deliberately after registering:

```sql
INSERT INTO role_assignments (id, user_id, role, granted_at)
SELECT gen_random_uuid(), id, 'admin', now() FROM users WHERE email = '...';
```

The account must then enrol TOTP before using the admin console. In production,
run this from a controlled migration/ops session, never from the public API.

---

## 6. Provider model

V1 had `mechanics` and `garages` as separate identities (issue A-4). V2 has one
provider abstraction:

```
providers
  owner_user_id, kind (mechanic | virtual_garage | physical_garage)
  display_name, status, verified, available, penalized
  rating, rating_count, base_lat/base_lon, city, phone, upi_id
  ├── provider_members        owner/manager/staff users
  ├── provider_expertise      taxonomy expertise ids
  ├── provider_services       taxonomy service ids + optional base price
  ├── provider_kyc_documents  masked identifiers + object-store key
  ├── virtual_garage_details  storage capacity, access hours, pickup
  └── physical_garage_details bay count, opening hours
```

- `UNIQUE(owner_user_id, kind)` permits one of each kind per account.
- `provider_members` permits staff to operate a provider without sharing
  credentials.
- KYC stores masked identifiers and file keys only — never raw document bytes
  or full government numbers.
- `verified` and `available` are separate: verification is administrative,
  availability is operational.

Discovery (`GET /providers/search`) filters on verified, available, not
penalized, radius and expertise, then ranks deterministically.

### Ranking

`domain/matching.py` preserves V1's weights for behavioural parity:

```
score = rating * 2 - max(distance_km, 0.05) * 0.8 + availability_bonus
```

Ties break by distance then provider id, so results are stable across query
paths. Mechanics and garages use different availability bonuses (0.5 / 0.3) as
in V1.

---

## 7. Booking lifecycle

```
searching ──► assigned ──► en_route ──► in_progress ──► payment_pending ──► completed
    │            │            │             │                 │
    └ cancelled  └ cancelled  └ cancelled   └ cancelled       └ cancelled (admin)
    └ expired
```

The graph and the actors allowed on each edge live in
`domain/booking_state.py`:

- `searching → assigned` is `system` (offer acceptance).
- Providers move `assigned → en_route → in_progress`.
- Providers finalise the invoice (`in_progress → payment_pending`).
- Only payment capture or an admin moves `payment_pending → completed`.
- Customers can cancel while `searching`, `assigned` or `en_route`; providers
  can cancel a committed booking; admin overrides are always audited.
- Terminal states accept no further transitions.

`booking_events` is append-only: every transition, finalisation, cancellation
and admin action records actor, role, from/to status, note and timestamp.

### Dispatch

On booking creation the API scores eligible providers, creates
`booking_offers` with a TTL (15 minutes default) and the score/distance, and
returns the booking. A pending offer carries only the work summary, schedule
and distance: description, street address, exact coordinates and customer
identity stay hidden from every dispatched provider until that provider wins.
Accepting an offer:

1. verifies the caller belongs to the offered provider;
2. locks the booking row, then re-reads and locks the offer row;
3. rejects a booking that is no longer `searching` and a closed or expired
   offer (409);
4. conditionally assigns the provider (`WHERE status = 'searching'`), marks the
   offer accepted (`WHERE status = 'pending'`) and closes competing pending
   offers as declined;
5. writes exactly one `searching → assigned` timeline event.

The booking-first lock order is shared with cancellation and the expiry sweep,
so accept, cancel and expiry serialise on one row and cannot deadlock. The
loser of an accept race re-reads committed state and gets `409 offer_closed`;
it can never overwrite the winner or a cancellation.

`POST /bookings/{id}/redispatch` also takes the booking row lock before
re-reading the status, so it is mutually exclusive with accept, cancel and
expiry. It only dispatches a booking that is still `searching` and, for a
scheduled booking, only before `scheduled_at − TTL`; a later call is rejected
with `409 booking_window_closed` instead of inserting offers that would already
be invisible or expired. Immediate bookings keep the previous behaviour.

`POST /bookings/{id}/finalize` also takes the booking row lock (booking-only,
matching cancellation) *before* it checks `in_progress` or writes any money
column, then re-reads the row with `populate_existing`. Two simultaneous
finalizations therefore serialise: the winner writes the invoice and the
`in_progress → payment_pending` event, while the loser blocks, re-reads
`payment_pending` and gets `409 invalid_status` without overwriting a money
field or adding a second event. Assignment and the owner-only invoicing rule
are re-checked from the locked row because the route authorised against an
earlier read. The transition still calls `has_payable_invoice`, so the lock adds
serialisation only and cannot bypass the invoice invariant.

Expiry is enforced on read (`/offers/mine` filters lapsed offers and
non-searching bookings; accept rejects a lapsed offer with `409 offer_expired`)
and persisted by the `app/jobs/expire_offers.py` sweep. Accept also recomputes
the scheduled cutoff from the current TTL after locking the booking, so a live
offer written under an older, shorter TTL is rejected with
`409 booking_window_closed` at or after `scheduled_at − TTL` instead of
bypassing the current window; immediate bookings keep their offer-only rule. The offer TTL is the
acceptance window: an immediate booking expires at `created_at + TTL`, while a
scheduled booking expires at `scheduled_at − TTL` and needs `2 × TTL` of notice.
A scheduled booking therefore stays `searching` for its whole window even when
zero providers matched or every offer was declined early; it is only closed at
the cutoff. The sweep expires lapsed pending offers and closes searching
bookings with no live offer as `expired` (one `system` event), but never closes a
scheduled booking before its own cutoff. Its candidate query excludes future
scheduled bookings (`scheduled_at > now + TTL`) entirely, in both branches, so
a backlog of future jobs cannot fill the `limit` window and starve an immediate
booking that is genuinely due; when each cutoff arrives the booking and its
offers are handled in one pass. It is idempotent, and it takes a PostgreSQL
session-scoped advisory lease on a connection and runs the whole sweep on that
same connection, so concurrent workers are safe and the lock cannot be held on a
different connection from the one doing the writes. The timer at
`infra/systemd/clutchd-expire-offers.timer` is configured to run every minute,
but it is a repository asset: it is not deployed or observed running, it only
takes effect once deployed and enabled (enabling `clutchd.target` starts the
timer it `Wants`), and its `Persistent=true` does not replay `OnUnitActiveSec`
ticks. The Compose `expire-offers` worker (recurring), the one-shot module and
the audited `POST /admin/offers/sweep` all run the same function. No customer
notification is sent yet.

### Pricing and cancellation

`domain/pricing.py` builds a `Quote` from provider-entered labour only:

```
service + convenience + cancellation + distance = subtotal
GST 18% of subtotal
total = subtotal + GST
```

- Distance: ₹1/km day, ₹2/km 20:00–06:00 IST, rounded to 10 m and paise.
- Convenience: ₹40.
- Cancellation: ₹30 **only** for a customer cancellation after a provider was
  assigned and inside the 2-hour window. Provider/system/admin cancellations
  are free.
- GST: 18% (`1800` basis points), `ROUND_HALF_UP`.

The booking stores the whole breakdown and the policy values used, so the
invoice is reproducible even if defaults change later.

---

## 8. Payments

`Payment` rows belong to a booking and copy `amount_paise` from the booking
server-side. Methods: `upi`, `card`, `cash`, `qr` (subject to gateway config).

- **Intent** (`POST /payments/bookings/{id}`): idempotent via
  `Idempotency-Key`, computes the amount, creates a gateway order when
  `PAYMENT_GATEWAY=razorpay`, otherwise returns a fake test intent.
- **Capture** (fake only): disabled unless the gateway is `fake`; marks the
  payment captured and completes the booking as `system`.
- **Razorpay webhook**: verifies the signature against the raw body, re-reads
  the payment, compares the paid amount, then captures and completes.
- **Cash**: only a member/owner of the assigned provider can confirm; the
  customer cannot.
- **QR**: a UPI intent; only an admin or a signed gateway callback can confirm.

A QR code or “paid” flag is never set by a timer or by the customer. Production
refuses `PAYMENT_GATEWAY=fake`.

---

## 9. Web application

- Next.js App Router, React 19, TypeScript, Tailwind 4.
- Client components for authenticated pages; the browser talks to the API with
  `credentials: "include"` and the CSRF header.
- `src/lib/api.ts` retries once on 401 by calling `/auth/refresh`, then clears
  the session and redirects to `/login` if refresh fails.
- `src/lib/session.tsx` restores identity from `/me`, never from storage.
- `src/lib/i18n.tsx` provides English/Tamil dictionaries keyed by typed English
  keys; the choice is stored in a cookie and applied server-side.
- Query parameters are read with `window.location.search` inside effects to
  avoid Suspense/static-render friction.
- Pages: landing, login, register, dashboard, garage, book, bookings, booking
  detail, provider console, admin console.

The visual language (paper/ink, terracotta, teal) is new; no V1 layout was
copied.

### Native mobile applications

Two separate Expo SDK 58 / React Native 0.88 apps (New Architecture) share the
same FastAPI backend and `packages/contracts` / `packages/domain` types:

- `apps/mobile-customer` — welcome, login/register, session restore, tab shell
  (home, bookings, vehicles, account), add-vehicle with plate validation,
  language toggle, contextual push opt-in.
- `apps/mobile-provider` — welcome/login/register, capability selection
  (Virtual Garage first), dashboard with availability and KYC summary, offer
  accept/decline, job state actions, KYC identifier submission, account.

Shared code lives in `packages/mobile-core`:

- `api/` — typed `ApiClient`, PII-safe `MobileApiError`, one refresh-and-retry.
- `session/` — `SessionController` (single-flight rotation, replay sign-out) and
  the SecureStore adapter.
- `i18n/`, `theme/`, `ui/` — typed dictionaries, design tokens, and primitives
  (`AppText`, `Button`, `TextField`, `Screen`, `Card`, `Badge`, `StateView`,
  `ListRow`).
- `hooks/` — `useApiResource` and `useAsyncAction` with explicit refetch.
- `format/` — paise, date, distance, reference and initials helpers.

Navigation is file-based (Expo Router) with protected route groups. Native
projects are generated with `expo prebuild` and are not committed. Business
rules (pricing, dispatch, status transitions, authorization) remain entirely
server-side; the apps mirror the state machine and never decide it. Decisions
are recorded in `docs/decisions/ADR-0001` … `ADR-0006` and the delivery plan is
`docs/MOBILE-PRODUCTION-ROADMAP.md`.

---

## 10. Security controls

| Control | Implementation |
| --- | --- |
| Password hashing | Argon2id via `pwdlib`, server-side policy |
| Access tokens | Short-lived JWT, iss/aud/type/expiry validation |
| Refresh tokens | Opaque, SHA-256 at rest, rotation + family revocation |
| Web session | httpOnly, SameSite=Lax cookies; Secure in production |
| CSRF | Origin allow-list + double-submit header/cookie |
| Rate limiting | slowapi per-route on auth and write-heavy endpoints |
| Body size | `Content-Length` and streamed byte counting |
| Headers | nosniff, DENY framing, referrer policy, permissions policy, HSTS in prod, no-store on API |
| Uploads | size-limited, extension/content checks, no raw bytes in DB |
| Admin | role + MFA claim, audited actions |
| Secrets | env only, placeholder examples, secret scan in CI |
| Logging | request id, no tokens/passwords/headers dumped |

SQL injection is avoided through SQLAlchemy expressions; the only raw SQL is
parameter-free DDL in migrations.

---

## 11. Configuration

`app/core/config.py` validates at boot:

- `JWT_SECRET` minimum length and placeholder rejection; 48+ characters in
  production.
- Production refuses `PAYMENT_GATEWAY=fake` and `AUTH_DEBUG_CODES=true`.
- Razorpay selection requires key id, secret and webhook secret.
- CORS origins are an explicit list; localhost is a development-only addition.

See `.env.example` for every variable with placeholders.

---

## 12. Observability and operations

- Structured-ish logs with `request_id`, method, path, status, duration;
  exceptions logged with the same id.
- `/health` (liveness) and `/health/ready` (database check).
- `/api/v1/admin/stats` for counts; `/api/v1/admin/audit` for the audit trail.
- Alembic is the only schema authority; applied migrations are immutable.
- `scripts/scan-secrets.sh` is run locally and in CI.
- Docker Compose healthchecks gate the web on API readiness; Caddy terminates
  TLS.

---

## 13. Known limitations

1. WebSocket fan-out is single-process.
2. No email/SMS provider yet; reset delivery is a stub.
3. No push notification delivery worker; device tokens are stored only.
4. No payout/settlement ledger.
5. Offer expiry is persisted by the `expire_offers` sweep (systemd timer /
   Compose oneshot / audited admin trigger); it does not notify the customer,
   and its units are in the repo, not confirmed deployed.
6. Search is distance/expertise based; no ranking by conversion or recency.
7. Google OAuth is not implemented.
8. Media storage is a local directory; object storage is a deployment task.
9. Native apps have no maps, payment checkout, account deletion or background
   location yet; those are Customer milestones in the mobile roadmap.
10. Native Android/iOS binaries must be produced on a provisioned builder; the
    review host has no Android SDK or macOS toolchain.

These are deliberate boundaries, recorded so they cannot be mistaken for
finished features.
