# V1 Issues and Security

**Scope:** `dharaneesh-sys/ClutchD-Frontend` at `6572e03` and
`dharaneesh-sys/ClutchD-Backend` at `e65e67e`. Both were reviewed read-only;
neither was modified, forked or pushed to. Line references point at those
commits.

**How to read this:** every issue has an ID, a severity, the evidence, the
impact, and the concrete V2 control that closes it. IDs are stable and are
referenced from source comments (for example `P-1`, `P-2`, `S-1`, `S-2`).

Severity: **Critical** = money or account takeover; **High** = data exposure or
broken core flow; **Medium** = correctness/operability; **Low** = hygiene.

---

## 1. Money and payment integrity

### P-1 · Cancellation fee charged on every invoice — Critical

**Evidence.** `backend/app/services/job_service.py:355` defines
`CANCELLATION_FEE = 30.0`; `finalize_job_price` adds it unconditionally at
`job_service.py:404` and again in the returned pricing block at `:411`,
regardless of whether anything was cancelled.

**Impact.** Every successful job overcharges the customer by ₹30 and inflates
GST. The invoice is internally inconsistent with the job history.

**V2 fix.** `apps/api/app/domain/pricing.py::cancellation_fee_due` returns true
only when `cancelled_by == "customer"`, a provider was already assigned, and
notice is under the policy window. Successful finalisation passes
`cancellation=None`; provider/system/admin cancellations are free.
`apps/api/app/services/bookings.py::cancel_booking` builds the cancellation
quote explicitly.

**Verification.** `apps/api/tests/test_pricing.py` covers successful jobs,
customer cancellations inside/outside the window, provider cancellations and
system cancellations; `test_booking_flow.py` asserts the successful invoice has
a zero cancellation fee.

### P-2 · Client chooses the payment amount — Critical

**Evidence.** `backend/app/api/v1/payments.py:79-121` accepts
`PaymentCreateRequest.amount` and passes it to the gateway order/record without
comparing it to the job total.

**Impact.** A caller can pay ₹1 for a ₹5,000 job, or create an order for an
arbitrary amount. The platform has no authoritative amount.

**V2 fix.** `PaymentIntentIn` carries only a method. The amount is copied from
`booking.total_paise` server-side in `apps/api/app/services/payments.py::create_intent`;
`capture` compares the gateway result to the stored `amount_paise`; the webhook
re-reads the payment by order id and rejects amount mismatches.

**Verification.** `tests/test_booking_flow.py` asserts the intent amount equals
the server quote; the Razorpay webhook path is covered by signature/amount
checks in `services/payments.py`.

### P-3 · Customer can mark a job completed — Critical

**Evidence.** `backend/app/api/v1/service.py:30-46` forwards any status in
`ServiceRequestStatusUpdate` to `patch_job_status`; `job_service.py:461-476`
applies it without checking the caller's role. `completed` is a legal target
from `en_route`, `in_progress` and `payment_pending`
(`job_service.py:18-26`).

**Impact.** A customer can close the job as completed without paying, then
leave a review. Revenue bypass and false service history.

**V2 fix.** `apps/api/app/domain/booking_state.py` encodes `current → target →
allowed actors`. `payment_pending → completed` is restricted to
`system`/`admin`; providers finalise the invoice, capture moves the booking.
`apps/api/app/api/v1/bookings.py::update_status` derives the actor from the
authenticated user and the assigned provider, never from the body.

**Verification.** `tests/test_booking_state.py` enumerates allowed/forbidden
edges; `tests/test_booking_flow.py` asserts a customer's `completed` attempt is
rejected.

### P-4 · QR payment is simulated and self-confirming — Critical

**Evidence.** `backend/app/api/v1/payments.py` (MockQrcode section, ~`:270-333`)
marks a QR payment paid after an 8-second timer, with no gateway capture and no
admin/provider confirmation.

**Impact.** Free service. The customer receives a “paid” receipt with no money
moving.

