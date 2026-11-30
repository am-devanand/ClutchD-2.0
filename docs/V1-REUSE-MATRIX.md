# V1 Reuse Matrix

Each row names a V1 component or idea, where it lives in V1, the V2 decision,
and where the V2 implementation lives. "Ported" means behaviour was
re-implemented and tested in V2; no V1 files were copied verbatim. V1 remains
read-only.

Legend: **Ported** · **Redesigned** · **Deferred** · **Rejected**

| # | V1 item | V1 location (commit) | Decision | V2 location / reason |
| --- | --- | --- | --- | --- |
| 1 | Issue tags, expertise, service categories | `ClutchD-Frontend/src/lib/constants.js:49-92`; backend duplicates in `app/services/matching.py` | **Ported** as one canonical file | `packages/domain/taxonomy.json`; Python loader `apps/api/app/domain/taxonomy.py`; TS helpers `packages/domain/src/taxonomy.ts`; integrity test `packages/domain/tests/taxonomy.test.ts` |
| 2 | Indian plate parsing/formatting | `ClutchD-Frontend/src/lib/plateFormatter.js` | **Ported** | `packages/domain/src/plate.ts` (TS) and `apps/api/app/domain/plate.py`; tests `packages/domain/tests/plate.test.ts`, `apps/api/tests/test_plate.py` |
| 3 | Haversine distance | `ClutchD-Backend/backend/app/services/matching.py` | **Ported** | `apps/api/app/domain/geo.py`; `apps/api/tests/test_geo.py` |
| 4 | Provider score (distance + expertise) | `ClutchD-Backend/backend/app/services/matching.py` | **Redesigned** | `apps/api/app/domain/matching.py`: distance decay, expertise match, rating, availability; tests `test_matching.py` |
| 5 | Atomic offer accept with row lock | `ClutchD-Backend/backend/app/services/offer_service.py:161-223` | **Ported** (strongest V1 pattern) | `apps/api/app/services/bookings.py::accept_offer`; verified by `tests/test_booking_flow.py` and 409 paths |
| 6 | Offer expiry / decline | `offer_service.py`, `api/v1/offers.py` | **Ported** | `BookingOffer.expires_at`, `decline_offer`, `dispatch_offers`; offers exposed with `booking_id` for the console |
| 7 | Job status graph | `ClutchD-Backend/backend/app/services/job_service.py:18-32` | **Redesigned** (per-actor edges) | `apps/api/app/domain/booking_state.py`; tests `tests/test_booking_state.py` |
| 8 | Role checks for providers | `api/v1/deps.py:55-73` (`require_customer/mechanic/garage/admin`) | **Redesigned** | `apps/api/app/api/deps.py` + `require_roles`; multi-role `roles` table instead of a single `users.role` |
| 9 | KYC submit → admin review → verify | `api/v1/providers.py`, `api/v1/admin.py`; `AdminKYC` tests | **Ported** (flow), **redesigned** (model) | `apps/api/app/services/providers.py`, `ProviderKYCDocument`, admin review endpoints; web `/admin` |
| 10 | Admin audit log | `backend/app/models/audit_log.py`, `api/v1/audit.py` | **Ported** | `AuditLog` model; `admin._audit`; shown in `/admin` |
| 11 | Provider availability toggle | `api/v1/providers.py` PATCH | **Ported** | `Provider.available`; `PATCH /providers/{id}`; provider console |
| 12 | Provider location / search radius | `matching.py`, `providers.py` | **Ported** | `Provider.base_lat/lon`, `search_radius_km`, `/providers/search` |
| 13 | Vehicle CRUD + plate validation | `api/v1/vehicles.py`, `frontend/src/app/dashboard` | **Port/redesign** | `apps/api/app/api/v1/vehicles.py`, `models/vehicle.py`; redesigned web `/garage` |
| 14 | Issue estimate bands | Frontend constants | **Ported** into taxonomy | `issue_tags[].estimate_paise` in `taxonomy.json`; rendered in `/book` |
| 15 | Convenience fee, GST, night rate | `job_service.py:352-406` (`CONVENIENCE_FEE`, `GST_RATE`, `NIGHT_RATE_PER_KM`) | **Redesigned** | `apps/api/app/domain/pricing.py`: integer paise, IST clock, conditional cancellation; tests `test_pricing.py` |
| 16 | Razorpay order + signature verify + webhook | `api/v1/payments.py` | **Redesigned** (server amounts, raw body, amount check) | `apps/api/app/services/payments.py`; `tests/test_booking_flow.py` |
| 17 | QR / UPI deep link concept | `api/v1/payments.py:270-333` | **Redesigned** (admin/gateway confirmation only) | `payments.py::upi_uri`, `confirm_qr_admin`; web payment panel |
| 18 | Cash collection concept | `api/v1/payments.py:332-380` | **Redesigned** (provider-only confirmation) | `payments.py::confirm_cash`; provider console / booking page |
| 19 | Password reset flow | `api/v1/auth.py:281-390` | **Redesigned** (opaque hashed token, no echo) | `services/auth.py` reset token model; `AUTH_DEBUG_CODES` forbidden in production |
| 20 | Google OAuth | `api/v1/auth.py:157-286`; `frontend/src/lib/auth/firebaseAuth.js` | **Deferred** | V2 launches email/password + TOTP; OAuth returns later with mandatory state validation |
| 21 | Firebase push | `backend/app/core/firebase.py`, `push_service.py` | **Deferred** | `DeviceToken` model and endpoints reserved; delivery worker not built |
| 22 | JWT access/refresh + Redis blacklist | `backend/app/core/security.py`, `token.py` | **Redesigned** | `security.py` (PyJWT, access JTI/session id) + DB `auth_sessions` with rotation/family revocation; no blacklist dependency |
| 23 | Redis rate limiting | `backend/app/core/limiter.py` | **Ported** | `apps/api/app/core/limiter.py`; per-route limits on auth/payment writes |
| 24 | In-memory WebSocket manager | `backend/app/ws/manager.py` | **Deferred** (single-process only) | `apps/api/app/ws/manager.py` + `/ws/bookings/{id}`; documented limitation, Redis fan-out is roadmap |
| 25 | Job state notifications | `job_service.patch_job_status` notifications + WS | **Redesigned** | `BookingEvent` rows; WebSocket pushes snapshots; notification delivery deferred |
| 26 | Admin KYC/verification screens | `src/components/admin/KYCApproval.js`, `MechanicsManager.js`, `GaragesManager.js` | **Redesigned** (new UI) | `apps/web/src/app/admin/page.tsx` |
| 27 | Admin console statistics | `src/components/admin/AdminOverview.js` | **Redesigned** | `/admin/stats` + stat cards |
| 28 | Device token registration | `api/v1/device_tokens.py`, `models/device_token.py` | **Ported** (model/API) | `models/misc.py`, `me.py`; mobile shell deferred |
| 29 | Session list / revoke | `api/v1/auth.py` session endpoints | **Redesigned** | `auth_sessions` + `/me/sessions` |
| 30 | Full booking lifecycle test | Backend tests (offers, schedule) | **Ported as a stronger test** | `apps/api/tests/test_booking_flow.py`: lifecycle, payment listing, review duplicate |
| 31 | Error envelope `{detail}` | FastAPI default | **Redesigned** | `{error:{code,message,details}, request_id}` via `core/errors.py` |
| 32 | PostGIS GiST index on lat/lon | `migrations/versions/e4f5a6b7c8d9_gist_lat_lon.py` | **Ported without geoalchemy2** | `migrations/versions/0001_initial.py` functional GiST indexes; SQLite stays portable |
| 33 | Marketplace, sellers, fitment | `api/v1/marketplace.py`, `models/marketplace.py` | **Deferred** | Out of launch scope; not scaffolded |
| 34 | Fleet dashboard + localStorage demo | `src/app/dashboard/fleet/page.js:37-111` | **Rejected** | Demo data in production storage; V2 keeps the server as source of truth |
| 35 | Warranty/certification local stores | `src/lib/warrantyClaimsStore.js`, `certificationStore.js` | **Rejected** | Client-only records with no authority; revisit as server features |
| 36 | Payout ledger / escrow | `payout_service.py`, `admin/PayoutManager.js` | **Deferred** | V2 captures payments only; settlement is a documented later phase, never simulated |
| 37 | Disputes / tickets | `api/v1/tickets.py`, `models/dispute.py` | **Deferred** | Roadmap, after launch |
| 38 | Charts component library | `src/components/charts/*` | **Rejected** | Unused by launch path and heavy; V2 admin uses simple stats |
| 39 | Demo/Firebase auth fallback | `src/store/authStore.js:192-226` | **Rejected** | Fail-open session kept a user logged in after backend 401; V2 never does this |
| 40 | localStorage token persistence | `src/lib/tokenStore.js:1-121` | **Rejected** | V2 web uses httpOnly cookies; mobile will use secure storage + Bearer |
| 41 | Tracked `googleauth.txt` | repository root | **Rejected** | No credential files in V2; `scripts/scan-secrets.sh` enforces |
| 42 | Pytest fixtures with SQLite override | `backend/tests/conftest.py` | **Ported idea** | `apps/api/tests/conftest.py`: app factory + dependency override + SQLite file |
| 43 | Next.js app shell / theme | `src/app/layout.js`, `globals.css` | **Rejected layout**, new design | `apps/web/src/app/layout.tsx`, `globals.css` (paper/ink, terracotta, teal) |
| 44 | English-only UI | `src/lib/i18n*` absent | **Redesigned** | `src/locales/en.ts`, `ta.ts`, typed `I18nProvider`; locale cookie |
| 45 | Floating-rupee price display | Frontend `formatCurrency` | **Rejected** | `packages/domain/src/money.ts` + `src/lib/format.ts`; integer paise only |
| 46 | Offer push via Celery retry | `tasks/worker.py`, `offer_service` | **Deferred** | V2 dispatch is synchronous on booking create; worker/expiry is roadmap |
| 47 | Health endpoint | `backend/app/main.py` | **Ported** | `/health`, `/health/ready` |
| 48 | Alembic async env | `backend/migrations/env.py` | **Ported idea** | `apps/api/migrations/env.py`, async engine, `compare_type` |
| 49 | Admin role guard | `api/v1/admin.py` router dependency | **Ported** | `admin.router` with `require_roles("admin")` + MFA claim check |
| 50 | Review once per booking | `api/v1/reviews.py` | **Ported** | `services/bookings.add_review` returns 409 on duplicate; test covers it |

## Reuse rules applied

1. **Behaviour, not code.** Every ported item was re-expressed in TypeScript or
   Python with tests; no V1 file was copied wholesale.
2. **One source of truth.** Vocabulary that existed in three places in V1 is
   now `taxonomy.json`, loaded by both runtimes.
3. **No client authority.** Anything V1 let the browser decide (amounts,
   status, payment success) is server-owned in V2.
4. **No demo data in production paths.** Fleet/warranty local stores and demo
   auth were rejected outright.
5. **Every port is tested.** See the test files named above; results are
   recorded in `MIGRATION-LOG.md`.
