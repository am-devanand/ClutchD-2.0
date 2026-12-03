# Migration Log

Append-only record of what changed, why, and what was actually verified. “Pass”
means the command was run in this repository and produced the stated result.
No V1 repository was modified, forked or pushed to.

---

## 2026-11-30 — Foundation

### 1. Reference review (read-only)

- Frontend `dharaneesh-sys/ClutchD-Frontend` at `6572e03`.
- Backend `dharaneesh-sys/ClutchD-Backend` at `e65e67e`.
- Findings written to `docs/V1-COMPLETE-AUDIT.md`,
  `docs/V1-ISSUES-AND-SECURITY.md` and `docs/V1-REUSE-MATRIX.md`.
- No V1 files, `.env` files or credentials were copied. The V1 trees were not
  modified.

### 2. Repository and stack

- Created the private GitHub repository `am-devanand/ClutchD-2.0` (empty; no
  commits pushed from this work). Local default branch will be `main`.
- Monorepo: `apps/web`, `apps/api`, `apps/mobile` (reserved),
  `packages/domain`, `packages/contracts`, `infra`, `scripts`, `docs`,
  `.github`.
- Stack: Next.js `16.2.3`, React `19.2.4`, Tailwind 4, TypeScript; FastAPI,
  async SQLAlchemy 2, PostgreSQL 16 + PostGIS 3.4, Redis; Python `>=3.11`.
- No V1 UI layout was reused; the web interface is a new paper/ink design.

### 3. Shared domain

- `packages/domain/taxonomy.json` is the single source for issue tags,
  services, expertise, statuses and EN/TA labels.
- Added pure TypeScript helpers for taxonomy, money, plate and types.
- Python loaders mirror the same JSON; no duplicate vocabulary.
- Tests: `packages/domain` **22/22 pass** (`node --test tests/*.test.ts`).

### 4. API foundation

- Auth: Argon2id, JWT access tokens, opaque refresh tokens stored as SHA-256
  hashes with rotation and family revocation, httpOnly cookies, CSRF
  double-submit + Origin checks, admin TOTP MFA.
- Models: users/roles/sessions, unified providers with memberships/expertise/
  services/KYC and type-specific details, vehicles, bookings/offers/events,
  payments, reviews, notifications, device tokens, audit log, outbox.
- Domain: pricing (integer paise, GST 18%, day/night distance rate, conditional
  cancellation), booking state machine with per-actor edges, deterministic
  matching, haversine, plate normalisation.
- Services/routers: auth, me, catalog, providers, vehicles, bookings/offers,
  payments, admin, WebSocket tracking, health.
- Alembic `0001_initial` with functional PostGIS GiST indexes guarded by
  dialect so SQLite tests remain portable.
- Tests: **67/67 pass** (`cd apps/api && .venv/bin/pytest -q`; 2 third-party
  deprecation warnings). Includes a cash-confirmation test that the customer is
  rejected and only the assigned provider can capture.

### 5. Web application

- Next.js App Router, client pages for landing, login, register, dashboard,
  garage, book, bookings, booking detail, provider console, admin console.
- Cookie-based session (`/me` restore, no localStorage tokens), API client with
  one 401 refresh retry, CSRF header, EN/TA dictionaries, INR/paise formatting.
- Tests: **9/9 pass** (`cd apps/web && node --test tests/*.test.ts`).
- Production build: **pass** (`npm run build`, Next.js 16.2.3 Turbopack,
  11 routes, standalone output at `.next/standalone/apps/web/server.js`).

### 6. Infrastructure and tooling

- `apps/api/Dockerfile` (Python 3.11 slim, non-root), `apps/web/Dockerfile`
  (multi-stage Next standalone, non-root).
- `infra/docker-compose.yml`: PostGIS, Redis, one-shot migration, API, web,
  Caddy; healthchecks; no secrets baked in.