**V2 fix.** QR is a UPI intent only (`services/payments.py::upi_uri`). The
payment stays `created`/`pending` until an admin confirms it
(`confirm_qr_admin`) or a signed Razorpay webhook captures it. A QR code is
never marked paid by elapsed time.

**Verification.** `tests/test_booking_flow.py` covers the payment listing and
capture gate; `config.py` forbids the fake gateway in production.

### P-5 · Customer can record cash as paid — High

**Evidence.** `backend/app/api/v1/payments.py:332-380` lets the caller submit a
cash payment; there is no check that the caller is the assigned provider.

**Impact.** A customer can declare cash paid and complete the job with the
provider receiving nothing.

**V2 fix.** `confirm_cash` requires the caller to be a member/owner of the
assigned provider; the customer cannot confirm receipt.

**Verification.** `apps/api/tests/test_booking_flow.py` exercises the
provider-only cash confirmation path.

### P-6 · Float money and inconsistent rounding — High

**Evidence.** `backend/app/models/job.py` stores `service_amount`,
`total_amount`, fees and GST as `Float`; `job_service.py:352-417` mixes floats
and ad-hoc rounding.

**Impact.** Rounding drift, failed reconciliation, currency formatting bugs.

**V2 fix.** Every amount is an integer number of paise in the database, the
pricing engine and the API. `packages/domain/src/money.ts` and
`apps/api/app/domain/money.py` provide the only conversion/rounding helpers.
`Quote` is built with `Decimal` and `ROUND_HALF_UP`.

**Verification.** `packages/domain/tests/money.test.ts` and
`tests/test_pricing.py` cover rounding boundaries.

### P-7 · Concurrent invoice finalization could overwrite an invoice — High

**Evidence.** The first V2 `finalize_quote` read the booking status and wrote
the pricing-engine columns without a row lock. Two simultaneous
`POST /bookings/{id}/finalize` calls could both observe `in_progress`, compute
different amounts and overwrite each other, leaving whichever committed last as
the payable invoice and recording two finalization events.

**Impact.** Silent invoice corruption and a payment intent minted against the
wrong total. Underpayment or overpayment without either party seeing a warning.

**V2 fix.** `finalize_quote` now takes `SELECT … FOR UPDATE` on the booking row
before the status check and the invoice write and re-reads the row with
`populate_existing`. The loser observes the committed `payment_pending`, gets
`409 invalid_status` and writes nothing. Assignment and the owner-only rule are
re-checked under the lock; `has_payable_invoice` still gates the transition.

**Verification.** `apps/api/tests/test_finalize_invoice_postgres_concurrency.py`
races two real PostgreSQL sessions with different `service_paise` values and
asserts one success, one `409`, one event, the winner's persisted fields and an
intent amount equal to the persisted total.

---

## 2. Identity and session security

### A-1 · Password reset code returned in the API response — Critical

**Evidence.** `backend/app/api/v1/auth.py:333-344` returns the generated reset
code when SMTP is not configured. The same value is what the reset endpoint
accepts.

**Impact.** Anyone who can call `forgot-password/request` for an email receives
the code and can take over the account.

**V2 fix.** Reset codes are random, stored only as SHA-256 hashes with attempts
and expiry (`services/auth.py`). The response is always the same generic
message. `Settings` refuses `AUTH_DEBUG_CODES=true` in production; the default
is false and the web never displays a code.

**Verification.** `tests/test_auth_api.py` asserts the response never contains a
code and that reset requires a valid unexpired token.

### A-2 · Google OAuth state validation fails open — High

**Evidence.** `backend/app/api/v1/auth.py:171-190` skips state validation when
Redis is unavailable, and `GET /oauth/state` (`:157-165`) does not store state
when Redis is down. The comment in the source admits the fail-open behaviour.

**Impact.** Login CSRF: an attacker can bind their Google identity to a
victim's session or force a login into an attacker-controlled account.

