# ClutchD 2.0 — Pre-Push Architecture and Security Review

| Field | Value |
|---|---|
| Review date | 2026-11-30 |
| Reviewed commit | `b423cf1e3ac00a1ffa3e42bd8212f8c0ee54ef9f` (`b423cf1`) |
| Branch | `main` |
| Remote | `https://github.com/am-devanand/ClutchD-2.0.git` |
| Review type | Read-only architecture, product, security, database and test review |
| Changes applied | None to source, config, tests, migrations or Git history |
| Report file | This file only (`docs/PRE-PUSH-REVIEW.md`) |

> **Historical record — do not rewrite.**
> This review describes `b423cf1` (2026-11-30) and is kept unchanged as an
> audit trail. Several findings have since been fixed on `main` and in the
> Stage A deployment-safety work. Where that has happened, a dated
> **Resolved** note is appended under the original text; the original finding,
> its severity and its wording are left intact on purpose.

## Verdict

The foundation is a coherent, well-structured monorepo with a real FastAPI
modular monolith, a working booking → offer → status → invoice → payment →
review flow, and materially better security defaults than V1. It is **not yet
safe to push as a production-launch baseline** without addressing the
Critical and Major items below.

The three launch-blocking findings are:

1. **Concurrent offer acceptance is racy** and can assign two providers to one
   booking.
2. **Virtual Garage and Physical Garage are data-model labels, not distinct
   operational provider types.** Registration, service areas, availability,
   profiles and operations are still effectively generic.
3. **Payment capture is not tied tightly enough to the booking**; a booking can
   have multiple intents and more than one can be captured, and cancellation
   can change the amount after an intent exists.

A further set of Major issues affects refresh-token rotation, admin MFA
enforcement, production cookie enforcement, proxy-aware rate limiting,
scheduled bookings, provider-member permissions, PostGIS usage and contract
drift.

---

## 1. Architecture Verification

### 1.1 Agreed architecture vs implementation

| Requirement | Status | Evidence | Notes / deviations |
|---|---|---|---|
| One monorepo | **Met** | Root `package.json` workspaces `apps/web`, `packages/*`; `apps/api` is a Python project in the same tree; `infra/`, `scripts/`, `docs/`, `.github/` | `apps/api` is intentionally outside npm workspaces. Acceptable. |
| One Next.js frontend | **Met** | `apps/web` (Next.js `16.2.3`, React `19.2.4`, Tailwind 4) | One app, 11 built routes. |
| One FastAPI modular monolith | **Met** | `apps/api/app/main.py`; routers in `app/api/v1/`; services in `app/services/`; domain rules in `app/domain/`; models in `app/models/` | Clear router → service → domain → model layering. |
| PostgreSQL + PostGIS | **Partial** | `infra/docker-compose.yml` uses `postgis/postgis:16-3.4`; `apps/api/migrations/versions/0001_initial.py` creates the extension and two GiST indexes | PostGIS is installed and indexed, but **application queries do not use it**. Discovery loads up to 200 rows and computes haversine in Python (`apps/api/app/services/providers.py`). |
| Redis and Celery where required | **Partial** | Redis is used by slowapi (`apps/api/app/core/limiter.py`) and configured in Compose | **No Celery, worker, beat, scheduler or outbox publisher exists.** `outbox_events` is declared but never written to or consumed except one booking-completed insert. |
| Capacitor mobile integration planned without duplication | **Partial** | `apps/mobile/README.md` documents intended constraints; `packages/contracts` and Bearer flow exist | No Capacitor shell, config, Android/iOS project or mobile build. Reservation only, correctly scoped. |
| Shared API contracts and validation | **Partial** | `packages/contracts/src/index.ts` is imported by the web app; API validates with Pydantic in `apps/api/app/schemas/__init__.py` | Contracts are **hand-written types only**. No OpenAPI generation, no runtime validation and no automated drift check. |
| Clear module boundaries | **Met** | `app/api`, `app/services`, `app/domain`, `app/models`, `app/schemas`, `app/core`, `app/ws` | A few boundary leaks exist (e.g. `app/services/bookings.py` imports `app.api.deps.owned_provider`), but overall boundaries are readable. |

### 1.2 Architecture deviations and risks

- **No background execution layer.** Dispatch is synchronous on booking
  creation (`create_booking` → `dispatch_offers`). There is no worker to expire
  offers, expire unaccepted bookings, publish outbox events, send notifications
  or settle payouts.
- **PostGIS is ornamental at runtime.** The migration creates functional GiST
  indexes on `providers` and `bookings`, but no query uses `ST_DWithin`,
  `ST_Distance` or the indexes. The 200-row cap in `search_providers` is an
  implicit scale ceiling.
- **Contracts do not validate.** `packages/contracts` has no schema library, no
  generated client and no test that compares it to FastAPI's OpenAPI document.
- **Mobile is not implemented.** It is a documented plan, not a second app, so
  there is no duplication yet.
- **`apps/api` is not an npm workspace.** This is sensible, but CI therefore has
  two separate toolchains and two dependency graphs to keep aligned.

---

## 2. Product Requirements Verification

### 2.1 Persona coverage

| Persona | Status | What exists | Gaps |
|---|---|---|---|
| Customer | **Met for the core flow** | Register/login, vehicle CRUD, plate validation, booking, offers, tracking WebSocket, cancellation, payment, review, notifications, sessions | No saved addresses, no provider-type choice at booking, no reschedule, no refunds, no support/dispute flow. |
| Mechanic | **Met for the core flow** | `kind="mechanic"`, provider onboarding, expertise/services, KYC, verification, availability toggle, offers, accept/decline, en-route/in-progress, invoice, cash/QR confirmation | No member management UI, no earnings/payout view, no job history filters, no leave/schedule calendar. |
| Virtual Garage (VG) | **Partial / not satisfied as a distinct type** | `kind="virtual_garage"`; `virtual_garage_details` table (`storage_capacity`, `access_hours`, `pickup_available`); creation form sends these fields; taxonomy label exists | No distinct registration flow, no service-area model, no capacity enforcement, no custody/check-in/check-out, no storage lifecycle, no pickup workflow, no VG-specific availability, no detail read/update API, no VG-specific UI beyond creation. |
| Physical Garage | **Partial / not satisfied as a distinct type** | `kind="physical_garage"`; `physical_garage_details` table (`bay_count`, `opening_hours`); creation form sends these fields | No bay scheduling, no drop-off/check-in, no opening-hours enforcement, no service-area model, no detail read/update API, no garage-specific operations or UI. |
| Admin | **Partial** | `apps/api/app/api/v1/admin.py`: stats, provider list, KYC queue/review, verify/unverify, booking list, role grant/revoke, audit log; web `apps/web/src/app/admin/page.tsx` | `pending_kyc` is hardcoded to `0`; no admin booking action UI; audit `ip_address` is always `None`; admin transitions are not written to `audit_logs`; no MFA recovery. |

