# V1 Complete Audit

**Status:** read-only review, completed before any V2 code was written.
**Frontend snapshot:** `dharaneesh-sys/ClutchD-Frontend` at `6572e03`.
**Backend snapshot:** `dharaneesh-sys/ClutchD-Backend` at `e65e67e`.
Both working trees were clean at review time. Neither repository was modified,
forked or pushed to.

This document records what V1 actually contains. Defects are catalogued with
severity and fixes in [`V1-ISSUES-AND-SECURITY.md`](./V1-ISSUES-AND-SECURITY.md);
reuse decisions live in [`V1-REUSE-MATRIX.md`](./V1-REUSE-MATRIX.md).

---

## 1. Product surface

V1 tries to be several products at once:

- a customer marketplace for mechanics and garages,
- a garage/"Virtual Garage" dashboard,
- a fleet dashboard with offline demo data,
- a parts marketplace with sellers and fitment,
- an admin console for KYC, disputes, payouts, warranties and certifications.

The launch-critical path is narrow: **create a vehicle → describe a problem →
receive provider offers → accept → track status → finalise price → pay →
review**. V2 narrows the product to that path plus provider and admin tooling;
the marketplace/fleet/warranty surface is deferred.

### Frontend shape

- Next.js `16.2.3`, React `19.2.4`, JavaScript only (no TypeScript).
- App Router under `src/app`: `admin`, `auth`, `dashboard`, `marketplace`,
  plus a marketing root page.
- Zustand stores (`src/store`) with `persist` middleware; axios client in
  `src/lib/api.js`; custom token store in `src/lib/tokenStore.js`.
- Firebase client SDK for Google sign-in and push.
- Vitest unit tests (14 files) and Playwright e2e.

### Backend shape

- FastAPI `0.115.6`, SQLAlchemy 2 async, `asyncpg`, Alembic, PostgreSQL with
  `geoalchemy2`/PostGIS.
- Redis for rate limiting, OAuth state, reset codes and token blacklist;
  Celery worker for background assignment and payouts.
- Routers under `backend/app/api/v1` (auth, jobs, service, payments, offers,
  providers, admin, fleet, marketplace, tickets, …).
- Firebase Admin for push; Razorpay for payments; SMTP for reset mail.

---

## 2. Launch-path trace (verified)

1. **Signup/login** — `backend/app/api/v1/auth.py`; JWT access + refresh
   tokens, tokens also returned in the JSON body
   (`auth_response`, referenced from `oauth_google` at line 286).
2. **Create request** — `POST /service/request`
   (`backend/app/api/v1/service.py:23`), stored in `jobs`.
3. **Dispatch** — offer fan-out in `backend/app/services/offer_service.py`;
   providers accept atomically with `SELECT … FOR UPDATE`
   (`offer_service.py:203-223`). This is the strongest part of V1.
4. **Status updates** — `PATCH /service/request/{job_id}/status`
   (`backend/app/api/v1/service.py:30-46`) calls
   `job_service.patch_job_status` with no role check.
5. **Price finalisation** — provider enters a service amount;
   `finalize_job_price` (`backend/app/services/job_service.py:359-417`) adds
   fees and GST as floats.
6. **Payment** — `POST /payments/create` accepts an arbitrary client amount
   (`backend/app/api/v1/payments.py:79-121`); `POST /payments/verify`
   (`payments.py:141-198`) marks the job completed.
7. **Review** — `backend/app/api/v1/reviews.py`.

Every step exists, but steps 4–6 trust the caller in ways that break the
business model (see the issues document).

---

## 3. Data model observations

- Separate `users`, `mechanics`, `garages` tables; a human cannot be a
  mechanic and a garage without two accounts. `role` is a single string on
  `users` (`backend/app/models/enums.py`).
- Jobs reference `assigned_mechanic_id` / `assigned_garage_id` as nullable
  foreign keys plus `assigned_type`; the provider abstraction is duplicated
  across services and routers.
- Money columns are `Float` (e.g. `job.service_amount`, `job.total_amount` in
  `backend/app/models/job.py`), with display rounding done ad hoc.
- PostGIS is present through `geoalchemy2` columns and a GiST migration
  (`backend/migrations/versions/e4f5a6b7c8d9_gist_lat_lon.py`), but most
  distance checks fall back to haversine in Python.
- Alembic history is long and partly hand-edited; several migrations add
  columns for admin features that are not exercised by tests.

## 4. Tests and CI

- Backend has 20 test files covering offers, KYC, chat, fleet, device tokens,
  matching, scheduling, push and marketplace.
- Backend CI (`.github/workflows/ci.yml` at `e65e67e`) installs requirements
  and runs only `python -m compileall app/ -q` — **no pytest, no lint, no
  migration check**.
- Frontend CI runs lint, Vitest, build and Playwright with
  `NEXT_PUBLIC_DEMO_MODE=true`, i.e. the e2e suite exercises demo paths, not a
  real API.
- No test covers payment amount integrity, QR settlement, cancellation-fee
  rules, role authorization on status changes, OAuth state, or reset-code
  delivery.

## 5. Code quality / operability

- Long route modules mix HTTP concerns with business rules; `admin.py` and
  `payments.py` are each hundreds of lines.
- In-memory WebSocket manager (`backend/app/ws/manager.py:8-13`) only works in
  a single process; V1 also runs Uvicorn workers and Celery, so pushes are
  lost across processes.
- `assign_job_auto` remains in `job_service.py:77` with a comment admitting it
  is orphaned (`job_service.py:67-70`), but the dead code and its tests remain.
- Debug logging prints WebSocket headers and token prefixes
  (`backend/app/main.py:274-298`).
- The frontend ships a tracked `googleauth.txt`; `.env.local` exists locally
  and is ignored. Secret hygiene depends on every developer remembering the
  rule.
- Demo/offline paths (`src/app/dashboard/fleet/page.js:37-111`,
  `src/store/authStore.js:192-226`) can keep a "Firebase" user logged in when
  the backend rejects the session.

## 6. What V1 got right

These are the foundations worth preserving, in full detail in the reuse matrix:

- The offer/accept concurrency design (`SELECT … FOR UPDATE` on the job).
- KYC submission → admin review → provider verification flow.
- Issue/service/expertise vocabulary (needs one canonical copy, not three).
- Indian plate parsing and display behaviour.
- Haversine distance and issue→expertise matching intent.
- Night-rate, convenience-fee and GST concepts (not their implementation).
- Admin audit log concept.
- Provider location/availability and offer expiry.

## 7. Launch blockers found

| # | Blocker | Impact |
| --- | --- | --- |
| 1 | Client controls payment amount | Underpayment / free service |
| 2 | Customer can mark a job completed | Payment bypass |
| 3 | Cancellation fee added to every invoice | Overcharging |
| 4 | QR "paid" is simulated (8 s) and not linked to settlement | False payment confirmation |
| 5 | Customer can record cash as paid | Collusion / revenue loss |
| 6 | OAuth CSRF state fails open | Login CSRF |
| 7 | Reset code returned in API response when SMTP is absent | Account takeover |
| 8 | Tokens persisted in localStorage and logged | Session theft |
| 9 | WebSocket state is per-process | Broken tracking under workers |
| 10 | Backend CI never runs tests | Regressions ship silently |

## 8. Verdict

V1 is a broad, feature-rich prototype with a sound marketplace core and weak
boundaries around money, identity and state. A clean rebuild is justified, but
most domain vocabulary and several workflows can be carried over — with tests
and explicit authorization this time.