**V2 fix.** Google OAuth is deferred. When reintroduced it must use a
server-issued, single-use state stored in the database/Redis and **fail
closed**. Email/password + TOTP is the V2 launch path.

**Verification.** N/A in V2 (OAuth not shipped); the decision is recorded in
`docs/V1-REUSE-MATRIX.md` #20.

### A-3 · Tokens persisted in localStorage and logged — High

**Evidence.** `ClutchD-Frontend/src/lib/tokenStore.js:1-121` reads/writes access
and refresh tokens in `localStorage`; `src/store/authStore.js` persists auth
state under `auth-storage`. `backend/app/main.py:274-298` logs all WebSocket
headers and a 30-character token prefix.

**Impact.** Any XSS or shared-device access yields long-lived refresh tokens;
logs leak credential material.

**V2 fix.** Web sessions live in `httpOnly`, `SameSite=Lax` cookies; the access
token is never readable by JavaScript and never written to storage. Refresh
tokens are opaque and hashed at rest. WebSocket authentication uses a
short-lived ticket/access token in a subprotocol, and logs never include token
values. Mobile will use OS secure storage, not `localStorage`.

**Verification.** `apps/web/src/lib/api.ts` sends `credentials: "include"` and a
CSRF header only; `apps/api/app/core/middleware.py` enforces double-submit
CSRF; `tests/test_auth_api.py` covers refresh rotation/replay.

### A-4 · Single-role accounts block legitimate providers — High

**Evidence.** `backend/app/models/enums.py` defines a single `UserRole` and
`users.role` holds one value; `mechanics` and `garages` are separate tables with
separate login identities.

**Impact.** A mechanic who also runs a garage needs two accounts; offer
dispatch, messaging and payouts fragment. The product requirement (one account
can hold mechanic + Virtual Garage + physical garage capabilities) cannot be
met.

**V2 fix.** `role_assignments` (many roles per user) plus a unified `providers`
table with `kind ∈ {mechanic, virtual_garage, physical_garage}`, memberships,
and type-specific detail tables. `providers.owner_user_id, kind` is unique, so
one account can own one of each kind.

**Verification.** `tests/test_booking_flow.py` and `tests/test_auth_api.py`
create providers through the API; `models/provider.py` documents the model.

### A-5 · Admin surface relies on a role string only — Medium

**Evidence.** V1's admin router guards on a role; there is no second factor and
no per-action audit of role changes.

**Impact.** A stolen admin token is sufficient to verify KYC, change roles and
inspect payouts.

**V2 fix.** Admin routes require the `admin` role **and** an MFA claim
(`admin_mfa_required=true`). Role changes, KYC reviews, verification and
overrides write `audit_logs`. TOTP secrets are encrypted with AES-GCM.

**Verification.** `tests/test_auth_api.py` (MFA enrolment) and
`apps/api/app/api/v1/admin.py::_audit`.

---

## 3. State, data and correctness

### S-1 · Unvalidated job status transitions — High

**Evidence.** `job_service.VALID_TRANSITIONS` (`:18-26`) is a flat map that does
not record **who** may perform each edge. Combined with P-3, the transition
table is only a shape check.

**V2 fix.** `booking_state.TRANSITIONS` maps each edge to allowed actors;
`assert_transition` is the only way to change status. Terminal states are
explicit. `requires_audit` marks admin overrides and committed cancellations.
The payable edge has an additional service-level precondition: `payment_pending`
requires a persisted, positive, internally consistent invoice
(`services/bookings.py::has_payable_invoice`), so the generic status endpoint
cannot skip `POST /bookings/{id}/finalize` and leave a zero-total booking.

**Verification.** `tests/test_booking_state.py`, the booking lifecycle test and
`tests/test_invoice_invariant.py` (direct status rejection, unchanged
`in_progress`/totals, legitimate finalisation, intent amount, inconsistent and
zero totals).

### S-2 · Job assignment has no provider-type constraints — Medium