### 2.2 Are VG and Physical Garage genuinely distinct provider types?

**Data model: yes, partially.** The unified `providers` table is correct for the
“one account can own several provider profiles” requirement, and the two
type-specific tables exist (`apps/api/app/models/provider.py`). `ProviderIn`
accepts type-specific fields and `create_provider` writes the correct detail
row.

**Registration: no meaningful difference.** Both types use the same
`POST /api/v1/providers` payload and the same KYC document types
(`aadhaar`, `driving_licence`, `gst`, `shop_licence`, `other`). A VG is not asked
for storage capacity/access rules as part of a dedicated VG onboarding path; the
fields are optional and can be omitted. A physical garage is not asked for bay
capacity/opening hours as a required onboarding step either.

**Service areas: not modelled per provider.** All providers share one global
`search_radius_km` (`apps/api/app/core/config.py`) and one base lat/lon.
There is no polygon, pincode list, per-provider radius or city-level service
area. A VG and a physical garage therefore cannot express different coverage.

**Profiles: not exposed or editable.** `ProviderOut` omits
`storage_capacity`, `access_hours`, `pickup_available`, `bay_count` and
`opening_hours`; `ProviderUpdate` does not accept them. The web provider page
can send them **only at creation** and cannot display or edit them afterwards.
`provider_payload` in `apps/api/app/services/providers.py` does not include them.

**Availability: generic boolean only.** `providers.available` is a single
boolean. There is no capacity-aware availability, no bay calendar, no access-hour
window, no pickup slot model and no per-type scheduling.

**Operations: generic booking lifecycle.** A VG or physical garage accepts the
same `searching → assigned → en_route → in_progress → payment_pending →
completed` flow as a mobile mechanic. There is no custody event, no vehicle
check-in/check-out, no storage duration, no bay assignment, no drop-off handoff
and no pickup handoff. A VG cannot enforce `storage_capacity`; a physical garage
cannot enforce `bay_count` or `opening_hours`.

**Matching: not type-aware.** `dispatch_offers` calls `search_providers` without
a `kind`, so mechanics, VGs and physical garages compete for the same booking.
The public search endpoint accepts `kind`, but the booking flow does not let the
customer choose a provider type, and dispatch does not use it.

**Conclusion:** the schema is a reasonable foundation, but the product
requirement “VG and Physical Garage are distinct provider types with appropriate
differences in registration, service areas, profiles, availability and
operations” is **not met**. Treating them as generic garages would not satisfy
the requirement.

---

## 3. Security Findings

Every feature below was inspected in source. “Strength” describes what the code
actually does; “gap” describes what is missing or fragile.

### 3.1 Authentication and account security

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Password hashing | `apps/api/app/core/security.py` | `pwdlib.PasswordHash.recommended()` (Argon2id); `hash_password` / `verify_password`; verification failures return `False` | **Strength.** Modern hashing, no plaintext storage. |
| Registration | `apps/api/app/services/auth.py`, `apps/api/app/api/v1/auth.py` | Normalises email, enforces server-side password policy, rejects duplicate email with `409`, issues a session immediately | **Strength.** Password policy is server-side and mirrored in the web form. |
| Login | `apps/api/app/services/auth.py` | Generic `invalid_credentials` for unknown email and wrong password; `_DUMMY_HASH` keeps timing similar for unknown emails; inactive account gets `403` | **Strength.** Good anti-enumeration and timing hygiene. |
| Access tokens | `apps/api/app/core/security.py` | HS256 JWT with `sub`, `sid`, `roles`, `mfa`, `iss`, `aud`, `iat`, `exp`, `jti`, `type="access"`; 15-minute default; `decode_access_token` requires `exp/sub/sid/iat`, verifies issuer/audience and `type` | **Strength.** Short-lived, session-bound tokens. |
| Session validation | `apps/api/app/api/deps.py`, `apps/api/app/services/auth.py` | `get_auth` decodes the token, loads `AuthSession` by `sid`, rejects revoked/expired sessions, loads the user and checks `is_active` | **Strength.** Revocation is immediate because every request checks the session row. |
| Refresh tokens | `apps/api/app/services/auth.py`, `apps/api/app/core/security.py` | Opaque `token_urlsafe(48)`; only SHA-256 hash stored; rotation revokes the old row, creates a replacement in the same `family_id`; replay of a revoked token calls `_revoke_family` and commits before raising | **Strength in design; race gap.** Replay detection is correct, but there is **no row lock** on the token row, so two concurrent refreshes can both rotate successfully. |
| Cookies | `apps/api/app/api/v1/auth.py` | Access cookie `HttpOnly`, `path=/`; refresh cookie `HttpOnly`, `path=/api/v1/auth`; CSRF cookie deliberately not `HttpOnly`; `SameSite=Lax` by default, `SameSite=None` when `COOKIE_CROSS_SITE=true`; `Secure` from `COOKIE_SECURE` | **Partial.** Flags are correct when configured. Production only logs a warning if `COOKIE_SECURE=false` (`apps/api/app/main.py`); it does not fail startup. No `__Host-` prefix. <br>**Resolved 2026-12-15 (Stage A):** production now refuses to boot, and `COOKIE_CROSS_SITE` requires `COOKIE_SECURE`; see M-03. |
| Logout | `apps/api/app/api/v1/auth.py` | Revokes the current session and the cookie's refresh session, clears all three cookies | **Strength.** |
| Password reset | `apps/api/app/services/auth.py`, `apps/api/app/api/v1/auth.py` | 6-digit code, SHA-256 hash with domain prefix, 15-minute expiry, max 5 attempts, single use, revokes all sessions on success; forgot/reset limited to 5/minute; generic `sent: true` response | **Strength in token handling.** No email/SMS delivery provider exists; codes are only usable through `AUTH_DEBUG_CODES` in non-production. Account lockout after 5 attempts is per token row, not per account. |
| MFA (TOTP) | `apps/api/app/services/auth.py`, `apps/api/app/core/security.py` | `pyotp` TOTP; secret encrypted with AES-GCM using a key derived from `JWT_SECRET`; setup returns secret + `otpauth://` URI; enable verifies a code and sets `mfa_enabled` | **Strength.** Secrets are encrypted at rest and never logged. **Gaps:** no recovery codes, no disable/re-enrol endpoint, no rate limit on `/auth/mfa/enable`, and rotating `JWT_SECRET` invalidates all MFA enrolments (documented but operationally sharp). |
| Admin MFA gate | `apps/api/app/api/deps.py` | `require_roles("admin")` checks `settings.admin_mfa_required` and `auth.user.mfa_enabled` | **Gap.** It checks the **persistent user flag**, not the JWT `mfa` claim (`auth.mfa`). An access token issued before MFA was enabled can still pass the admin gate until it expires. The token claim is carried but unused. |

