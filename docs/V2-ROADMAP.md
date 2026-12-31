# V2 Roadmap

**Baseline:** foundation complete (this commit). The roadmap is ordered by
what blocks the Coimbatore launch, not by feature appeal. Every phase has an
exit criterion that can be verified; “done” means tested, not scaffolded.

Legend: **Done** · **Next** · **Later** · **Deferred** (not planned for launch)

---

## Phase 0 — Foundation (Done)

**Goal:** a clean, tested base that fixes V1's structural defects.

| Item | Status | Evidence |
| --- | --- | --- |
| Monorepo, workspace tooling, CI, secret scan | Done | `package.json`, `.github/workflows/ci.yml`, `scripts/scan-secrets.sh` |
| Canonical taxonomy shared by Python and TypeScript | Done | `packages/domain/taxonomy.json`, both loaders |
| Integer-paise domain helpers + plate + geo + matching | Done | `packages/domain`, `apps/api/app/domain` |
| Auth: Argon2id, JWT access, rotating hashed refresh, CSRF, MFA | Done | `services/auth.py`, `core/security.py`, `core/middleware.py` |
| Unified provider model with memberships and KYC | Done | `models/provider.py`, `services/providers.py` |
| Provider capability onboarding (canonical services, derived expertise) and service-aware dispatch | Done | `apps/mobile-provider/app/(app)/capability.tsx`, `src/lib/capabilities.ts`, `domain/taxonomy.py::dispatch_expertise`, `services/providers.py` |
| Vehicle CRUD | Done | `api/v1/vehicles.py` |
| Booking state machine, offers, dispatch, cancellation | Done | `domain/booking_state.py`, `services/bookings.py` |
| Server-owned pricing, GST, night rate, conditional fee | Done | `domain/pricing.py` |
| Payments: intents, capture, cash, QR, webhook verification | Done | `services/payments.py` |
| Payment integrity: booking/payment locks, idempotent intents, webhook dedupe, gateway-evidence reconciliation | Done | `services/payments.py`, `migrations/versions/0002_payment_integrity.py` |
| Admin: stats, KYC review, verification, roles, audit | Done | `api/v1/admin.py` |
| Web app: all launch pages, EN/TA, cookie auth | Done | `apps/web/src/app` |
| Native customer booking lifecycle: estimate band, idempotent create, detail/lifecycle | Done | `apps/mobile-customer/app/(app)/book.tsx`, `booking/[id].tsx`, `services/bookings.py` |
| Initial schema + PostGIS indexes + migration | Done | `migrations/versions/0001_initial.py` |
| Docker Compose, Caddy, systemd units | Done | `infra/` |

**Exit criterion:** CI green (ruff, pytest, typecheck, unit tests, build,
secret scan); no V1 files or secrets copied. Met — see
`docs/MIGRATION-LOG.md`.

---

## Phase 1 — Launch readiness (Next)

**Goal:** a real customer in Coimbatore can register, book, pay and review; a
real provider can accept, serve and get paid; an admin can verify and audit.

### 1.1 Delivery and notifications

- [ ] Email provider (transactional) for verification and password reset;
      remove the debug-code path entirely.
- [ ] SMS/OTP for phone verification (India DLT-compliant provider).
- [ ] Notification worker: consume `outbox_events`, write `notifications`,
      send push via FCM, retry with backoff.