- `infra/Caddyfile`: single TLS origin routing `/api/*` and `/ws/*` to the API.
- `infra/systemd/`: hardened API, web and target units.
- `Makefile`: install/dev/migrate/test/lint/typecheck/build/docker/secret-scan.
- CI: ruff + pytest, web typecheck + domain/web tests + build, secret scan.
- Secret scan: **pass** (`bash scripts/scan-secrets.sh`, no values printed).
- Lint: **pass** (`ruff check app tests`). Typecheck: **pass** (`tsc --noEmit`).

### 7. Decisions and why

| Decision | Reason |
| --- | --- |
| Clean repo, no V1 history | V1 remains read-only; no inherited secrets or dead code |
| TypeScript in V2 (V1 was JSX) | Contract and money/state safety across web and packages |
| Canonical JSON taxonomy | V1 duplicated vocabulary in three places and drifted |
| Unified `providers` + `role_assignments` | One account must hold mechanic, VG and physical garage capabilities |
| Integer paise everywhere | V1 used floats and ad-hoc rounding (P-6) |
| Server-owned pricing and payment amount | V1 let clients choose amounts (P-2) |
| Per-actor state machine | V1 let customers complete jobs (P-3) |
| Opaque rotating refresh tokens | V1 stored tokens in localStorage and used a Redis blacklist |
| httpOnly cookies + CSRF for web | XSS-safe sessions; Bearer reserved for mobile |
| PostGIS functional indexes, no geoalchemy2 types | Keeps SQLite tests portable while using geography in PostgreSQL |
| Fake gateway only outside production | Production config refuses `PAYMENT_GATEWAY=fake` |
| OAuth, push, payouts, marketplace deferred | Not needed for launch; avoid half-built security-sensitive paths |

### 8. Defects closed (details in `V1-ISSUES-AND-SECURITY.md`)

- P-1 unconditional cancellation fee → conditional policy.
- P-2 client payment amount → server quote.
- P-3 customer completion → actor-restricted transitions.
- P-4 simulated QR → gateway/admin confirmation only.
- P-5 customer cash confirmation → provider-only.
- A-1 reset code echo → hashed token + generic response.
- A-3 localStorage/logged tokens → httpOnly cookies, hashed refresh, no token
  logging.
- A-4 single role → additive roles + unified providers.
- O-1 test-less backend CI → full CI gate.
- O-4 tracked credential file → ignore rules + secret scan.