**Evidence.** `assigned_mechanic_id` / `assigned_garage_id` plus
`assigned_type` are separate nullable columns; the accept path
(`offer_service.py:203-223`) does not re-check that the accepting provider is
still eligible or that its type matches the request.

**V2 fix.** A booking references one `provider_id`; offers are only created for
eligible, verified, available providers of the right expertise. Accept
re-checks offer status/expiry and closes competing offers under a row lock.

**Verification.** `tests/test_booking_flow.py` covers accept, competing decline
and expired offers.

### S-3 · Fleet and warranty data live in the browser — High

**Evidence.** `ClutchD-Frontend/src/app/dashboard/fleet/page.js:37-111` reads and
writes fleet registrations, vehicles and service history in `localStorage`;
`src/lib/warrantyClaimsStore.js` and `certificationStore.js` do the same for
claims and certifications.

**Impact.** Data is per-browser, editable by the user, lost on cache clear, and
invisible to the provider or admin. It contradicts the server-backed records
shown elsewhere.

**V2 fix.** Fleet/warranty are deferred, not reimplemented client-side. The
server is the only source of truth for vehicles, bookings, payments and
availability. `localStorage` is not used for domain data.

**Verification.** Grep of `apps/web/src` shows no `localStorage` domain stores.

### S-4 · Demo auth fallback keeps users “logged in” after rejection — High

**Evidence.** `src/store/authStore.js:192-226` restores a demo/Firebase user and
sets `isAuthenticated` even when the backend session is invalid; the frontend CI
runs e2e with `NEXT_PUBLIC_DEMO_MODE=true`.

**Impact.** A user can appear authenticated in the UI while every API call
fails, and the shipped bundle contains demo paths.

**V2 fix.** No demo mode in production code. The web session is restored by
calling `/me`; a 401 clears state and redirects to `/login`. CI builds without
demo flags.

**Verification.** `apps/web/src/lib/session.tsx` and `auth-guard.tsx`.

### D-1 · PostGIS present but mostly bypassed — Medium

**Evidence.** `geoalchemy2` columns exist and one GiST migration was added
(`backend/migrations/versions/e4f5a6b7c8d9_gist_lat_lon.py`), but matching falls
back to Python haversine in several paths (`services/matching.py`).

**Impact.** Distance queries do not scale; two code paths can disagree.

**V2 fix.** The migration adds functional GiST indexes on
`geography(ST_SetSRID(ST_MakePoint(lon, lat), 4326))` for providers and
bookings, without geoalchemy2 model types (so SQLite tests stay portable). The
API drops to a haversine fallback only where PostGIS is unavailable; ranking is
deterministic in `domain/matching.py`.

**Verification.** `migrations/versions/0001_initial.py`; `tests/test_geo.py`,
`tests/test_matching.py`.

### D-2 · Taxonomy duplicated across three places — Medium

**Evidence.** Issue tags live in `ClutchD-Frontend/src/lib/constants.js:49-92`;
the backend repeats expertise/service lists in `services/matching.py`; mapping
between the two is manual (`ISSUE_TO_EXPERTISE`, lines 65-92).

**Impact.** Drift: a tag added on one side silently stops matching on the
other. V1 already shipped a mapping bug.

**V2 fix.** `packages/domain/taxonomy.json` is canonical; Python
(`app/domain/taxonomy.py`) and TypeScript (`packages/domain/src/taxonomy.ts`)
load it. Integrity tests assert every issue maps to a known expertise and every
booking status exists in the state machine.

**Verification.** `packages/domain/tests/taxonomy.test.ts`,
`apps/api/tests/test_taxonomy.py`, `test_booking_state.py`.

---

## 4. Operability and process

### O-1 · Backend CI never runs tests — High

**Evidence.** `.github/workflows/ci.yml` on `ClutchD-Backend@e65e67e` installs
dependencies and runs `python -m compileall app/ -q` only. No pytest, ruff,
migration check or type check.