- [x] Offer expiry sweeper: `app/jobs/expire_offers.py` expires
      `booking_offers` past `expires_at` and moves stale `searching` bookings to
      `expired` (system event). Immediate offers expire at `created_at + TTL`;
      scheduled offers expire at `scheduled_at - TTL` and need `2 × TTL` notice.
      A scheduled booking stays `searching` until that cutoff even if no provider
      matched or every dispatched provider declined early. Future scheduled
      bookings are excluded from the sweep's candidate window (`scheduled_at >
      now + TTL`) so they cannot starve an immediate booking that is due.
      Re-dispatch is locked on the booking row and rejected after the cutoff with
      `409 booking_window_closed`; no automatic repeated-dispatch rounds yet.
      Runnable via the systemd timer (a repository asset, not confirmed
      deployed), the Compose `expire-offers` recurring worker and the audited
      `POST /admin/offers/sweep`. The worker and one-shot share a PostgreSQL
      advisory lease on the same connection that runs the sweep, process at
      most 500 bookings per sweep, retry failures with capped backoff and stop
      gracefully.
- [x] Service-aware matching: a booking with `service_id` and no `issue_tag`
      resolves the canonical service expertise and offers the job only to
      providers with that expertise. An issue tag still wins when it carries an
      expertise. Unknown services fail closed (`422 unknown_service`) even with
      a valid issue tag, and services with no expertise mapping fail closed
      (`422 service_not_dispatchable`) when they are the only matching input,
      instead of matching every available provider.
- [x] Product decision (2026-12-31): services without an expertise (`towing`)
      are **excluded from the Coimbatore launch** rather than broadcast to
      unrelated providers. The API continues to fail closed with
      `422 service_not_dispatchable`.
- [ ] Customer notification when an offer/booking expires (the worker does not
      send push or email yet).
- [ ] Multi-worker WebSocket fan-out via Redis pub/sub (or sticky sessions as
      an interim control).

**Exit:** a booking created on one API worker is visible to a socket held by
another; reset mail arrives without echoing a code; expired offers free the
booking.

### 1.2 Payments and reconciliation

- [ ] Razorpay sandbox end-to-end: order → checkout → signed webhook →
      capture → booking completed; replay the webhook to prove idempotency.
- [x] Amount-mismatch and signature-failure tests with fixtures.
- [ ] Refund endpoint (admin) with audit and status transition.
- [ ] Daily reconciliation report: gateway settlements vs captured payments.
- [x] Cash/QR settlement confirmation restricted and audited; no timer.
- [x] Payment lifecycle CHECK constraints and 80-character printable-ASCII
      idempotency keys.
- [x] Persist the gateway-reported amount/currency and queue late, duplicate or
      mismatched charges as durable `refund_pending` outbox work.
- [x] Deduplicate refund/reconciliation instructions per actual gateway charge
      at the database level, including concurrent `payment.captured` /
      `order.paid` delivery.
- [x] Admin reconciliation queue for legacy/manual-review payments
      (`GET /admin/payments/reconciliation`).
- [x] Read-only admin investigation queue for unmatched webhooks, terminal
      unknown gateway orders and legacy duplicate manual references
      (`GET /admin/payments/investigations`), with no automatic refund or
      resolution.
- [x] Normalised UPI/bank reference uniqueness with idempotent same-reference
      replay, a durable conflict response, and a PostgreSQL partial unique
      index proven under concurrent reuse.
- [x] Bounded unmatched-order webhook retries with terminal, auditable
      `unknown_order` evidence instead of an endless `503` loop.
- [x] Secure hosted-checkout bridge for the native Customer app: an
      authenticated `POST /payments/bookings/{id}/checkout-session` composes the
      existing intent reuse and issues a single-use 256-bit token (SHA-256 at
      rest, 15-minute expiry, fragment URL). A public token-only
      `POST /payments/checkout-sessions/exchange` returns non-secret checkout
      data, consumes the token with booking→payment→session locks, and never
      captures or changes booking state. `PUBLIC_CHECKOUT_ORIGIN` fails closed
      and is HTTPS in production. Merged across PR #14 (backend bridge), PR #15
      (public Web `/pay` page), PR #17 (native customer hosted checkout), and
      PR #18 (production checkout CSP). Live Razorpay sandbox end-to-end
      verification (order → checkout → signed webhook → capture → replay)
      remains open above.

**Exit:** no payment can complete a booking without a capture record whose
amount equals the server quote.

### 1.3 Provider operations

- [x] Virtual Garage business profile (VG-01): create/edit with storage
      capacity, access hours and pickup availability persisted server-side
      and shown on the Provider app Account screen.
- [ ] Provider onboarding UX: create profile, add expertise/services, submit
      KYC, see verification status.
- [ ] KYC document storage in object storage with signed URLs; malware scanning;
      delete on rejection.
- [ ] Provider availability/location updates and “go online” flow.
- [ ] Offer inbox with accept/decline and expiry countdown.
- [ ] Provider earnings view (captured payments only; no payout ledger yet).
- [ ] Penalty/suspension controls with reasons and audit.

**Exit:** a mechanic and a virtual garage owned by the same account both appear
in search and can accept bookings without duplicate logins.

### 1.4 Admin and trust

- [x] Admin session-level TOTP MFA enforced in production and by default
      (`0009_auth_session_mfa_verified`, `deps.py::require_roles`, PR #21).
- [ ] Admin MFA recovery codes or a documented break-glass reset procedure.
- [ ] KYC queue with document preview, approve/reject notes, and bulk filters.
- [ ] Booking inspection: timeline, payments, provider, customer, override with
      mandatory reason.
- [ ] Role management UI with confirmation and audit.
- [ ] Content/security pages (terms, privacy, cancellation policy) in EN/TA.

**Exit:** every admin mutation is attributable to a user and visible in
`/admin/audit`.

### 1.5 Web polish and accessibility

- [ ] Tamil copy review by a native speaker; no untranslated keys.
- [ ] Responsive layouts for 360 px, keyboard navigation, focus states,
      reduced-motion.
- [x] Playwright browser suite for admin QR settlement, payment restore/switch,
      provider owner/member permissions, EN/TA copy, and navigation at 375 px
      and 390 px. API responses are mocked; this is not live payment
      integration.
- [x] Isolated GitHub Actions job installs Chromium with its system
      dependencies and runs `npm run test:e2e` on every PR; failures block the
      check and reports upload only on failure.
- [ ] Empty/error/loading states for every page.
- [ ] Location permission fallback with manual address entry around Coimbatore.
- [ ] PWA manifest and offline shell (no domain data cached as truth).

**Exit:** axe/contrast check clean on launch pages; booking works on a mid-range
Android phone.

### 1.6 Operations

- [x] Staging deployment hardening, deployment identity, and audited staging
      admin bootstrap (`0008_deployment_identity`, `docs/STAGING-OPERATIONS.md`,
      PR #19, PR #20; repository assets, not yet deployed).
- [x] Host-side encrypted PostgreSQL/Caddy Restic backup/restore tooling and
      local restore drill CI (`scripts/backup-*.sh`, `scripts/restore-drill.sh`,
      `docs/BACKUP-RESTORE.md`, PR #23; remote bucket not yet provisioned).
- [ ] Production deploy on a single host (Compose + Caddy) with backups,
      restore drill and log retention.
- [ ] Uptime checks for `/health/ready`; alert on 5xx rate and payment failures.
- [ ] Runbooks: rotate `JWT_SECRET` (invalidates sessions/MFA), rotate
      Razorpay keys, restore database, revoke a compromised admin.
- [ ] Rate-limit and body-size tuning under load.
- [ ] Privacy: data export/delete request procedure (vehicles/bookings retained
      where legally required).

**Exit:** a restore from backup is demonstrated; an incident has a named owner
and a written procedure.

---

## Phase 2 — Marketplace depth (Later)

- Real-time location tracking with Redis-backed presence and ETA.
- Chat between customer and provider (moderated, retained, no phone exposure).
- Scheduling windows, reschedule and no-show handling.
- Search ranking beyond distance/expertise: acceptance rate, recency,
  conversion; A/B guardrails.
- Favourites and repeat booking.
- Reviews with provider replies and abuse reporting.
- Dispute/ticket flow with evidence and admin resolution.
- Payout/settlement ledger: commission, GST/TDS treatment, payout batches,
  provider statements. Never simulated.
- Fleet accounts (server-backed) and warranty records, if validated with users.

---

## Phase 3 — Native mobile apps (In progress)

Two separate Expo/React Native applications share the existing API, contracts
and domain helpers. The Next.js app remains the Admin console. The foundation
ships in PR #6; delivery is sequenced in `docs/MOBILE-PRODUCTION-ROADMAP.md`.

- **Customer app** (`apps/mobile-customer`): native booking lifecycle —
  issue/service selection, real vehicle selection with shared plate validation,
  native map pin with service-area check, server-side estimate band, idempotent
  create, booking detail/lifecycle, server-fee cancellation, and hosted
  Razorpay checkout integration (PR #17). Live Razorpay sandbox E2E proof,
  live provider tracking and push delivery remain follow-ups.
- **Provider app** (`apps/mobile-provider`): Virtual Garage first, then
  mechanics and physical garages; offer accept/decline, job state transitions,
  availability, KYC identifiers, push offer alerts.
- Shared `packages/mobile-core`: typed API client, secure session (refresh token
  in Keychain/Keystore, access token in memory), i18n, theme and UI primitives.
- Platform decisions in `docs/decisions/ADR-0001` … `ADR-0007`: native platform,
  maps, session security, API caching, push/background, payments and New
  Architecture, and the native hosted checkout bridge.
- Later: biometric unlock, Tamil-first onboarding polish, additional cities
  behind configuration, and Google/Apple sign-in with fail-closed state
  validation.

---

## Phase 4 — Scale and intelligence (Later)

- Read replicas, connection pooling (PgBouncer), partitioned events/audit.
- Redis-backed WebSocket fan-out and presence at multi-region scale.
- Demand forecasting, dynamic dispatch, provider incentives.
- Fraud signals: payment/device/location anomalies, manual review queue.
- Analytics warehouse and cohort reporting (privacy-reviewed).

---

## Explicitly deferred

These are **not** planned for launch and have no schema or endpoints yet:
parts marketplace and sellers, fitment, orders, referrals, certifications,
charts component library, fleet localStorage demos, warranty local stores.
They return only with a validated user need and a tested server design.

---

## Cross-cutting definition of done

A feature is done when:

1. The server is authoritative for money, state and identity.
2. Expected failure modes return stable `error.code` values.
3. Business rules have unit tests; the lifecycle has an integration test.
4. Money is integer paise; no float rupees cross a boundary.
5. EN and TA strings both exist; Tamil is typed against English keys.
6. Authorization is explicit (role + ownership), not inferred from the body.
7. `make test`, `make lint`, `make typecheck`, `make build` and
   `make secret-scan` pass.
8. Docs (`V2-API-PLAN`, `V2-DATABASE-PLAN`, `MIGRATION-LOG`) are updated in the
   same commit.

---

## Launch gate (Phase 1 exit)

- Payment integrity proven with sandbox webhooks and replay.
- Reset/verification delivery works without exposing codes.
- Provider onboarding + KYC + search + accept works for all three kinds.
- Admin MFA and audit are active; overrides require a reason.
- WebSocket tracking works across workers or is explicitly single-worker with
  an operational constraint.
- Backups restore; monitoring alerts fire; runbooks exist.
- No critical/high issue from `docs/V1-ISSUES-AND-SECURITY.md` remains open.