### 9. Verified command results

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q` | 67 passed, 2 warnings |
| `cd packages/domain && node --test tests/*.test.ts` | 22 passed |
| `cd apps/web && node --test tests/*.test.ts` | 9 passed |
| `cd apps/api && .venv/bin/ruff check app tests` | All checks passed |
| `npm run typecheck` | pass |
| `npm run build` | pass; 11 routes; standalone output present |
| `bash scripts/scan-secrets.sh` | No obvious credentials found |

### 10. Not done / open

- No production deployment and no push to GitHub from this work.
- No real Razorpay sandbox run; only the fake gateway is exercised by tests.
- No email/SMS delivery; reset delivery is a stub.
- No Redis WebSocket fan-out; manager is single-process.
- No payout/settlement ledger, push delivery, OAuth, marketplace, fleet or
  warranty tables.
- Next.js build output was produced before the initial commit; `output:
  "standalone"` is enabled and verified, but the Docker image itself was not
  built in this session.

---

## 2026-12-01 — PostgreSQL migration bootstrap

Branch `fix/postgres-migration-bootstrap` (not pushed).

### Changed

- `apps/api/migrations/versions/0001_initial.py`
  - `CREATE EXTENSION postgis` stays first; the two functional GiST indexes now
    run at the end of `upgrade()`, after `providers` and `bookings` exist.
  - `provider_expertise` unique constraint renamed to
    `provider_expertise_unique` (it shared its table's name).
  - `downgrade()` removes the application tables and their GiST indexes but
    leaves the database-level PostGIS extension installed; it may have been
    provisioned by a DBA or be shared with other schemas, so ClutchD never
    drops it and never uses `CASCADE`.
- `apps/api/app/models/provider.py`: same constraint rename in `__table_args__`.
- `apps/api/migrations/env.py`: `include_object` filter for `spatial_ref_sys`
  and `ix_providers_geog` / `ix_bookings_geog`, so `alembic check` no longer
  reports them as drift.
- `apps/api/tests/test_migrations_postgres.py`: PostgreSQL-only regression tests
  (upgrade → check → downgrade → re-upgrade, index usability, extension
  retention). Skipped unless `TEST_POSTGRES_URL` is set; `REQUIRE_POSTGRES=1`
  turns a missing URL into a failure for `make verify-migrations`.
- `apps/api/tests/conftest.py`: `pytest_report_header` states which engine each
  test group used and redacts passwords via `URL.render_as_string()`
  (`hide_password=True`). `apps/api/pyproject.toml`: `postgres` marker.
- `.github/workflows/ci.yml`: `migrations` job on `postgis/postgis:16-3.4`
  running the whole lifecycle plus the regression tests. It installs the
  PostgreSQL client explicitly and compares the table set instead of a brittle
  exact count.
- `Makefile`: `make verify-migrations` fails with an instruction when
  `TEST_POSTGRES_URL` is unset and never reports success for skipped tests.

### Why

- `alembic upgrade head` failed on PostgreSQL from an empty database:
  `UndefinedTableError: relation "providers" does not exist` on
  `CREATE INDEX ix_providers_geog`. SQLite never caught it because the tests
  build the schema with `Base.metadata.create_all`, and the Docker Compose
  `migrate` service had never been run against a fresh cluster.
- With the ordering fixed, the next failure was
  `DuplicateTableError: relation "provider_expertise" already exists`: a
  constraint named after its table collides in PostgreSQL's shared namespace.
- `alembic check` reported `spatial_ref_sys` and both GiST indexes as drift, so
  the documented "drift check must be clean" gate could never pass.

### Verified

| Command | Result |
| --- | --- |
| `alembic upgrade head` on a fresh PostgreSQL 18.7 + PostGIS 3.6.4 database (local isolated cluster) | exit 0, 21 application tables, stamp `0001_initial` |
| Full upgrade/check/downgrade/re-upgrade lifecycle on PostgreSQL 16.4 + PostGIS 3.4.3 (independent Freebuff review, matching the CI target `postgis/postgis:16-3.4`) | passed |
| `alembic check` | exit 0, no drift |
| `alembic downgrade base` | exit 0; only `alembic_version` and `spatial_ref_sys` left; `postgis` extension retained |
| `alembic upgrade head` after the downgrade, then `alembic check` | exit 0, exit 0 |
| `TEST_POSTGRES_URL=… pytest -q tests/test_migrations_postgres.py` | 2 passed |
| `TEST_POSTGRES_URL=… make verify-migrations` | 2 passed |
| `make verify-migrations` without `TEST_POSTGRES_URL` | non-zero, prints instruction, suite not run |
| `.venv/bin/pytest -q` (SQLite) | 67 passed, 2 skipped |
| `.venv/bin/ruff check app tests` | All checks passed |
| `alembic upgrade head` against SQLite | exit 0, 21 application tables |

### Open

- No V2 database had ever been deployed at `0001_initial` (the migration could
  not complete on PostgreSQL), so the initial revision was corrected in place
  instead of adding a forward migration.
- The CI job itself has not run on GitHub from this session; it was validated
  locally against an equivalent disposable server and its YAML was parsed.

---

## 2026-12-01 — Payment integrity (P0-2)

### Changed

- Added forward migration `0002_payment_integrity` after `0001_initial`:
  repairs legacy duplicate active payments and duplicate gateway ids, replaces
  the non-unique gateway indexes with partial unique indexes, adds the partial
  unique active/settled index on `payments.booking_id`, and creates
  `payment_webhook_events`.
- `services/payments.py`: booking-first/payment-second row locks with
  `populate_existing`, idempotent intent reuse and conflicts, conditional
  `UPDATE ... WHERE status IN ('created','pending')` capture, stale
  amount/currency rejection, second-settlement block, late/duplicate gateway
  capture persisted as `refund_pending` with a `payment.refund_required`
  outbox event, and webhook dedupe by `x-razorpay-event-id`.
- `services/bookings.py`: cancellation locks the booking and invalidates open
  `created`/`pending` intents in the same transaction.
- `api/v1/payments.py`: webhook event-id header, `503` for retryable events,
  commit-before-error mapping for recorded capture conflicts, and commit-time
  unique-race handling.
- Web booking page sends a fresh `crypto.randomUUID()` `Idempotency-Key` per
  payment attempt.
- Tests: `tests/test_payment_integrity.py` (SQLite) and
  `tests/test_payments_postgres_concurrency.py` (independent PostgreSQL
  sessions). Migration tests and CI table set now include
  `payment_webhook_events`.
- Docs: final lifecycle, retry behaviour, webhook handling and the explicit
  refund limitation recorded in `V2-DATABASE-PLAN.md` and `V2-API-PLAN.md`.

### Why

Independent review P0-2 found that a booking could hold multiple active
intents, more than one could be captured, capture did not re-check the invoice,
cancellation did not invalidate intents, and duplicate webhooks could repeat
side effects. The changes make the payment lifecycle transactional, idempotent
and serialised against cancellation.

### Verified

| Command | Result |
| --- | --- |
| `.venv/bin/ruff check app tests` | All checks passed |
| `.venv/bin/pytest -q` (SQLite) | 85 passed, 9 skipped (PostgreSQL-only tests) |
| `TEST_POSTGRES_URL=… pytest -q tests/test_migrations_postgres.py` | 3 passed |
| `TEST_POSTGRES_URL=… pytest -q tests/test_payments_postgres_concurrency.py` | 6 passed |
| `alembic upgrade head` on a fresh SQLite database | reached `0002_payment_integrity` |
| `alembic check` on that database | No new upgrade operations detected |
| `make secret-scan` | No obvious credentials found |
| `npm run typecheck` | passed |
| `npm run build` (with `NEXT_PUBLIC_API_URL`) | passed |
| `npm --workspace @clutchd/web run test` | 9 passed |
| `npm --workspace @clutchd/domain run test` | 22 passed |

### Open

- Refunds are not executed. Late, duplicate or mismatched gateway charges are
  persisted as `refund_pending` with gateway identifiers and a durable outbox
  event; an operator/worker must perform and record the actual refund.
- The CI workflow has not run on GitHub from this session; it was validated
  locally against the disposable PostgreSQL server.

---

## 2026-12-01 — Payment integrity review corrections (P0-2)

### Changed

- Rewrote the still-unreleased `0002_payment_integrity` data repair:
  - one strongest legitimate captured payment per booking is kept;
  - additional captured payments become `refund_pending` (never `failed`) with
    `failure_reason = legacy_duplicate_capture` and a durable
    `payment.refund_required` (or `payment.reconciliation_required` when the
    gateway payment id is shared) outbox event preserving payment, booking,
    gateway order/payment ids, expected amount, currency and
    `refund_executed: false`;
  - only `created`/`pending` duplicates are demoted to `failed`;
  - duplicate gateway identifiers are cleared only after a
    `payment.gateway_id_conflict` event records the original id and both
    database references; captured status is never changed and no refund is
    implied.
- Added `payments.gateway_amount_paise`, `gateway_currency`,
  `gateway_captured_at` and `manual_reconciliation_required`, plus CHECK
  constraints for payment status/method and webhook status.
- Capture now persists gateway-reported amount, currency, ids and timestamp
  before deciding to accept or reject, including amount/currency mismatches.
  Refund/reconciliation outbox payloads use the actual gateway values with the
  expected invoice values alongside; legacy unknowns are marked
  `amount_source: "invoice_expected"` and require manual reconciliation.
- A settled payment receiving a different gateway payment id now queues the
  extra charge instead of silently ignoring it (e.g. cash confirmed first, then
  a real gateway webhook). A manual cash/QR confirmation after a gateway
  settlement is rejected instead of appearing successful.
- Cash and admin-QR confirmations are attributed to the acting
  provider/admin user in `audit_logs` and `booking_events`.
- `Idempotency-Key` is validated as 1–80 printable ASCII and returns
  `422 invalid_idempotency_key` otherwise.
- Stale active intents are cancelled and re-minted when the booking invoice
  changes; explicit key reuse with a different amount still returns 409.
- `CaptureConflict.retry` was removed: recorded conflicts are terminal for the
  webhook event, unrecorded ones stay retryable. Signed malformed webhooks are
  now `ignored` with a `payment.webhook_malformed` outbox signal instead of
  retrying forever. Non-ASCII signature headers are rejected safely.
- Documented the accepted Razorpay order-creation lock duration (10s timeout)
  and the unpaid orphan-order reconciliation strategy.
- Updated `V2-DATABASE-PLAN.md`, `V2-API-PLAN.md` and `V2-ROADMAP.md` for the
  new evidence columns, CHECK constraints, idempotency validation, webhook
  terminal outcomes and reconciliation events.
- Tests: PostgreSQL migration regressions for two captured legacy payments and
  a cross-booking duplicate gateway id; PostgreSQL concurrency regressions for
  duplicate webhook delivery, cash-versus-webhook, both barrier-forced
  cancellation/capture orderings, exact amount/currency outbox payloads,
  duplicate gateway id across bookings and an oversized idempotency key.

### Why

The independent P0-2 review found that the first implementation demoted
additional captured payments to `failed` (losing evidence of collected money),
cleared conflicting captured gateway ids without durable references, discarded
the gateway-reported amount/currency, and left several smaller integrity gaps
around auditing, idempotency validation, malformed webhooks, stale intents and
race tests.

### Verified

| Command | Result |
| --- | --- |
| `.venv/bin/ruff check app tests migrations/versions/0002_payment_integrity.py` | All checks passed |
| `.venv/bin/pytest -q` (SQLite) | 96 passed, 18 skipped, 2 warnings |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q` | 114 passed, 2 warnings |
| `… pytest -q tests/test_migrations_postgres.py` | 5 passed |
| `… pytest -q tests/test_payments_postgres_concurrency.py` | 13 passed |
| `alembic upgrade head` on a fresh SQLite database | reached `0002_payment_integrity` |
| `alembic check` on that database | No new upgrade operations detected |
| `make secret-scan` | No obvious credentials found |
| `npm run typecheck` | passed |
| `NEXT_PUBLIC_API_URL=… npm run build` | passed |
| `npm --workspace @clutchd/web run test` | 9 passed |
| `npm --workspace @clutchd/domain run test` | 22 passed |

### Open

- Refunds are still not executed. Additional/late/mismatched charges are
  persisted with the actual gateway amount and durable outbox work; an
  operator/worker must perform and record the refund.
- Razorpay order creation still happens under the booking lock. The 10s bound
  and orphan-order reconciliation path are documented; removing the lock would
  require a two-phase payment state and is deliberately out of scope.
- The CI workflow has not run on GitHub from this session; it was validated
  locally against the disposable PostgreSQL server.

---

## 2026-12-02 — P0-2 final corrections after independent review

### Changed

- `apps/api/app/services/payments.py`: preserve a second real gateway charge on
  an already `refund_pending`/`refunded` payment as its own durable extra-charge
  event, without overwriting the original gateway id, amount, currency or
  capture timestamp; key refund/reconciliation instructions by gateway charge;
  record an audit log and `payment.manual_settlement_conflict` outbox event when
  cash is collected after a gateway settlement.
- `apps/api/app/models/misc.py`: add nullable `outbox_events.dedupe_key` with a
  partial unique index; fix CHECK constraint suffixes so the naming convention
  produces `ck_payments_status_valid`, `ck_payments_method_valid` and
  `ck_payment_webhook_events_status_valid` without doubling the prefix.
- `apps/api/migrations/versions/0002_payment_integrity.py`: use `op.f(...)` for
  CHECK names; add `dedupe_key` and `uq_outbox_events_dedupe_key`; emit a
  `payment.reconciliation_required` event for retained legacy gateway captures
  whose real gateway amount is unknown or differs from the invoice, without
  inventing an amount.
- `apps/api/app/api/v1/admin.py`: add read-only
  `GET /api/v1/admin/payments/reconciliation` for the authorized reconciliation
  queue.
- `apps/api/tests/test_payment_integrity.py`,
  `apps/api/tests/test_payments_postgres_concurrency.py`,
  `apps/api/tests/test_migrations_postgres.py`: add the review's mandatory
  regressions, including migration-built concurrency schema and exact CHECK
  names.
- `docs/V2-DATABASE-PLAN.md`, `docs/V2-API-PLAN.md`, `docs/V2-ROADMAP.md`:
  document per-charge dedupe, the second-charge rule, the cash-conflict
  evidence, the admin queue and the reconciliation SQL.

### Why

The independent review found that a different gateway charge arriving on a
`refund_pending` row was silently acknowledged, refund instructions could be
duplicated by `payment.captured` + `order.paid` or concurrent deliveries,
legacy `manual_reconciliation_required` rows were invisible, rejected cash
collections left no durable evidence, and PostgreSQL CHECK names were doubled
by the naming convention. Concurrency tests also built the schema from model
metadata instead of the deployed migrations.

### Verified

| Command | Result |
| --- | --- |
| `.venv/bin/ruff check app tests` | All checks passed |
| `.venv/bin/pytest -q` (SQLite) | 100 passed, 23 skipped, 2 warnings |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q` | 123 passed, 2 warnings |
| `… pytest -q tests/test_migrations_postgres.py` | 7 passed |
| `… pytest -q tests/test_payments_postgres_concurrency.py` | 16 passed |
| SQLite `alembic upgrade head` / `check` / `downgrade base` / re-upgrade | reached `0002_payment_integrity`; no drift |
| PostgreSQL migration roundtrip + exact CHECK names | passed |
| `make secret-scan` | No obvious credentials found |
| `git diff --check` | clean |

### Open

- Refunds are still not executed; the new instructions only make the required
  work durable and visible.
- Razorpay order creation still happens under the booking lock, unchanged from
  the previous entry.
- The CI workflow has not run on GitHub from this session.

---

## 2026-12-02 — P0-2 corrections F, G, H

### Changed
- `apps/api/app/services/payments.py`: manual cash/QR confirmation against a
  `refund_pending`/`refunded` payment now records an audit row plus a
  `payment.manual_settlement_conflict` outbox event with reason
  `payment_awaiting_refund` and raises a committed 409 instead of returning
  success. The existing gateway-settlement conflict path shares the same
  helper. `_add_outbox_once` now uses dialect-native
  `INSERT ... ON CONFLICT DO NOTHING` against
  `uq_outbox_events_dedupe_key`, so only a dedupe duplicate is idempotent and
  unrelated integrity errors propagate.
- `apps/api/app/api/v1/admin.py`: the reconciliation endpoint exposes
  manual-settlement conflict instructions alongside refund/reconciliation rows.
- `docs/V2-DATABASE-PLAN.md`: the operator SQL is outbox-first (refund
  instructions remain visible even when the payment is still `captured`), with
  a separate query for legacy flagged payments that have no instruction.
- `apps/api/tests/test_payment_integrity.py`,
  `apps/api/tests/test_payments_postgres_concurrency.py`: regressions for F, G
  and H, including concurrent PostgreSQL sessions and the documented SQL.

### Why
The final independent review found that a manual collection against money
already awaiting a refund could return HTTP 200 without evidence, the
documented reconciliation query missed refund instructions attached to
captured payments, and `_add_outbox_once` treated every integrity error as an
idempotent duplicate.

### Verified

| Command | Result |
| --- | --- |
| `.venv/bin/ruff check app tests` | All checks passed |
| `.venv/bin/pytest -q` (SQLite) | 110 passed, 28 skipped, 2 warnings |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q` | 137 passed, 2 warnings |
| `… pytest -q tests/test_migrations_postgres.py` | 7 passed |
| `… pytest -q tests/test_payments_postgres_concurrency.py` | 21 passed |
| `make secret-scan` | No obvious credentials found |
| `git diff --check` | clean |

### Open
- Refunds are still not executed; the instructions remain durable work for an
  operator/worker.
- The branch is intentionally uncommitted and unpushed for another read-only
  review.

---

## 2026-12-03 — Manual QR settlement reference (0003)

### Changed

- Added forward migration `0003_manual_qr_reference` after
  `0002_payment_integrity`. It adds one nullable column,
  `payments.manual_reference VARCHAR(120)`. It does not backfill, index,
  constrain, rename or otherwise alter any existing column.
- `services/payments.py`: an admin QR confirmation passes the verified bank/UPI
  reference into `capture(..., manual_reference=...)`, which persists it only
  for a non-gateway (manual) settlement. The settlement keeps
  `confirmed_by="admin_qr"` and audit action `payment.qr_confirmed`.
- A repeated QR confirmation with the same reference remains idempotent. A
  different reference against an already-settled payment is recorded as a
  `payment.manual_settlement_conflict` outbox event with reason
  `duplicate_manual_settlement` and rejected with `409`; the original
  reference is never overwritten.
- The admin reconciliation payload exposes `manual_reference` next to the
  gateway identifiers and reconciliation flags.
- `manual_reference` is deliberately separate from `gateway_payment_id`.
  Gateway refunds and reconciliation continue to use only the Razorpay
  identifiers, so a bank/UPI reference can never be mistaken for, or used to
  trigger, a gateway refund.

### Why

QR/UPI intents are settled by an admin after checking the transfer outside the
application. Before `0003`, the verified reference had no durable field, so the
only persisted settlement evidence was the generic status and audit row. Storing
it separately from the gateway id keeps manual evidence available for review
without weakening the rule that only a real gateway charge may drive a gateway
refund.

### Verified

| Command | Result |
| --- | --- |
| `.venv/bin/ruff check app tests` | All checks passed |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py tests/test_payments_postgres_concurrency.py` | 34 passed (8 migration, 26 concurrency) |
| `TEST_POSTGRES_URL=… .venv/bin/pytest -q` | 157 passed, 0 skipped, 3 warnings |
| `TEST_POSTGRES_URL=… make test` | API 157, domain 31, web 94 passed; 0 failed, 0 skipped |
| `alembic upgrade head` on a fresh disposable PostgreSQL 16.4 + PostGIS 3.4.3 database | exit 0; stamp `0003_manual_qr_reference`; column is `character varying(120)` and nullable |
| `alembic downgrade 0002_payment_integrity`, then `upgrade head` and `alembic check` | exit 0; only `manual_reference` removed, then restored; no drift |
| `make lint`, `make secret-scan`, `make typecheck`, `make build` | exit 0 |
| `git diff --check` | clean |

The disposable PostgreSQL server used for these runs was created for this
verification and has since been destroyed; it is not available to future
sessions. Playwright checks run against mocked API responses, and no real
Razorpay capture or refund was exercised.

### Open

- There is intentionally no uniqueness constraint on `manual_reference`.
  Same-payment repeats are handled by the service; detecting the same UTR
  across different payments still requires operator review.
- Refunds are still not executed. This column is evidence only and must never
  be used to issue a gateway refund.

---

## Template for future entries

```
## YYYY-MM-DD — <milestone>

### Changed
- …

### Why
- …

### Verified
| Command | Result |
| --- | --- |
| … | … |

### Open
- …
```

Rules: never rewrite an old entry; append corrections with a date. Record the
exact command and result. If a test was skipped or failed, say so.