**Impact.** Regressions in money, auth and state ship silently; the 20 test
files never gate a merge.

**V2 fix.** `.github/workflows/ci.yml` runs ruff, pytest, web typecheck, domain
and web unit tests, the Next.js build, and the credential scan on every push and
PR to `main`.

**Verification.** The workflow file; local `make test`, `make lint`,
`make typecheck`, `make build`, `make secret-scan`.

### O-2 · WebSocket state is per-process — Medium

**Evidence.** `backend/app/ws/manager.py:8-13` keeps connections in a plain
in-memory dict. V1 runs multiple Uvicorn workers and Celery workers, so a
status change handled by one process never reaches a socket held by another.

**Impact.** Live tracking silently stops working in production; location
updates are lost.

**V2 fix.** The foundation uses the same single-process manager and documents
the limitation. The `outbox_events` table is the seam for Redis pub/sub
fan-out, which is on the roadmap. Tracking is not sold as multi-worker safe
yet.

**Verification.** `apps/api/app/ws/manager.py`; `docs/V2-ROADMAP.md`.

### O-3 · Monolithic admin/payment modules — Medium

**Evidence.** `backend/app/api/v1/admin.py` and `payments.py` are each hundreds
of lines mixing HTTP, SQL and business rules; `assign_job_auto` remains as dead
code with a comment admitting it is orphaned (`job_service.py:67-77`).

**Impact.** Hard to test, easy to duplicate invariants, dead code confuses
readers.

**V2 fix.** Routers validate/authorize and delegate to `app/services/*`; pure
rules live in `app/domain/*`; no dead assignment code. Admin is split into
provider/KYC/booking/role/audit endpoints over services.

**Verification.** Module layout under `apps/api/app/`; ruff clean.

### O-4 · Credential hygiene depends on discipline — High

**Evidence.** `ClutchD-Frontend` tracks `googleauth.txt`; `.env.local` exists in
the working tree; V1 has no automated secret scan.

**Impact.** A real key can be committed and shipped in build artifacts.

**V2 fix.** `.gitignore` blocks env/key/keystore files; only `.env.example`
placeholders are tracked; `scripts/scan-secrets.sh` scans values and tracked
filenames and fails CI. V2 has no copied credentials.

**Verification.** `bash scripts/scan-secrets.sh` passes on the V2 tree.

### O-5 · No deployment or migration discipline — Medium

**Evidence.** V1 has long, partly hand-edited Alembic history and no
`alembic check` in CI; Docker/systemd assets are not part of a documented
release process.

**V2 fix.** One initial migration, `alembic check` as a rule, immutable applied
migrations, Docker Compose + Caddy and hardened systemd units, environment
validation that refuses unsafe production settings.

**Verification.** `apps/api/migrations/`, `infra/`, `docs/V2-DATABASE-PLAN.md`.

---

## 5. Summary of launch blockers

| ID | Issue | V2 control | Status |
| --- | --- | --- | --- |
| P-1 | Cancellation fee always charged | Conditional `cancellation_fee_due` | Closed |
| P-2 | Client-chosen payment amount | Server-owned `amount_paise` | Closed |
| P-3 | Customer completes job | Per-actor state machine | Closed |
| P-4 | Simulated QR payment | Gateway/admin confirmation only | Closed |
| P-5 | Customer confirms cash | Provider-only confirmation | Closed |
| A-1 | Reset code echoed | Hashed opaque token, generic response | Closed |
| A-2 | OAuth state fail-open | OAuth deferred; fail-closed required | Mitigated |
| A-3 | Tokens in localStorage/logs | httpOnly cookies, hashed refresh, no token logs | Closed |
| A-4 | One role per account | `role_assignments` + unified providers | Closed |
| O-1 | CI never runs tests | Full CI gate | Closed |
| O-4 | Tracked credential file | Ignore rules + secret scan | Closed |