### 3.2 Authorization and admin controls

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Role dependency | `apps/api/app/api/deps.py` | `require_roles(*roles)` intersects required roles with `auth.roles`; admin additionally requires MFA | **Strength** apart from the claim gap above. |
| Provider ownership | `apps/api/app/api/deps.py` | `owned_provider` allows the owner or, by default, a `ProviderMember`; unrelated users get `404` to avoid existence leaks | **Strength.** Used by provider update/KYC. |
| Booking party authorization | `apps/api/app/api/v1/bookings.py` | `_authorize_party` allows admin, customer, or a provider owner/member; `actor_for` maps the caller to `customer`/`provider`/`admin` | **Strength** with the finalize exception below. |
| Booking transition permissions | `apps/api/app/domain/booking_state.py` | Explicit graph of `current → target → allowed actors`; customer cannot set `completed`; `payment_pending → completed` is `system`/`admin` only | **Strength.** This is a real improvement over V1. |
| Finalize authorization | `apps/api/app/api/v1/bookings.py` | Requires `provider.owner_user_id == auth.user_id` | **Gap.** A `ProviderMember` can accept and advance a job but cannot finalize the invoice. This is inconsistent with `owned_provider(allow_member=True)` and with cash confirmation, which allows members. |
| Admin router | `apps/api/app/api/v1/admin.py` | Router-level `dependencies=[Depends(require_roles("admin"))]`; KYC review, verification, roles, audit | **Strength.** Role revocation prevents self-lockout. |
| Admin audit | `apps/api/app/api/v1/admin.py` | `_audit` writes `AuditLog` for verify/unverify, KYC review and role changes | **Partial.** `ip_address` is always `None`; booking status changes by an admin are written to `booking_events`, not `audit_logs`, even though `booking_state.requires_audit` exists and is unused. |
| WebSocket auth | `apps/api/app/api/v1/ws.py` | Token from `Sec-WebSocket-Protocol: bearer,<jwt>` or the access cookie; validates JWT, active session, and booking party before `accept` | **Strength.** Avoids query-string tokens. |
| Device tokens | `apps/api/app/api/v1/me.py` | Tokens are bound to the authenticated user; delete checks ownership | **Strength**, but the upsert is racy (see §4). |