## 6. Residual risks (accepted for the foundation)

- **Single-process WebSocket manager.** Live tracking works on one API worker;
  Redis fan-out is planned before horizontal scaling.
- **No email/SMS delivery.** Password reset returns a generic response and
  stores a hashed code; a delivery worker must be wired before launch.
- **Fake payment gateway in development.** Production refuses it, but the
  Razorpay sandbox path still needs an end-to-end test with real webhooks.
- **No payout/settlement ledger.** V2 records captured payments only; provider
  settlement is deliberately deferred rather than simulated.
- **Admin bootstrap is manual.** The first admin must be promoted with a
  documented database/CLI step; there is no self-service admin signup.

## 7. V2 security control — public checkout CSP

This is not a V1 defect; it records the control that closes the "strict CSP was
not possible because Razorpay injected inline styles" gap on the public
`/pay` surface.

### C-1 · Nonce-scoped CSP with pinned third-party hashes — High

**Threat.** `/pay` and `/pay/return` load Razorpay Standard Checkout into our
document. A permissive CSP (`'unsafe-inline'`) would let any injected inline
script or style execute on the payment page.

**V2 control.**

- `apps/web/src/proxy.ts` mints a fresh 256-bit nonce per request and
  `apps/web/src/lib/csp.ts` reflects it in the response policy and in every
  Next.js framework/inline script tag (`<meta name="csp-nonce">` publishes it).
  The response is `no-store`, so nonces are never reused. The policy is scoped
  to `/pay*`; authenticated routes keep their existing headers.
- Production `script-src` is `'nonce-…'` + `'strict-dynamic'` + the explicit
  Razorpay host; `style-src` is `'nonce-…'` + pinned hashes; `style-src-attr`
  is `'unsafe-hashes'` + pinned hashes. `'unsafe-inline'` appears in no
  production directive. `'unsafe-eval'` is development-only.
- Razorpay's un-nonceable inline CSS is pinned by SHA-256 in
  `apps/web/src/lib/razorpay-hashes.ts` for **every known `checkout.js`
  variant** (currently the 138 KB legacy build and the 64 KB compact build).
  The verifier inventories *every* inline stylesheet and CSS declaration-list
  literal and compares the complete set, so an added style block or attribute
  fails even when all previously known strings are still present.
  `node scripts/razorpay-csp-hashes.mjs <file|live>` exits non-zero on
  extra/missing/partial/stale/mixed/empty sets. Inventorying the real builds
  caught a separate 555-byte compact stylesheet and a runtime-assembled legacy
  loader attribute (base + one of two branches); both actual values are now
  pinned deliberately. Deterministic fixtures and
  `apps/web/tests/razorpay-verifier.test.ts` exercise the CLI offline in CI, so
  CI never depends on a live Razorpay download.
- Deterministic fixtures in `apps/web/tests/fixtures/` plus
  `apps/web/tests/csp.test.ts` re-derive the exact hashes. The standalone
  production suite (`npm run test:e2e:production`) asserts the built server
  serves them and that no `'unsafe-inline'` is present.
- CI runs that suite in a dedicated `csp-production` job against
  `.next/standalone/apps/web/server.js` (static/public copied in), with the
  browser report uploaded on failure.

**Limitations.**

- Hash drift: a future `checkout.js` variant drops the modal overlay/loader
  CSS until it is captured and pinned. Payment completes regardless because
  CSSOM writes (`element.style.x = …`) are not CSP-governed; the degradation is
  cosmetic.
- Browser floor: `'strict-dynamic'` and `'unsafe-hashes'` need Safari/iOS
  **15.4+**. Older Safari ignores `strict-dynamic` (host allowlist applies) and
  does not support `unsafe-hashes` (loader attribute blocked); payment still
  completes.
- `NEXT_PUBLIC_API_URL` is inlined at build time. The production suite builds
  the standalone artifact with it set; a runtime-only change cannot fix a
  bundle built with the wrong origin.