### 3.3 CSRF, origin and browser protections

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Origin validation | `apps/api/app/core/middleware.py` | `OriginCSRFMiddleware` rejects unsafe requests with an untrusted `Origin`; allows configured origins plus localhost when `ALLOW_LOCALHOST_ORIGINS=true` | **Strength**, but localhost is allowed by default even in production unless explicitly disabled. |
| Double-submit CSRF | `apps/api/app/core/middleware.py`, `apps/web/src/lib/api.ts` | For cookie-authenticated unsafe requests without a Bearer header, `X-CSRF-Token` must equal the non-HttpOnly `clutchd_csrf` cookie; the web client reads the cookie and sets the header | **Strength.** Bearer/mobile clients are correctly exempt. |
| CSRF exemptions | `apps/api/app/core/middleware.py` | Exempts login, register, refresh, logout, password forgot/reset and payment webhook | **Partial.** Refresh/logout/login/register are exempt. With `SameSite=None` (Capacitor/cross-site cookie mode), these endpoints are reachable cross-site. Refresh returns new cookies but cannot be read cross-origin; login CSRF (logging a victim into the attacker's account) remains possible. Keep `SameSite=Lax` for the web. |
| Security headers | `apps/api/app/core/middleware.py`, `infra/Caddyfile` | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `CORP: same-site`, HSTS in production; Caddy adds HSTS/nosniff/referrer | **Partial.** **No Content-Security-Policy** on the API or the Next.js app. Add one for the web origin. |
| CORS | `apps/api/app/main.py` | Explicit origins, `allow_credentials=True`, limited methods/headers | **Strength**, provided production overrides the localhost defaults. |
| Body size limit | `apps/api/app/core/middleware.py` | `RequestSizeLimitMiddleware` rejects `Content-Length` over `MAX_UPLOAD_MB` and counts chunked bodies, raising `413` | **Strength.** Applies globally, not just uploads. |

### 3.4 Rate limiting

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Login/register/write limits | `apps/api/app/core/limiter.py`, `apps/api/app/api/v1/auth.py`, endpoint decorators | slowapi with Redis storage if `REDIS_URL` is set; `get_remote_address` key; login `10/minute`, register `5/minute`, refresh `60/minute`, forgot/reset `5/minute`, webhook `120/minute`, fake capture `10/minute` | **Partial.** With `REDIS_URL=memory://` (the default) limits are per-process. `infra/docker-compose.yml` runs `uvicorn --workers 2` and does **not** pass `--proxy-headers`/`--forwarded-allow-ips`, even though `apps/api/app/api/deps.py` claims it does. Behind Caddy, `request.client.host` is likely the Caddy container IP, so all clients share one bucket and one abuser can exhaust a limit for everyone. <br>**Resolved 2026-12-15 (Stage A):** Compose now passes `--proxy-headers` and pins `FORWARDED_ALLOW_IPS` to Caddy's fixed address; see M-04. |

### 3.5 File uploads

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| KYC “upload” | `apps/api/app/api/v1/providers.py`, `apps/api/app/schemas/__init__.py` | Accepts `document_type`, `identifier_masked`, `file_key` metadata; stores only the string | **Gap.** There is no multipart upload endpoint, no MIME/size validation, no object-store integration, no ownership binding of `file_key`, and no download authorization. `UPLOAD_DIR`, `MAX_UPLOAD_MB` and `rate_limit_upload` are configured but unused. An arbitrary `file_key` is accepted. |
| Global size limit | `apps/api/app/core/middleware.py` | Rejects bodies larger than `MAX_UPLOAD_MB` | **Strength**, but it is not a substitute for content validation. |

### 3.6 Payments and webhooks

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Amount authority | `apps/api/app/services/payments.py` | `create_intent` copies `booking.total_paise`; client supplies no amount; requires `booking.status == "payment_pending"` and customer identity | **Strength.** Server-owned amounts. |
| Razorpay order creation | `apps/api/app/services/payments.py` | Server-to-server `POST /v1/orders` with HTTP Basic key/secret, amount, currency, receipt and booking notes | **Strength.** Keys come from settings, never the client. |
| Capture | `apps/api/app/services/payments.py` | Idempotent if already `captured`; validates optional `amount_paise`; transitions booking to `completed` only from `payment_pending`; writes an outbox event | **Partial.** Does not re-read/lock the booking, does not verify `amount == booking.total_paise`, and does not reject capture when another payment is already captured. |
| Cash | `apps/api/app/services/payments.py`, `apps/api/app/api/v1/payments.py` | Only the assigned provider owner/member can confirm; only `method="cash"` | **Partial.** Does not require the booking to still be `payment_pending`; cash could be marked captured after cancellation. |
| QR/UPI | `apps/api/app/services/payments.py` | Generates a UPI URI from the provider's `upi_id`; customer “I paid” is insufficient; admin confirmation or gateway webhook required | **Strength** relative to V1. `upi_id` is self-declared and unverified, so provider impersonation/fraud is possible. |
| Webhook signature | `apps/api/app/services/payments.py`, `apps/api/app/api/v1/payments.py` | HMAC-SHA256 over the raw body with `RAZORPAY_WEBHOOK_SECRET`; `hmac.compare_digest`; rejects missing/invalid signature | **Strength.** Raw body is used correctly. |
| Webhook idempotency | `apps/api/app/services/payments.py` | `capture` returns early if the payment is already `captured`; amount mismatch marks `failed` | **Partial.** No unique event-id table; unknown orders return `200` silently, so a transiently missing payment is not retried. `gateway_order_id` is not unique, and lookup uses `scalar_one_or_none`, which raises `MultipleResultsFound` if duplicate order rows exist. |
| Refunds/payouts | — | Not implemented | **Missing.** Documented as a next phase; fine for foundation, but must be explicit before real money. |

### 3.7 Secret management and logging

| Feature | Implementation | How it works | Assessment |
|---|---|---|---|
| Secrets from environment | `apps/api/app/core/config.py` | Pydantic settings; `JWT_SECRET` required and minimum 32 chars; rejects placeholder markers; production requires 48+ chars; Razorpay keys required if gateway is `razorpay`; production rejects `PAYMENT_GATEWAY=fake` and `AUTH_DEBUG_CODES=true` | **Strength.** No credential defaults in source. |
| Example env | `.env.example` | Placeholders only; comments instruct generation | **Strength.** |
| Secret scan | `scripts/scan-secrets.sh` | Scans for live keys/private keys/DB URLs; prints file:line only; checks tracked forbidden files | **Strength.** Passed. |
| Logging | `apps/api/app/core/logging.py`, `apps/api/app/core/middleware.py` | JSON logs with request id/method/path/status/duration; no bodies, tokens or query strings; uvicorn access log disabled | **Strength.** Exception logging includes stack traces, which can contain SQL parameter values in some driver errors; review before production. |
| MFA secret storage | `apps/api/app/core/security.py` | AES-GCM, random nonce, key derived from `JWT_SECRET` with domain separation | **Strength** with the key-rotation caveat. |
| Debug reset codes | `apps/api/app/core/config.py`, `apps/api/app/api/v1/auth.py` | Only returned when `AUTH_DEBUG_CODES=true`; forbidden in production | **Strength.** |

### 3.8 Security summary

Strong: Argon2id, generic login errors, short-lived session-bound JWTs, hashed
rotating refresh tokens with family revocation, encrypted TOTP secrets, raw-body
HMAC webhook verification, server-owned payment amounts, explicit CSRF,
cookie flags, security headers, secret scanning and structured logging.

Weak: concurrency races in refresh rotation and offer acceptance, admin MFA
claim mismatch, production `COOKIE_SECURE` not enforced, proxy-unaware rate
limiting, missing upload validation, no CSP, permissive localhost origin default,
and no MFA recovery path.

---

## 4. Database and Business Logic Findings

### 4.1 Models and relationships

`apps/api/app/models/` defines 21 tables:

- Identity: `users`, `role_assignments`, `auth_sessions`,
  `password_reset_tokens`.
- Providers: `providers`, `provider_members`, `provider_expertise`,
  `provider_services`, `provider_kyc_documents`, `virtual_garage_details`,
  `physical_garage_details`.
- Customer assets: `vehicles`.
- Bookings: `bookings`, `booking_offers`, `booking_events`.
- Commerce: `payments`, `reviews`.
- Platform: `notifications`, `device_tokens`, `audit_logs`, `outbox_events`.

The unified `providers` table with `UniqueConstraint(owner_user_id, kind)` is a
sound way to let one account own a mechanic profile, a VG and a physical garage
without duplicating marketplace columns. `provider_members` provides a real
membership path. `booking_events` is an append-only timeline. `payments` has a
unique `idempotency_key`.

Weaknesses:

- `Provider` has no ORM relationship to `VirtualGarageDetails` or
  `PhysicalGarageDetails`, so the detail data cannot be serialized without a
  separate query. This is why `ProviderOut` omits it.
- `ProviderMember` has no role constraint (`member_role` is a free string) and no
  invitation/acceptance flow.
- `RoleAssignment.role` and `Provider.kind` are free strings at the DB level;
  taxonomy validation exists only in application code.
- No `CHECK` constraints for booking/payment/offer statuses, rating range,
  non-negative money or capacity.
- `AuthSession.replaced_by_id` is a plain UUID, not a self-FK; the chain cannot
  be traversed with referential integrity.
- `virtual_garage_details.storage_capacity` and
  `physical_garage_details.bay_count` are not enforced anywhere.

### 4.2 Migration completeness

- A single migration exists:
  `apps/api/migrations/versions/0001_initial.py` (revision `0001_initial`).
- `alembic upgrade head` succeeds against a fresh SQLite database.
- `alembic check` reports **“No new upgrade operations detected”** against
  SQLite, so there is no model/migration column drift detectable by Alembic's
  default comparison.
- The migration creates the PostGIS extension and two functional GiST indexes
  only on PostgreSQL (`ix_providers_geog`, `ix_bookings_geog`).
- There is **no CI job that runs the migration against PostgreSQL/PostGIS**, so
  the PostGIS DDL path is unverified in CI. Local Compose uses the correct
  `postgis/postgis` image.
- There are no server defaults in the migration; defaults are Python-side ORM
  defaults. Direct SQL inserts must supply every non-null column.
- SQLite tests do **not** enable `PRAGMA foreign_keys=ON`; no `event.listens_for`
  or `PRAGMA` setup exists in `apps/api/app/db/session.py` or
  `apps/api/tests/conftest.py`. FK violations that PostgreSQL would reject can
  pass the test suite.

### 4.3 Money handling

Money is consistently integer paise:

- Models: `bookings.*_paise`, `payments.amount_paise`,
  `provider_services.base_price_paise` are `Integer`.
- Schemas: `FinalizeIn.service_paise`, `PaymentIntentOut.amount_paise`,
  `QuoteOut.*_paise` are integers.
- Domain: `apps/api/app/domain/money.py` and
  `apps/api/app/domain/pricing.py` use `Decimal` / integer arithmetic, GST basis
  points and `ROUND_HALF_UP`.
- Web: `formatMoney` rejects non-integer paise.

No float money was found. Distances and ratings are floats by design.

Gaps: no DB-level non-negative checks; `service_paise` is capped only by the
Pydantic schema; providers can enter any amount up to the cap, which is a
product policy question, not a bug.

### 4.4 Booking transitions and actor permissions

Implemented in `apps/api/app/domain/booking_state.py`:

```
searching     -> assigned (system), cancelled (customer/admin), expired (system/admin)
assigned      -> en_route (provider), cancelled (customer/provider/admin)
en_route      -> in_progress (provider), cancelled (customer/provider/admin)
in_progress   -> payment_pending (provider), cancelled (provider/admin)
payment_pending -> completed (system/admin), cancelled (admin)
completed/cancelled/expired -> terminal
```

The graph is validated against `packages/domain/taxonomy.json` at import, so the
taxonomy and state machine cannot silently diverge. Customer self-completion is
blocked. This is a genuine V1 fix.

Gaps:

- `accept_offer` does not call `transition`; it sets `booking.status` directly
  and hardcodes `_event(..., from_status="searching")`. If the booking was not
  actually `searching`, the event is misleading.
- `booking_state.requires_audit` is never used. Admin overrides appear in
  `booking_events` but not in `audit_logs`.
- The finalize endpoint is owner-only, while accept/status/cash allow members.
- Admin can move `payment_pending → completed` via the generic status endpoint;
  that is allowed by the graph but bypasses payment capture, so an admin can
  complete an unpaid booking. This is an intentional support override but must
  be audited and ideally require a reason.

### 4.5 Concurrent provider acceptance — Critical race

`apps/api/app/services/bookings.py::accept_offer`:

1. Loads the offer with `db.get` (no lock).
2. Loads the booking with `db.get` (no lock).
3. Checks `offer.status == "pending"` and expiry.
4. Checks `booking_state.assert_transition(booking.status, "assigned", "system")`.
5. Sets `booking.status = "assigned"`, `booking.provider_id = provider.id`,
   `offer.status = "accepted"`.
6. Declines all other pending offers.

There is **no `SELECT ... FOR UPDATE`**, no conditional `UPDATE ... WHERE
status = 'searching'` and no unique constraint that prevents two providers from
being assigned. Two providers accepting different offers for the same booking
concurrently can both pass step 4, both commit, and the last commit wins. The
loser still has an `accepted` offer and a `booking_events` row claiming
assignment, and the customer/provider notifications can disagree with the final
row. Two providers may physically dispatch to the same customer.

The same pattern affects two simultaneous accepts of the *same* offer: both can
pass the `offer.status == "pending"` check.

Fix direction (report only): lock the booking row first (`SELECT ... FOR
UPDATE`), then re-check offer status; or use an atomic conditional update on
`bookings` (`WHERE id = :id AND status = 'searching'`) and check `rowcount`;
then mark the offer accepted and close the others. Add a regression test with
two concurrent sessions.

### 4.6 Payment transaction consistency

- `create_intent` requires `payment_pending`, customer identity and positive
  total. Good.
- **Multiple intents are allowed.** Without an `Idempotency-Key`, every call
  creates a new `Payment` row and (for Razorpay) a new gateway order. There is
  no unique constraint on `(booking_id, status)` or “one active payment per
  booking”.
- **Double capture is possible.** `capture` only checks the payment's own
  status. If payment A captures and completes the booking, payment B (created
  earlier for the same booking) can still be captured afterwards; it will be
  marked `captured` while the booking is already `completed`. No refund or
  reconciliation is triggered.
- **Capture does not re-check `booking.total_paise`.** It compares the gateway
  amount to `payment.amount_paise`, not to the current booking total. If an admin
  cancels a `payment_pending` booking, `cancel_booking` rewrites the booking
  total (cancellation fee + GST); an existing intent keeps the old amount and can
  still be captured.
- **Cash confirmation does not check booking status.** A provider can confirm
  cash for a cancelled booking; `capture` marks the payment captured and does not
  transition the booking.
- `gateway_order_id` is indexed but **not unique**; the webhook uses
  `scalar_one_or_none`, which raises `MultipleResultsFound` if duplicate order
  rows exist.
- Webhook replay is mostly idempotent through `capture`'s early return, but there
  is no `webhook_events` table keyed by gateway event id.
- `capture` transitions the booking with actor `"system"` and writes an outbox
  event, but the outbox is never published.
- Refunds, partial captures, payouts and settlement are absent.

### 4.7 Provider matching and location

`apps/api/app/services/providers.py::search_providers`:

- Filters `verified=True`, `available=True`, `penalized=False`,
  `status="verified"`.
- Optionally filters `kind`.
- Fetches at most **200** providers (`query.limit(200)`).
- Loads expertise/services via `selectin`.
- Builds `Candidate` objects and calls `rank_candidates` in
  `apps/api/app/domain/matching.py`, which uses haversine and a global
  `search_radius_km`.

Consequences:

- PostGIS indexes are not used; performance degrades linearly and correctness is
  capped at 200 candidates.
- Only a radius around a provider's base point is supported. There is no service
  polygon, pincode list, per-provider radius or city boundary.
- `dispatch_offers` does not pass `kind`, so VG/physical garage/mechanic all
  compete for every booking.
- The customer booking UI has no provider-type selector.
- `available` is a single boolean; there is no schedule, capacity, bay or access
  window.

### 4.8 Scheduled bookings

`BookingIn.scheduled_at` is accepted and stored. `create_booking` immediately
calls `dispatch_offers`, and offers expire after `offer_ttl_minutes` (15 by
default). There is no scheduler to:

- delay dispatch until near `scheduled_at`,
- expire stale offers,
- move an unaccepted `searching` booking to `expired`,
- remind the customer/provider,
- respect garage opening hours or VG access hours.

As written, a booking scheduled for next week dispatches today, its offers expire
in 15 minutes, and the booking remains `searching` forever. This is a **Major**
functional gap.

### 4.9 Rollback and error handling

- `apps/api/app/db/session.py::get_session` rolls back on any exception before
  re-raising. Good.
- `rotate_refresh` explicitly commits the replay revocation before raising, so
  theft detection survives the dependency rollback. Good.
- `reset_password` commits an incorrect-attempt increment before raising, so the
  attempt limit survives rollback. Good.
- `accept_offer` sets `offer.status = "expired"`, flushes, then raises; the
  dependency rollback undoes the expiry, so an expired offer remains `pending`
  in the database. Minor data hygiene issue.
- `add_review` does a read-modify-write on `provider.rating` and
  `rating_count` without a lock. Concurrent reviews can lose an update. The
  unique `booking_id` constraint prevents duplicate reviews for one booking, but
  different bookings can race.
- `me/device-tokens` performs a manual upsert; two concurrent registrations of
  the same token can hit the unique constraint and return `500`.
- `create_intent` checks the idempotency key then inserts; two concurrent
  requests with the same key can race into the unique constraint and return
  `500` instead of the existing payment.
- `provider.create_provider` checks for an existing `(owner, kind)` then inserts;
  the DB unique constraint is the real guard, but the race would surface as an
  `IntegrityError` rather than a clean `409`.

### 4.10 Missing constraints

Recommended DB constraints (not present today):

- `CHECK (status IN (...))` on bookings, offers, payments.
- `CHECK (rating BETWEEN 1 AND 5)` on reviews.
- `CHECK (total_paise >= 0)` and non-negative checks on all money columns.
- `CHECK (storage_capacity >= 0)`, `CHECK (bay_count >= 0)`.
- `CHECK (kind IN ('mechanic','virtual_garage','physical_garage'))`.
- Unique partial index for one active payment per booking.
- Unique index on `payments.gateway_order_id` (where not null).
- Self-FK on `auth_sessions.replaced_by_id`.
- FK enforcement in SQLite tests.

---

## 5. Test Results

All commands were run against the reviewed commit in the local workspace. No
source files were modified.

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd apps/api && .venv/bin/python -m pytest -q` | **67 passed**, 2 warnings, 18.93s |
| Domain tests | `npm --workspace @clutchd/domain run test` | **22 passed**, 0 failed |
| Frontend helper tests | `npm --workspace @clutchd/web run test` | **9 passed**, 0 failed |
| Ruff | `cd apps/api && .venv/bin/ruff check app tests` | **All checks passed** |
| TypeScript | `npm run typecheck` | **Passed** (no diagnostics) |
| Next.js production build | `NEXT_PUBLIC_API_URL=http://localhost:8000 npm run build` | **Passed**, 11 routes generated |
| Secret scan | `bash scripts/scan-secrets.sh` | **No obvious credentials found** |
| Migration upgrade | `alembic upgrade head` on a throwaway SQLite DB | **Passed** |
| Migration drift | `alembic check` on the same DB | **No new upgrade operations detected** |

Warnings observed: two Starlette `HTTP_422_UNPROCESSABLE_ENTITY` deprecation
warnings from the exception handler. Not blocking, but worth cleaning up.

### 5.1 Important features without tests

- Concurrent offer acceptance (the Critical race).
- Concurrent refresh rotation / replay under race.
- Admin MFA enforcement using the token claim.
- CSRF middleware (missing header, wrong token, exempt paths, Bearer bypass).
- Rate limiting and proxy/IP keying.
- Webhook signature failure, amount mismatch, replay, unknown order.
- Double payment / multiple intents / capture after cancellation.
- Cash confirmation after cancellation.
- Booking expiry and offer expiry.
- Scheduled booking dispatch timing.
- VG/physical-garage type-specific creation/read/update/operations.
- Provider memberships (member accept/status/cash/finalize).
- Provider detail fields in `ProviderOut`/`ProviderUpdate`.
- Migration against PostgreSQL/PostGIS.
- SQLite FK enforcement.
- Frontend pages/components (only `format.ts` helpers are tested).
- Contract drift between `packages/contracts` and OpenAPI.
- File upload validation (no endpoint exists).
- MFA recovery/disable.
- Password reset attempt-limit boundary (partially covered by the happy path).

---

## 6. Missing Functionality

### 6.1 Platform / infrastructure

- Celery worker/beat or equivalent scheduler.
- Outbox publisher and notification delivery.
- Offer expiry, booking expiry and stale-booking cleanup.
- Redis pub/sub bridge for WebSocket fan-out across the two Uvicorn workers.
- PostgreSQL/PostGIS migration job in CI.
- Metrics, tracing and alerting.
- CSP for the Next.js app.
- Production email/SMS provider for password reset and notifications.
- Object storage and a validated upload endpoint.
- Refunds, payouts, settlement and reconciliation.

### 6.2 Product

- Distinct VG onboarding: storage capacity, access hours, pickup rules,
  insurance/liability, custody terms.
- VG operations: vehicle check-in, condition/photos, storage location, check-out,
  duration billing, capacity enforcement, pickup/drop-off.
- Distinct physical-garage onboarding: bays, opening hours, drop-off rules,
  service capability, bay calendar.
- Physical-garage operations: bay assignment, drop-off/check-in, queue, pickup.
- Per-provider service areas (polygons/pincodes/radius) and type-aware matching.
- Customer provider-type selection at booking.
- Provider detail read/update APIs and UI.
- Provider member invitation/management.
- Availability schedules and blackout dates.
- Reschedule and recurring bookings.
- Dispute/support flow.

### 6.3 Security / account

- MFA recovery codes and a disable/re-enrol flow.
- Admin MFA step-up on sensitive actions.
- `__Host-` cookie prefixes.
- Upload MIME/size/content validation and authorization.
- Login CSRF consideration for cross-site cookie mode.
- Trusted-proxy configuration for rate limiting and audit IPs.

---

## 7. Severity-Ranked Issues

### Critical

**C-01 — Concurrent offer acceptance can assign two providers to one booking.**
`apps/api/app/services/bookings.py::accept_offer` has no row lock or conditional
update. Two providers can both pass the `searching` check and commit. Impact:
double dispatch, conflicting events, customer confusion, provider disputes.
Fix before any multi-user deployment.

**C-02 — VG and Physical Garage are not operationally distinct provider types.**
The schema has type-specific detail tables, but registration is generic, details
are omitted from `ProviderOut`/`ProviderUpdate`, service areas are global,
availability is a boolean, matching ignores `kind`, and there are no
custody/check-in/check-out/bay operations. Impact: the core product requirement
is unmet. This is a launch blocker unless explicitly de-scoped.

**C-03 — Payment capture is not tied to a single booking payment.**
Multiple intents per booking, no “one active payment” constraint, capture does
not re-check booking status/total, and a second payment can be captured after the
booking is completed. Cancellation can change the total after an intent exists.
Impact: double charge, charge after cancellation, reconciliation failures.

### Major

**M-01 — Refresh rotation is racy.** No `SELECT ... FOR UPDATE` or atomic
compare-and-set in `rotate_refresh`; concurrent refreshes can create multiple
valid descendants and bypass replay detection.

**M-02 — Admin MFA gate uses the persistent user flag, not the token claim.**
`require_roles("admin")` checks `auth.user.mfa_enabled` instead of `auth.mfa`.
A pre-MFA access token can use admin endpoints until expiry.

**M-03 — Production does not enforce `COOKIE_SECURE=true`.** `main.py` only logs
a warning. A misconfigured production deploy can send session cookies over HTTP.

> **Resolved (2026-12-15, Stage A).** The warning is gone. `Settings` now
> refuses to construct in production when `COOKIE_SECURE=false`, and it rejects
> `COOKIE_CROSS_SITE=true` without `COOKIE_SECURE`. The API fails to boot before
> serving a request; see `apps/api/app/core/config.py` and
> `apps/api/tests/test_staging_config.py`.

**M-04 — Rate limiting is proxy-unaware.** Compose does not pass
`--proxy-headers`/`--forwarded-allow-ips`; `get_remote_address` and `client_ip`
may see Caddy's container IP. Limits become global per endpoint and audit IPs are
wrong.

> **Resolved (2026-12-15, Stage A).** `infra/docker-compose.yml` now runs
> `uvicorn --proxy-headers` with `FORWARDED_ALLOW_IPS` pinned to Caddy's fixed
> address on the private network (`172.30.99.10`, subnet `172.30.99.0/24`), not
> a wildcard. Tests assert that the API trusts only that address.

**M-05 — Scheduled bookings dispatch immediately and never wait.** No scheduler;
offers expire in 15 minutes and the booking stays `searching` indefinitely.

**M-06 — No offer/booking expiry worker.** Expired offers remain `pending`;
abandoned bookings never become `expired`.

**M-07 — Provider members cannot finalize invoices.** Accept/status/cash allow
members, but `finalize` requires `owner_user_id`. Operational inconsistency.

**M-08 — PostGIS is unused at runtime; matching is a 200-row Python scan.**
No service polygons, per-provider radius or kind-aware dispatch. Scale and
service-area requirements are unmet.

**M-09 — VG/physical-garage detail fields are write-only at creation.**
`ProviderOut`/`ProviderUpdate` omit them and the UI cannot display or edit them.

**M-10 — KYC “upload” has no upload endpoint or validation.** `file_key` is an
unvalidated arbitrary string; no MIME/size/ownership checks.

**M-11 — `payments.gateway_order_id` is not unique and webhook lookup uses
`scalar_one_or_none`.** Duplicate order rows can cause `MultipleResultsFound`
and a `500`.

**M-12 — Shared contracts are hand-written types with no runtime validation or
generation.** API/web drift is undetected.

**M-13 — No DB CHECK constraints and SQLite tests do not enforce FKs.**
Invalid statuses, ratings, negative money and orphan rows can be persisted or
go unnoticed.

**M-14 — Cancellation can change the booking total after a payment intent
exists.** `cancel_booking` rewrites totals; `capture` does not compare against
the current booking total.

**M-15 — No production email/SMS delivery for password reset.** Codes are only
usable via debug mode; real users cannot reset passwords.

### Moderate

**D-01 — No Content-Security-Policy** on API or web.
**D-02 — No MFA recovery codes or disable/re-enrol endpoint.**
**D-03 — Webhook returns `200` for unknown payments** and has no event-id dedupe.
**D-04 — Review rating update is a lost-update race.**
**D-05 — Admin booking overrides are not written to `audit_logs`; audit IP is
always `None`.**
**D-06 — `pending_kyc` is hardcoded to `0`** in the admin provider list.
**D-07 — Provider phone and UPI ID are exposed in public search/provider
payloads.**
**D-08 — Login/refresh/logout CSRF exemptions** matter if cross-site cookies are
enabled.
**D-09 — `create_intent` has no default idempotency;** repeated clicks create
multiple gateway orders.
**D-10 — Device-token upsert and idempotency-key insert can race into `500`.**
**D-11 — `REDIS_URL=memory://` is allowed in production**, making limits
per-process.
**D-12 — Localhost origins are allowed by default in production** unless
`ALLOW_LOCALHOST_ORIGINS=false`.
**D-13 — Cash confirmation does not require `payment_pending`.**
**D-14 — `accept_offer` hardcodes `from_status="searching"`** and bypasses
`transition`.
**D-15 — `provider_for_user` contains dead code** (`if ...: pass`) that suggests
an intended ownership check was removed.
**D-16 — Outbox events are written but never published.**
**D-17 — No PostGIS migration test in CI.**

### Minor

**N-01 — Two Starlette deprecation warnings** in the test suite.
**N-02 — No `__Host-` cookie prefix.**
**N-03 — Mutable list defaults** (`expertise: list[str] = []`) in Pydantic
schemas; Pydantic copies them, but `Field(default_factory=list)` is clearer.
**N-04 — `owner_user_id` duplicates the owner `ProviderMember` row**; two sources
of truth.
**N-05 — `RoleChangeIn` allows granting `virtual_garage`/`physical_garage` roles
without a provider profile.**
**N-06 — `get_provider` returns any provider to any authenticated user**, even
outside search.
**N-07 — No coverage threshold** in CI.
**N-08 — `alembic check` on SQLite does not compare server defaults or PostGIS
DDL.**
**N-09 — Distance is stored as `Float`** while money is correctly integer;
acceptable, but document the rounding policy.
**N-10 — `provider.create_provider` race returns `IntegrityError` rather than a
clean `409`.**

---

## 8. Recommended Corrections Before the First Push

These are recommendations only. Nothing was fixed during this review.

### P0 — Must fix before pushing as launch-ready

1. **Serialize offer acceptance.**
   - Lock the booking row (`SELECT ... FOR UPDATE`) or use a conditional
     `UPDATE bookings SET ... WHERE id = :id AND status = 'searching'`.
   - Re-check the offer status after the lock.
   - Mark the winning offer accepted and close the others atomically.
   - Add a two-session concurrency test.

2. **Make payment capture booking-consistent.**
   - Allow at most one active payment per booking (partial unique index).
   - Lock/re-read the booking on capture; require `payment_pending` and
     `payment.amount_paise == booking.total_paise`.
   - Reject or refund a second capture after completion.
   - Add `UNIQUE(gateway_order_id)` and replace `scalar_one_or_none` with a
     deterministic lookup.
   - Freeze the booking total once an intent exists, or invalidate intents on
     cancellation.

3. **Implement the VG/physical-garage distinction or explicitly de-scope it.**
   At minimum:
   - Expose detail fields in `ProviderOut` and allow updates in
     `ProviderUpdate`.
   - Require type-specific onboarding fields.
   - Add per-provider service areas and kind-aware dispatch.
   - Add VG custody/check-in/check-out/capacity and physical-garage
     bay/drop-off/opening-hours operations.
   - Add a customer provider-type choice at booking.

### P1 — Fix before production traffic

4. **Lock refresh rotation** with `SELECT ... FOR UPDATE` or an atomic
   `UPDATE ... WHERE revoked_at IS NULL` and check the affected row count.
5. **Require the `mfa` claim for admin endpoints** (`auth.mfa and
   user.mfa_enabled`), and add recovery codes plus a disable/re-enrol flow.
6. **Fail startup in production if `COOKIE_SECURE=false`**; consider
   `__Host-` cookie names and keep `SameSite=Lax` for the web.
7. **Configure trusted proxy headers** in Compose
   (`--proxy-headers --forwarded-allow-ips=<caddy network>`) or key the limiter
   on a trusted forwarded header; verify audit IPs.
8. **Add a scheduler/worker** for offer expiry, booking expiry, outbox
   publishing and notification delivery; delay scheduled dispatch until near
   `scheduled_at`.
9. **Align provider-member permissions** so a member who can accept/advance/cash
   can also finalize, or explicitly restrict all provider actions to the owner.
10. **Add DB constraints** (statuses, ratings, non-negative money, capacities,
    gateway order uniqueness) and enable `PRAGMA foreign_keys=ON` in SQLite
    tests.
11. **Add CSP** and review the localhost-origin default for production.
12. **Add a real upload endpoint** with MIME/size/content validation and
    object-store ownership checks; stop accepting arbitrary `file_key`.

### P2 — Before scaling / hardening

13. Generate `packages/contracts` from OpenAPI (or add runtime schema
    validation and a drift test).
14. Use PostGIS (`ST_DWithin`/`ST_Distance`) for discovery and dispatch, and
    remove the 200-row cap.
15. Add webhook event-id deduplication and retry-safe unknown-order handling.
16. Lock or atomically update provider rating aggregation.
17. Add audit records (and IPs) for admin booking overrides.
18. Add missing tests listed in §5.1, including PostgreSQL/PostGIS migration
    tests.
19. Add coverage thresholds and a contract-drift CI job.
20. Clean up the deprecation warnings and mutable schema defaults.

---

## 9. Post-Review Git State

Verified after all inspection, test, build and report operations:

- **Tracked source tree:** unchanged. No tracked file was modified, staged,
  committed or pushed.
- **New file:** `docs/PRE-PUSH-REVIEW.md` (this report) is untracked, because the
  review request explicitly required creating it while forbidding commits.
- **Commit SHA:** `b423cf1e3ac00a1ffa3e42bd8212f8c0ee54ef9f` (`b423cf1`)
- **Branch:** `main`
- **Remote:** `https://github.com/am-devanand/ClutchD-2.0.git`
- **Build/test artifacts:** `.next/`, `__pycache__/`, `.pytest.db`, `.ruff_cache/`
  are ignored by `.gitignore`.
- **No commits, pushes, deployments, branch changes or remote changes were
  made.**

Expected `git status --porcelain` after this review:

```
?? docs/PRE-PUSH-REVIEW.md
```

If the repository must remain byte-for-byte unchanged including untracked files,
delete this report after reading it. Otherwise, commit it separately once the
review is accepted.
