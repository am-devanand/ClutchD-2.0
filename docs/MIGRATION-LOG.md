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

## 2026-12-03 — Manual UPI reference uniqueness and bounded webhook retries

### Changed

- Added forward migration `0004_manual_reference_retry` after
  `0003_manual_qr_reference`. It adds:
  - `payments.manual_reference_normalized VARCHAR(120)`, nullable, holding the
    canonical form of the operator-entered reference while
    `payments.manual_reference` keeps the original text exactly as typed;
  - `payment_webhook_events.attempts INTEGER NOT NULL DEFAULT 0` and
    `payment_webhook_events.last_seen_at TIMESTAMPTZ NULL`;
  - the partial unique index `uq_payments_manual_reference_normalized` on
    `payments (manual_reference_normalized) WHERE manual_reference_normalized IS
    NOT NULL` (the predicate is identical on PostgreSQL and the SQLite test
    path).
- Normalisation is `" ".join(value.split()).casefold()`, i.e. Unicode case
  folding with all whitespace runs collapsed to one space; a blank result is
  stored as `NULL`. Casing and surrounding/internal spacing therefore cannot
  make one bank transfer settle two payments.
- Historical duplicates are repaired before the index is created. Rows are
  grouped by normalised reference; the deterministic canonical owner is the
  earliest `created_at`, breaking ties by payment UUID. The owner receives the
  normalised value. Every other row in the group keeps its original
  `manual_reference`, gets `manual_reference_normalized = NULL`,
  `manual_reconciliation_required = true`, and is reported through the outbox
  topic `payment.manual_reference_duplicate` with a deterministic dedupe key
  `payment.manual_reference_duplicate:<duplicate_payment_id>`.
- The outbox payload preserves the duplicate and keeper payment ids, booking
  id, both original reference strings, the normalised value, reason
  `duplicate_manual_reference`, `manual_reconciliation_required: true` and
  `refund_executed: false`. No payment evidence is deleted or rewritten.
- The repair is idempotent. `downgrade` drops only this migration's column and
  index and deliberately leaves the duplicate-report outbox rows as durable
  history. Re-applying `0004` (downgrade then upgrade) detects the existing
  dedupe key and does not insert a second report, so
  `uq_outbox_events_dedupe_key` is never violated; canonical ownership, flags
  and evidence remain unchanged.
- `services/payments.py` enforces the same rule at runtime. A normalised
  reference can be claimed by at most one payment. A repeat on the same
  already-settled payment with the same normalised reference is an idempotent
  success; a different reference is rejected. The partial index remains the
  authority for genuinely concurrent reuse across bookings: a unique violation
  on it is mapped to the same conflict response after rolling back only the
  settlement savepoint.
- New wire error for cross-payment reuse: `409 manual_reference_conflict`
  ("This UPI/bank reference was already used to settle another payment…"). The
  service records an outbox/audit `payment.manual_settlement_conflict` with
  reason `duplicate_manual_reference` and the attempted reference before
  returning the error.
- Manual collection against a gateway-settled payment is never reported as a
  manual success. It raises `409 already_paid`, records
  `payment.manual_settlement_conflict` with reason `already_settled_by_gateway`,
  and leaves the gateway ids, amount, currency and capture timestamp untouched.
- Payment-intent reuse is restricted. Replaying an `Idempotency-Key` only
  resumes an active `created`/`pending` intent with the same method and amount
  that is not flagged for manual reconciliation; a settled or reconciliation
  row returns `409 already_paid`, a closed row returns
  `409 idempotency_closed`, and a key reused with another method/amount returns
  `409 idempotency_conflict`. Without a key, an existing active same-method
  intent is resumed, a different method returns `409 payment_method_conflict`,
  and a settled/reconciliation intent returns `409 already_paid`. If the
  invoice changed after the intent was minted, the stale intent is cancelled
  with `failure_reason="invoice_changed"` and a fresh intent is created rather
  than returning a guaranteed mismatch.
- A signed webhook whose Razorpay order has no payment intent yet is retried at
  most `WEBHOOK_UNMATCHED_MAX_ATTEMPTS = 8` times or for
  `WEBHOOK_UNMATCHED_GRACE_SECONDS = 15 * 60` seconds from first observation,
  whichever comes first. Each delivery increments `attempts`, updates
  `last_seen_at`, and records the first observation once as
  `payment.webhook_unmatched`. While inside the window the handler returns
  `503` (retryable) and commits the counters.
- On exhaustion the event becomes terminal: `outcome="unknown_order"`,
  `status="ignored"`, `processed_at` set, and a
  `payment.webhook_unknown_order` outbox row records `attempts`/`last_seen_at`.
  The handler acknowledges with `200`, so the gateway stops redelivering. No
  payment is created or marked successful, and no refund is executed.
- A duplicate delivery of an event that is already `processed` or `ignored`
  returns `outcome="duplicate", processed=True` and is acknowledged `200`; it
  does not mutate payment state or queue additional evidence. An unrecorded
  capture conflict remains retryable (`503`); a recorded conflict is terminal.

### Why

A real UPI/bank transfer could previously be entered against several bookings,
and an unmatched signed webhook could be retried forever or silently lost.
`0004` makes one settlement per normalised reference structural, repairs legacy
duplicates without destroying evidence, and gives unmatched webhooks a bounded,
auditable terminal state. The migration is reversible and re-applying it cannot
duplicate outbox evidence.

### Verified

| Command | Result |
| --- | --- |
| `TEST_POSTGRES_URL=postgresql+asyncpg://clutchd@127.0.0.1:55440/postgres REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py` | 9 passed |
| `TEST_POSTGRES_URL=postgresql+asyncpg://clutchd@127.0.0.1:55440/postgres REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_payments_postgres_concurrency.py` | 30 passed |
| `.venv/bin/pytest -q tests/test_payment_lifecycle.py tests/test_payment_integrity.py` | 66 passed |
| `npm --workspace @clutchd/domain run test` | 32 passed |
| `npm --workspace @clutchd/web run test` | 100 passed |
| `npm run typecheck` | exit 0 |
| `make lint` | All checks passed |

PostgreSQL version used for the migration and concurrency runs:
`PostgreSQL 18.7 on x86_64-pc-linux-gnu, compiled by gcc 16.2.1, 64-bit`,
disposable server on `127.0.0.1:55440`. The unrelated server on `127.0.0.1:55432`
was not used. Migration tests cover upgrade to head, legacy duplicate repair,
deterministic ownership, reconciliation evidence, column/index definitions,
`alembic check`, downgrade/re-upgrade idempotency and no leaked databases. The
concurrency suite covers QR confirmation versus gateway webhook in both winner
orders, concurrent duplicate normalised-reference use across bookings, evidence
preservation, outbox deduplication and no partial mutations.

### Open

- No refund is executed anywhere in this flow. `refund_executed` is `false` and
  an operator must still act on the reconciliation/outbox evidence.
- Unmatched webhooks are not resolved automatically after the grace window; the
  terminal `unknown_order` row and outbox event require human review.
- The partial unique index constrains only non-NULL normalised references.
  Legacy rows excluded from ownership (duplicates) stay outside the index by
  design and are reviewed manually.

---

## 2026-12-04 — Final Freebuff observations: integrated verification

### Changed

- Added the committed Playwright browser suite (`e2e/`, `playwright.config.ts`,
  `@playwright/test`) and documented browser installation/execution in
  `README.md`. The suite mocks every `/api/v1/**` response; it is browser-level
  UI verification, not live API integration.
- Added minimal stable `data-testid` hooks to the admin QR card, payment card
  and provider action area. `Card` now forwards HTML attributes.
- Added `allowedDevOrigins` for the Playwright-managed Next.js dev server.
- Kept the `0004_manual_reference_retry` migration, normalised-UPI uniqueness,
  bounded unmatched-webhook retry, admin KYC `file_key` removal, and the
  English/Tamil copy changes from Tasks 1, 2A and 2B unchanged.
- Appended this final verification entry. The earlier `0004` entry recorded its
  initial run on PostgreSQL 18.7; this entry records the final integrated rerun
  on the project baseline, PostgreSQL 16.4 + PostGIS 3.4.3.

### Why

The final review required one reproducible pass against the complete branch,
including the PostgreSQL-only migration/concurrency suites, the full regression
matrix and the committed browser suite before a local commit.

### Verified

| Command | Result |
| --- | --- |
| `TEST_POSTGRES_URL=postgresql+asyncpg://clutchd_test@127.0.0.1:55441/clutchd_test REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py` | 9 passed |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_payments_postgres_concurrency.py` | 30 passed |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py tests/test_payments_postgres_concurrency.py` | 39 passed in 57.25s |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 make test` | API 172 passed (0 skipped); domain 32 passed; web 100 passed |
| `make lint` | All checks passed |
| `make secret-scan` | No obvious credentials found |
| `make typecheck` | exit 0 |
| `make build` | Next.js 16.2.3 production build, 14 routes |
| `npm run test:e2e` | 21 passed in 16.2s (Chromium 1255 / Chrome for Testing 159.0.8154.6) |
| `git diff --check` | clean |

PostgreSQL 16.4 (`x86_64-conda-linux-gnu`) with PostGIS 3.4.3, GEOS 3.12.2 and
PROJ 9.5.1 on a dedicated disposable server bound to `127.0.0.1:55441`. The
role and database were created only for this run. The unrelated server on
`127.0.0.1:55432` was never used. Migration coverage includes upgrade to head,
legacy duplicate repair, deterministic ownership, reconciliation evidence,
column/index definitions, `alembic check`, downgrade/re-upgrade idempotency and
no leaked databases. Concurrency coverage includes QR confirmation versus
gateway webhook in both winner orders, concurrent duplicate normalised-reference
use across bookings, idempotent same-reference replay, evidence preservation,
outbox deduplication and no partial mutations.

### Open

- Playwright uses deterministic API mocks, so it does not replace live
  end-to-end payment integration against Razorpay or a real API process.
- No refund is executed automatically; reconciliation and unknown-order outbox
  evidence still require an operator.
- The disposable PostgreSQL server is local to this verification and is not a
  production or shared development service.

---

## 2026-12-04 — Freebuff F-1/F-2/F-3 operational review

### Changed

- Added the read-only, admin-only `GET /api/v1/admin/payments/investigations`
  endpoint. It returns paginated, explicitly selected evidence for exactly
  `payment.webhook_unmatched`, `payment.webhook_unknown_order` and
  `payment.manual_reference_duplicate`, links only validated payment/booking
  ids, distinguishes pending from terminal unknown orders, and never echoes
  raw outbox payloads or unrelated topics.
- Added `0005_duplicate_reference_reason`, a reversible data-only migration
  that backfills `payments.failure_reason = "duplicate_manual_reference"` for
  rows repaired by `0004` that still have durable duplicate-report evidence and
  `manual_reconciliation_required = true`. `failure_reason` is a nullable
  `VARCHAR(255)` without a CHECK constraint and the reason already exists in
  `packages/domain/taxonomy.json`; no schema or enum change was needed.
- Fixed unkeyed `create_intent` reuse so an active attempt flagged
  `manual_reconciliation_required` is rejected with `409 already_paid`, matching
  the keyed idempotency path. Captured, refund and reconciliation states remain
  blocked without leaking gateway payloads.
- Added the admin investigations section, helpers, EN/TA copy and domain outbox
  topic labels. The UI states plainly that no refund or resolution is automatic.
- Added an isolated GitHub Actions `e2e` job (Node 22, `npm ci`, Chromium plus
  system dependencies, `npm run test:e2e`, failure-only report upload). Existing
  jobs are unchanged.
- Added API regression tests for the investigation queue and unkeyed reuse
  policy, PostgreSQL assertions for the `0005` backfill, web helper tests, and a
  Playwright spec for the investigation UI.

### Why

The operational review required operators to see durable evidence for
unmatched/unknown-order webhooks and legacy duplicate UPI references without
gaining any automatic money movement, required both intent-reuse paths to apply
one policy, and required committed browser tests to run on a clean CI runner.

### Verified

| Command | Result |
| --- | --- |
| `TEST_POSTGRES_URL=postgresql+asyncpg://clutchd_test@127.0.0.1:55441/clutchd_test REQUIRE_POSTGRES=1 .venv/bin/pytest -q tests/test_migrations_postgres.py tests/test_payments_postgres_concurrency.py` | 39 passed in 162.50s |
| `TEST_POSTGRES_URL=… REQUIRE_POSTGRES=1 make test` | API 175 passed, 0 skipped in 305.54s; domain 32 passed; web 104 passed |
| `make test` (SQLite only, earlier in the same run set) | API 136 passed, 39 skipped; domain 32 passed; web 104 passed |
| `make lint` | All checks passed |
| `npm run typecheck` | exit 0 |
| `make secret-scan` | No obvious credentials found |
| `make build` | Next.js 16.2.3 production build, 14 routes |
| `npm run test:e2e` | 23 passed in 20.3s (Chromium, 2 workers) |
| `git diff --check` | clean |

PostgreSQL 16.4 (`x86_64-conda-linux-gnu`) with PostGIS 3.4.3 on a dedicated
disposable server bound to `127.0.0.1:55441`; unrelated servers on
`127.0.0.1:55432` and `127.0.0.1:55440` were not touched. The PostgreSQL run
includes upgrade to head (`0005_duplicate_reference_reason`), the `0005`
backfill/downgrade/re-upgrade assertions, `alembic check`, legacy duplicate
repair, concurrency races and evidence preservation.

### Open

- The investigation queue is evidence only. No refund, capture, retry or
  automatic resolution is implemented; an operator still reconciles real
  collections manually in the gateway.
- Playwright remains browser-level UI verification against deterministic API
  mocks, not live API/Razorpay integration.
- The commit is local to this review branch; nothing was pushed, merged or
  deployed.

---

## 2026-12-05 — Post-PR#4 engineering hardening

### Changed
- Added a dedicated `postgres-concurrency` CI job (PostGIS 16-3.4 service,
  `TEST_POSTGRES_URL`, `REQUIRE_POSTGRES=1`) so the 30 payment-concurrency tests
  execute instead of skipping. The migrations job also fails when
  `TEST_POSTGRES_URL` is absent.
- Geocoder refusals are now distinct: genuine rate limits stay `429` +
  `Retry-After`; an unavailable or corrupt Redis budget answers `503`
  `{ unavailable: true, degraded: true }` with no `Retry-After`. The customer
  sees the localised `map.searchUnavailable` copy while local provider matches
  and the map keep working.
- The Lua budget script rejects a stored stamp more than one interval in the
  future (`CORRUPT`) and both callers clamp any wait to two intervals.
- Added `docs/GEOCODER-OPERATIONS.md` (exact key, fail-closed behaviour, safe
  inspection/repair, persistence/eviction, structured `geocoder_budget_degraded`
  events, honest "no alert is provisioned" note).
- `npm run test:e2e:update` now runs in the lockfile-matched
  `mcr.microsoft.com/playwright:v<version>-noble` image and fails clearly on the
  host instead of writing font-dependent baselines.

### Why
- PostgreSQL-only tests were silently skipped in CI.
- Infrastructure failure was presented to customers as an ordinary rate-limit
  wait.
- A structurally numeric but absurd future stamp could produce an enormous
  `Retry-After`.
- Visual checkpoints are font-stack dependent (10/12 fail on a Noto host).

### Verified
| Command | Result |
| --- | --- |
| `pytest -q` (SQLite + local PG 16/PostGIS 3.5 + Redis 7) | 236 passed |
| `pytest -q tests/test_migrations_postgres.py` | 9 passed |
| `pytest -q tests/test_payments_postgres_concurrency.py` | 30 passed |
| `GEOCODER_TEST_REDIS_URL=… pytest -q tests/test_geocoder_budget*.py tests/test_geocoding.py` | 61 passed |
| `npm --workspace @clutchd/web run test` | 173 passed |
| `node --test tests/geocoder-budget.test.ts` (real Redis) | 18 passed |
| `npm --workspace @clutchd/domain run test` | 32 passed |
| `npx playwright test <all non-visual specs>` | 76 passed |
| `npx playwright test e2e/customer-visual.spec.ts` (Noto host) | 10 expected font failures, 2 passed; baselines unchanged |
| `ruff check app tests` | clean |
| `npm run typecheck` | clean |
| `npm run build` | success |
| `bash scripts/scan-secrets.sh` | clean |
| Lua copies byte-identical (3-way) | verified |

### Open
- The visual checkpoint update must be run in the pinned Playwright image; this
  host has no Docker access, so the committed baselines were left untouched.
- No metrics backend or alert rule is provisioned; section 7 of
  `docs/GEOCODER-OPERATIONS.md` documents the structured events to wire up.

---

## 2026-12-06 — Native mobile foundation (PR #6)

### Changed
- Added `apps/mobile-customer` and `apps/mobile-provider`: two Expo SDK 58 /
  React Native 0.88.1 / React 19.3.0 applications with Expo Router, the New
  Architecture, and strict TypeScript.
- Added `packages/mobile-core`: typed `ApiClient` with one refresh-and-retry,
  PII-safe errors, `SessionController` (single-flight refresh, replay sign-out,
  Keychain/Keystore adapter), i18n, theme tokens, UI primitives, push
  orchestration, data hooks and display helpers.
- Customer: welcome, login, register, session restore, tab shell (home,
  bookings, vehicles, account), add-vehicle with plate validation, contextual
  push opt-in, language toggle.
- Provider: welcome/login/register, capability selection (Virtual Garage
  first), dashboard with availability and KYC summary, offers accept/decline,
  job state actions, KYC identifier submission with local camera/document
  demonstration, account and language toggle.
- Shared wire types from `packages/contracts`; taxonomy and pure helpers from
  `packages/domain`. No pricing, dispatch or authorization logic on the client.
- Native build configuration: `app.config.ts`, per-app `eas.json`
  (development/preview/production), CNG via `expo prebuild`, deep-link schemes,
  Android `targetSdk 36`, iOS deployment target `16.4`. Development identifiers
  `com.clutchd.customer.dev` / `com.clutchd.provider.dev`; production requires
  owner-supplied `CUSTOMER_APP_ID` / `PROVIDER_APP_ID` and fails closed.
- Permission minimisation: location is when-in-use only; `NSLocationAlways*`,
  microphone and `SYSTEM_ALERT_WINDOW` are removed/blocked; no background
  location is requested.
- Pinned Expo module ranges to the SDK 58 bundled versions instead of `*`.
- Bumped web `react`/`react-dom` to `19.3.0` to satisfy the RN 0.88 peer range.
- Added ADR-0001…ADR-0006, `docs/MOBILE-PRODUCTION-ROADMAP.md`, Makefile mobile
  targets, and CI jobs: mobile quality, Android native compile, iOS simulator
  compile. Removed the obsolete Capacitor placeholder `apps/mobile/README.md`.

### Why
- Native push, secure storage, camera and contextual location cannot be
  delivered honestly by a WebView/Capacitor shell. Separate Customer and
  Provider apps get distinct identities, review narratives and release cadence
  on one account system and one backend.

### Verified
| Command | Result |
| --- | --- |
| `make test` (API `pytest -q`) | 156 passed, 80 skipped |
| `make test` (domain) | 32 passed |
| `make test` (web helpers) | 162 passed, 11 skipped |
| `make lint` (`ruff check app tests`) | clean |
| `make typecheck` (web `tsc --noEmit`) | clean |
| `make secret-scan` | clean |
| `npm run typecheck:mobile` | clean (core + both apps) |
| `npm run test:mobile` | 91 passed (43 core, 26 customer, 22 provider) |
| `npm run doctor:mobile` | 20/20 checks passed, both apps |
| `npx expo install --check` (both apps) | dependencies up to date |
| `npx expo export --platform android` (both apps) | JS bundles produced (3.1MB / 3.2MB) |
| `npx expo prebuild --platform android` | `targetSdkVersion 36`, `.dev` identifiers |
| `npx expo prebuild --platform ios` | deployment target 16.4, `SceneDelegate.swift` |

### Native compilation status
- **Android:** local `./gradlew assembleDebug` is blocked on this host because
  no Android SDK/NDK is installed: `SDK location not found. Define a valid SDK
  location with an ANDROID_HOME environment variable or by setting the sdk.dir
  path ... android/local.properties`. CI performs the real `assembleDebug` on a
  GitHub-hosted Ubuntu runner with JDK 17 and Android platform 36.
- **iOS:** this host is Linux (no macOS/Xcode/CocoaPods), so simulator
  compilation is unavailable locally. CI performs it on a GitHub-hosted macOS
  runner with code signing disabled.
- No APK, AAB or IPA was produced on this host. Metro exports and prebuild are
  **not** installable release binaries.

### Open
- Confirm EAS project id (`EAS_PROJECT_ID`) and production store identifiers.
- Push delivery worker, native maps, payment checkout and account deletion are
  scheduled in `docs/MOBILE-PRODUCTION-ROADMAP.md`.

---

## 2026-12-06 — Native customer booking lifecycle (PR #7)

### Changed
- API: added `POST /api/v1/bookings/estimate`, a server-derived integer-paise
  price band (`kind: "estimate"`) built from the canonical taxonomy and the
  same `build_quote` used for invoices. It is never presented as a confirmed
  quote.
- API: `BookingIn.client_request_id` plus a unique `(customer_id,
  client_request_id)` key and `0006_booking_client_request` migration make a
  retried create idempotent; a duplicate tap returns the original booking.
- API: `GET /bookings`, `GET /bookings/{id}` now include public provider
  identity (`provider_name`, `provider_kind`, `provider_rating`,
  `provider_city`); `GET /offers/mine` includes a non-identifying booking
  summary so a provider can decide on a real job.
- API: service-area enforcement (`app/domain/geo.py`, default bbox
  `10.7,11.4,76.5,77.4` from `GEOCODER_SERVICE_AREA`) on estimate and create;
  outside the box is `422 out_of_area`, mirrored in the web error map.
- Customer app: native 4-step booking wizard (`app/(app)/book.tsx`) for
  issue/service + description, real vehicle selection with shared plate
  validation and add-vehicle, native map pin with address search/current
  location/manual fallback and service-area confirmation, honest schedule
  presets, server estimate and idempotent confirm.
- Customer app: booking detail/lifecycle (`app/(app)/booking/[id].tsx`) with
  status messaging, assigned provider identity, scheduled time, integer-paise
  breakdown, events timeline, pull-to-refresh, bounded polling for active
  bookings and server-fee cancellation. Booking cards now open the detail.
- Mobile core: `AsyncActionRunner` provides framework-free cancellation,
  unmount/sign-out suppression and “newer run wins”; `useAsyncAction` now
  passes an `AbortSignal` as the first argument. SecureStore read failures
  surface as `unavailable` with a retry instead of a false sign-out; write
  failures are surfaced without losing the in-memory session.
- Native config: `react-native-maps@1.29.11` (Apple Maps on iOS; Android Google
  key injected only when `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` is set) and a
  `plugins/with-release-hardening.js` config plugin that removes
  `NSBonjourServices`, `NSLocalNetworkUsageDescription` and
  `NSMotionUsageDescription` from production builds and sets `aps-environment`
  per variant.
- CI: iOS simulator builds now use `-derivedDataPath build` and fail when the
  resulting `.app` bundle set is not exactly one; an empty `find` can no longer
  pass. Locales updated in EN/TA for the wizard, detail states and new error
  code.

### Why
- A customer must be able to complete a real booking natively, see an honest
  price band before committing, and never be charged or assigned a provider by
  client input. Provider offers must carry enough job context to accept safely,
  and duplicate taps must not create duplicate work.

### Verified
| Command | Result |
| --- | --- |
| `make test` (API `pytest -q`) | 167 passed, 81 skipped (PostgreSQL migration suite skipped without `TEST_POSTGRES_URL`) |
| `make test` (domain) | 32 passed |
| `make test` (web helpers) | 162 passed, 11 skipped |
| `make lint` (`ruff check app tests`) | clean |
| `make typecheck` (web `tsc --noEmit`) | clean |
| `make secret-scan` | clean |
| `npm run typecheck:mobile` | clean (core + both apps) |
| `npm run test:mobile` | 120 passed (52 core, 46 customer, 22 provider) |
| `npm run doctor:mobile` | 20/20 checks passed, both apps |
| `npx expo export` (customer, android + ios) | Hermes bundles produced |
| `npx expo prebuild --platform ios` (production) | no Bonjour/local-network/motion keys; `aps-environment=production` |
| `npx expo prebuild --platform android` (with/without key) | Maps meta-data only when key present; debug fallback otherwise |
| `alembic upgrade head` + `alembic check` (SQLite) | clean through `0006_booking_client_request` |

### Native compilation status
- Local Android/iOS compilation is still unavailable on this Linux host (no
  Android SDK/NDK, no Xcode/CocoaPods). CI performs real `assembleDebug` and
  simulator builds; this entry does not claim a local APK/IPA.

### Open
- Owner-supplied Google Maps Android key, EAS project id, production store
  identifiers and Razorpay keys.
- Full Razorpay checkout, push delivery worker, live provider tracking,
  account deletion and additional cities remain in later milestones.

---

## 2026-12-07 — Booking concurrency, privacy and expiry hardening (PR #7 follow-up)

### Changed

- `app/services/bookings.py`
  - `accept_offer` locks the booking row before the offer row, re-reads the
    offer under its own lock, and claims the booking with a conditional
    `UPDATE ... WHERE status = 'searching'` followed by a conditional offer
    update. Competitors are closed in the same transaction. This is the same
    order as `cancel_booking`, so accept and cancel are mutually exclusive and
    deadlock-free.
  - `_close_pending_offers()` closes pending offers atomically with
    `WHERE status = 'pending'`; `cancel_booking()` calls it, so a cancelled
    booking can never leave an actionable offer.
  - `decline_offer` is now a conditional update, so a decline that loses to an
    accept cannot overwrite the accepted offer.
  - `expire_stale_offers()` locks each candidate booking before touching its
    offers. It no longer performs a global offer `UPDATE` first, which inverted
    the booking→offer lock order of accept/cancel. It is idempotent and expires
    lapsed offers on bookings that are otherwise settled, while leaving a
    searching booking with a live offer alone.
- `app/api/v1/bookings.py`: `/offers/mine` returns only live offers
  (`pending`, `expires_at > now`, booking `searching`).
- `app/api/v1/admin.py`: `POST /admin/offers/sweep` runs the same service
  function and writes an `offers.sweep` audit entry.
- `app/schemas/__init__.py`: `OfferBookingOut` no longer carries
  `description`, `address`, `location_lat` or `location_lon`; `scheduled_at`
  must be timezone-aware and in the future on both `BookingIn` and
  `EstimateIn`.
- `app/jobs/expire_offers.py`, `infra/systemd/clutchd-expire-offers.{service,timer}`
  and the Compose `expire-offers` oneshot: the sweeper runs out of process, not
  on an in-process timer.
- `packages/contracts/src/index.ts`: `OfferBooking` matches the reduced shape;
  the provider offers screen shows the schedule instead of address/description.
- Customer app: polling stops on blur/unmount; cancellation uses a localized
  reason picker and sends the chosen reason; a ₹0/not-yet-quoted total is hidden;
  location-picker map/marker labels are localized; `out_of_area` is translated;
  the restore screen distinguishes a secure-storage failure from being offline
  and always offers the documented "Sign in instead" path.
- Customer app: `src/lib/booking-draft.ts` owns the `client_request_id`
  lifecycle — stable across retries/failures, rotated only after a successful
  create.

### Why

Two problems motivated this pass. First, SQLite cannot test `FOR UPDATE`, so
the earlier accept path was only sequentially correct; the booking-first lock
and conditional writes make the PostgreSQL guarantee explicit. Second, a
pending offer is visible to several providers, so it must not carry the
customer's exact location, street address or free text until one wins.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `ruff check app tests` | pass |
| `pytest -q` (SQLite, fake payments) | **173 passed, 86 skipped** |
| `node --test` customer | **51 passed** |
| `node --test` provider | **22 passed** |
| `node --test` domain | **32 passed** |
| `tsc --noEmit` customer/provider/mobile-core | pass |
| Web unit tests | **162 passed, 11 skipped** |
| Web `tsc --noEmit` | pass |
| Web production build | pass (21 routes) |
| `scripts/scan-secrets.sh` | "No obvious credentials found." |

### Not verified locally

- PostgreSQL migration/upgrade and the booking/payment concurrency suites:
  this host has no PostgreSQL/PostGIS or Docker. The new
  `tests/test_booking_offers_postgres_concurrency.py` (two simultaneous
  accepts, accept-vs-cancel, accept-vs-sweep, already-cancelled) is written for
  CI's `postgres-concurrency` job, which now runs it with `REQUIRE_POSTGRES=1`.
- Expo Doctor and Android/iOS native builds: no Android SDK or Xcode here. CI
  performs the native builds; no local APK/IPA or simulator run is claimed.
- The systemd timer, Compose service and admin sweep are committed, not
  deployed or observed running.

---

## 2026-12-07 — Scheduled-booking acceptance window (PR #7 follow-up)

### Changed

- New `app/domain/scheduling.py` is the single policy for offer timing:
  - `acceptance_window(ttl) = ttl`;
  - `offer_expires_at(...) = created_at + ttl` when `scheduled_at` is absent and
    `scheduled_at - ttl` when it is present;
  - `minimum_scheduling_lead(ttl) = 2 × ttl`;
  - `acceptance_window_closed(...)` is `True` for immediate bookings and
    `scheduled_at - ttl <= now` for scheduled ones.
  All calculations normalise to UTC and reject naive datetimes.
- `app/services/bookings.py`
  - `create_booking` and `estimate_booking` reject a scheduled instant with less
    than `2 × OFFER_TTL_MINUTES` of notice as `422 scheduled_too_soon`, with
    `details: {scheduled_at, minimum_lead_minutes, offer_ttl_minutes}`.
  - `dispatch_offers` derives `expires_at` from the policy instead of
    `now + TTL`, so a future booking stays actionable until one TTL before the
    slot.
  - `expire_stale_offers` does not close a scheduled booking before its own
    cutoff, even when an older offer row carried the shorter immediate TTL.
- `app/schemas/__init__.py` and `packages/contracts/src/index.ts`:
  `Estimate.scheduled_min_lead_minutes` exposes the server-derived minimum so
  the UI never hardcodes it.
- Customer app: the schedule step shows the minimum notice from the estimate
  (EN/TA), and `errors.scheduled_too_soon` is localized. Web maps the new code
  in `ERROR_KEYS` and adds the EN/TA string.
- Docs/timer: corrected the operational claims. The systemd timer is a
  repository asset, not deployed or observed on this host; `Persistent=true` is
  inert for this `OnBootSec`/`OnUnitActiveSec` timer; and `clutchd.target` must
  be enabled (or the timer enabled directly) for it to start at boot.

### Why

The old behaviour expired every offer 15 minutes after creation. A booking made
for tomorrow therefore lost its only offers almost immediately and stayed
`searching` forever. The TTL is now an acceptance window anchored to the slot,
with enough notice required to fit a complete window.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `ruff check app tests` | pass |
| `pytest -q` (SQLite, fake payments) | **194 passed, 87 skipped** |
| new `tests/test_scheduling.py` | **13 passed** |
| new `tests/test_booking_scheduling.py` | **8 passed** |

PostgreSQL, mobile, web and build results for this change are recorded in the PR
evidence, because this host still has no PostgreSQL/PostGIS, Android SDK or
Xcode.

### Open

- The scheduled PostgreSQL instant-preservation test runs only in CI's
  `postgres-concurrency` job.

---

## 2026-12-08 — Scheduling and dispatch reliability (PR #8)

### Changed

- `app/domain/scheduling.py`: new pure `dispatch_window_open(...)` returns
  `True` for an immediate booking and `not acceptance_window_closed(...)` for a
  scheduled one. Re-dispatch uses it so the cutoff rule cannot drift from the
  expiry rule.
- `app/services/bookings.py`
  - New `redispatch_offers(db, booking_id, *, user_id, is_admin)` locks the
    booking row first (same order as accept, cancel and the sweep), re-reads the
    status, checks owner/admin, and rejects a scheduled booking at or after
    `scheduled_at - TTL` with `409 booking_window_closed`. It delegates to
    `dispatch_offers` only after those checks, so it cannot create offers for a
    closed booking or an already-closed acceptance window.
  - `expire_stale_offers` computes `cutoff = now + TTL` once and adds
    `scheduled_at IS NULL OR scheduled_at <= cutoff` to both candidate
    branches. Future scheduled bookings are excluded from the `limit` window
    entirely rather than skipped inside the loop, so they cannot starve a due
    immediate booking. Their offers are hidden by `expires_at` until the cutoff,
    when the booking and its offers expire in one pass.
  - A scheduled booking with zero matches or all offers declined early stays
    `searching` until the cutoff; no automatic repeated dispatch is introduced.
- `app/api/v1/bookings.py`: the redispatch route now delegates to
  `redispatch_offers` instead of doing an unlocked read/authorize/dispatch.
- Customer app: `searching` on a scheduled booking renders dedicated EN/TA copy
  (`book.detail.searchingScheduled[Body]`) that says no provider has accepted
  yet and the request is open until just before the slot, instead of implying a
  provider accepted or that the request is being sent right now. The web booking
  detail, still an active customer-facing route (linked from dashboard, history,
  schedule and after booking), shows the same explanation in its customer
  actions card via `booking.searchingScheduled` in EN/TA.
- Web: `booking_window_closed` is mapped in `ERROR_KEYS` with EN/TA strings.
  Mobile customer locales also carry `errors.booking_window_closed`.
- Tests:
  - `tests/test_booking_scheduling.py`: zero-match and all-declined bookings
    stay open before the cutoff and expire at it; future scheduled bookings are
    excluded from the candidate window (including the legacy lapsed-offer case);
    a batch of future bookings cannot starve a due immediate booking with
    `limit=1`; redispatch before cutoff reaches a newly available provider,
    after cutoff returns `409 booking_window_closed` without creating offers,
    non-owners get `404`, and immediate redispatch keeps its TTL.
  - `tests/test_booking_offers_postgres_concurrency.py`: redispatch-vs-accept,
    redispatch-vs-cancel and redispatch-vs-sweep run on real PostgreSQL sessions
    under row locks; a repeated-sweep test proves future bookings are untouched
    and the second sweep is a no-op.
- No migration: `ix_bookings_status` and `ix_booking_offers_booking_id` already
  serve the filtered candidate branches; the cutoff is a comparison in the same
  row filter, and the support query is a per-candidate `EXISTS`. A composite
  index was not justified for the current data volume.

### Why

PR #7's scheduled acceptance window was correct for normal offers, but two
edges remained. A future booking whose offers lapsed could consume the sweep's
limited candidate slots ordered by `created_at`, delaying genuinely expired
immediate bookings. And re-dispatch had no booking-row lock and no cutoff check,
so it could race accept/cancel/expiry and insert offers that were already
invisible. The product rule is also now explicit: a scheduled booking stays
`searching` for its whole window, including zero-match and all-declined cases,
and only expires at `scheduled_at - TTL`.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `ruff check app tests` | pass |
| `pytest -q` (SQLite, fake payments) | **201 passed, 91 skipped** |
| `tests/test_booking_scheduling.py` | **15 passed** |
| `tests/test_booking_offers_postgres_concurrency.py` | **10 collected, 10 skipped** locally (`TEST_POSTGRES_URL` unset); run in CI with `REQUIRE_POSTGRES=1` |

### Open

- The PostgreSQL row-locking and concurrency tests for redispatch and the sweep
  run only in CI's `postgres-concurrency` job; this host has no
  PostgreSQL/PostGIS.
- Native Android/iOS builds still run only in CI.
- No customer push/email notification is sent when a scheduled booking expires.

---

## 2026-12-10 — Accept enforces the scheduled booking cutoff (PR #8 follow-up)

### Changed

- `app/services/bookings.py`: `accept_offer` now re-derives the booking-level
  acceptance cutoff with `scheduling.acceptance_window_closed(...)` and the
  current `OFFER_TTL_MINUTES`, after the booking lock, the offer re-read, the
  status checks and the existing offer-expiry check. A scheduled booking at or
  after `scheduled_at − TTL` is rejected with `409 booking_window_closed` even
  when its offer row is still live. Immediate bookings (`scheduled_at` absent)
  keep the offer-only window. The check runs before `assert_transition` and any
  writes, so the booking-first/offer-second lock order, conditional updates and
  transaction boundaries are unchanged.
- `tests/test_booking_scheduling.py`: immediate acceptance still succeeds;
  scheduled acceptance before the cutoff succeeds; acceptance exactly at and
  after the cutoff is rejected; an offer expiring later than the cutoff is
  rejected; and a legacy offer written under a shorter TTL cannot bypass the
  current cutoff.
- `tests/test_booking_offers_postgres_concurrency.py`: two providers race to
  accept live offers on a scheduled booking whose cutoff has passed. Both are
  refused with `booking_window_closed` under real row locks and a
  `timestamptz` round-trip from a non-UTC offset, and the booking stays
  `searching` with both offers pending.
- `docs/V2-API-PLAN.md` and `docs/V2-ARCHITECTURE.md`: document that the
  booking-level cutoff is enforced independently of `BookingOffer.expires_at`.

### Why

Freebuff F-1: offer-only expiry let an offer written under an older, shorter
TTL remain live past the booking's current cutoff, so a provider could accept
after the configured acceptance window had closed.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `ruff check app tests` | pass |
| `pytest -q` (SQLite, fake payments) | **207 passed, 92 skipped** |
| `pytest tests/test_booking_scheduling.py` | **21 passed** |
| `pytest tests/test_booking_flow.py tests/test_booking_wizard.py tests/test_booking_scheduling.py tests/test_scheduling.py` | **56 passed** |
| `pytest tests/test_booking_offers_postgres_concurrency.py --collect-only` | **11 collected**; run in CI with `REQUIRE_POSTGRES=1` |

### Open

- The PostgreSQL concurrency evidence runs in CI's `postgres-concurrency` job;
  this host has no PostgreSQL/PostGIS.
- Full-suite and CI results are recorded on PR #8.

---

## 2026-12-12 — Invoice invariant before `payment_pending`

### Changed

- `apps/api/app/services/bookings.py`: added `has_payable_invoice`, which
  requires a positive total whose `subtotal_paise` matches its components and
  whose `total_paise` equals `subtotal_paise + gst_paise`. `transition` now
  rejects any move to `payment_pending` that fails the predicate;
  `finalize_quote` rejects a quote whose total is not positive before writing
  it.
- `apps/api/app/domain/booking_state.py`: documented that the
  `in_progress → payment_pending` edge also has the persisted-invoice
  precondition; the actor graph is unchanged.
- `apps/api/tests/test_invoice_invariant.py`: regression coverage for the
  direct status bypass, unchanged state/totals, legitimate finalisation, the
  intent amount, inconsistent totals and a zero-total finalize.
- `docs/V2-API-PLAN.md` and `docs/V1-ISSUES-AND-SECURITY.md`: recorded the
  invariant and its verification.

### Why

The provider mobile app moved a booking from `in_progress` to
`payment_pending` through `POST /bookings/{id}/status`, bypassing
`POST /bookings/{id}/finalize`. The booking therefore had `total_paise = 0`;
intent creation rejected it with `invalid_amount`, and the state machine had no
normal route back. The server now refuses the bypass, so the booking stays
`in_progress` with its totals unchanged until a valid invoice is finalized.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `pytest -q tests/test_invoice_invariant.py` | **5 passed** |
| `pytest -q tests/test_booking_flow.py tests/test_booking_state.py tests/test_payment_lifecycle.py tests/test_booking_wizard.py tests/test_invoice_invariant.py` | **52 passed** |
| `pytest -q` (SQLite, fake payments) | **212 passed, 92 skipped** |
| `ruff check app tests` | pass |
| `node --test tests/*.test.ts` (web helper suite) | **162 passed, 11 skipped** |
| `pytest -q tests/test_booking_offers_postgres_concurrency.py tests/test_payments_postgres_concurrency.py tests/test_migrations_postgres.py` | **51 skipped** (no local PostgreSQL) |

### Open

- PostgreSQL concurrency and migration suites run in CI with
  `REQUIRE_POSTGRES=1`; this host has no PostgreSQL/PostGIS or Docker daemon.
  The change does not add or alter locks, so the existing suites remain the
  concurrency evidence.
- Real Razorpay sandbox behaviour remains unverified; the fake gateway covers
  the intent-amount assertion used here.

---

## 2026-12-12 — Invoice finalization row lock

### Changed

- `apps/api/app/services/bookings.py::finalize_quote` now locks the booking row
  (`SELECT … FOR UPDATE` with `populate_existing`) before it checks
  `in_progress` and before it writes any invoice column. It then re-reads the
  locked row, so a stale route-level read cannot bypass the status check.
- Assignment and the owner-only invoicing rule are re-checked from the locked
  row. `POST /bookings/{id}/finalize` passes the authenticated user id; its
  early 403, response shape and transition path are unchanged.
- `apps/api/tests/test_finalize_invoice_postgres_concurrency.py`: a real
  PostgreSQL race between two independent sessions with different
  `service_paise` values. Asserts exactly one success, one
  `409 invalid_status`, one invoice-finalized event, the winner's persisted
  invoice fields, a `payment_pending` booking and a `create_intent` amount equal
  to the persisted total.
- `.github/workflows/ci.yml`: the `postgres-concurrency` job now collects and
  runs the finalize test as well, under `REQUIRE_POSTGRES=1`.
- `docs/V2-API-PLAN.md` and `docs/V2-ARCHITECTURE.md` document the lock;
  `docs/V1-ISSUES-AND-SECURITY.md` records it as P-7.

### Why

`finalize_quote` checked the status and wrote the invoice columns without a row
lock, so two simultaneous finalization requests could both read `in_progress`,
compute different totals and overwrite each other. The lock serialises them:
the loser re-reads the committed `payment_pending` and receives
`409 invalid_status` without changing a money field or adding a second event.
`has_payable_invoice` still gates the transition, so PR #10's invariant is not
weakened.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `ruff check app tests` | pass |
| `pytest -q` (SQLite, fake payments) | **212 passed, 93 skipped** |
| `pytest -q tests/test_invoice_invariant.py tests/test_booking_flow.py tests/test_payment_lifecycle.py tests/test_payment_integrity.py` | **77 passed** |
| `pytest -q tests/test_finalize_invoice_postgres_concurrency.py --collect-only` | **1 collected** |
| `pytest -q tests/test_booking_offers_postgres_concurrency.py tests/test_payments_postgres_concurrency.py tests/test_finalize_invoice_postgres_concurrency.py tests/test_migrations_postgres.py` | **52 skipped** (no local PostgreSQL) |

### Open

- The PostgreSQL race runs in CI with `REQUIRE_POSTGRES=1`; this host has no
  PostgreSQL/PostGIS server or Docker daemon, so the row-lock proof was not run
  locally. SQLite treats `FOR UPDATE` as a no-op and is not offered as proof.

---

## 2026-12-12 — Provider job detail and invoice finalization

### Changed

- `apps/mobile-provider` gains the authenticated stack screen
  `app/(app)/job/[id].tsx`; the jobs list and `JobCard` navigate to it.
- Detail lifecycle: `assigned` → Start journey, `en_route` → Start work,
  `in_progress` → invoice workflow (owner) or owner-only notice (member),
  `payment_pending` → read-only invoice with "Awaiting customer payment", and
  `completed`/`cancelled`/`expired` read-only.
- `providers-api.ts` adds `fetchBooking()` and `finalizeInvoice()`. The latter
  posts exactly `{ service_paise }` to
  `POST /api/v1/bookings/{id}/finalize`; no total, fee or GST field is sent.
- `src/lib/invoice.ts` holds the pure helpers: strict `can_invoice === true`
  capability, whole-rupee parsing to integer paise (₹1–₹10,00,000), the
  authoritative invoice rows, the detail view mode, lost-response
  reconciliation and the submit guard.
- `provider-workflow.ts` no longer maps `in_progress → payment_pending`; it
  exposes `jobListAction`/`jobListNote` and keeps `payment_pending` in the
  active set via `isActiveJob`.
- `jobs.tsx` groups by `isActiveJob` and refreshes on focus; the dashboard also
  refreshes on focus so counters follow a finalization.
- EN/TA strings cover the invoice title, amount label/hint, breakdown, total,
  owner-only notice, awaiting-payment state, validation errors and retry copy.

### Why

PR #10 rejects a direct provider transition from `in_progress` to
`payment_pending`: an invoice must be finalized first. The app still called
`updateJobStatus(..., "payment_pending")` and grouped `payment_pending` jobs as
past work. This change uses the existing finalize endpoint, keeps pricing
server-authoritative, and makes a lost response recoverable without sending a
second invoice.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `cd apps/mobile-provider && node --test tests/*.test.ts` | **50 passed** |
| `node_modules/.bin/tsc -p apps/mobile-provider/tsconfig.json --noEmit` | **pass** |

### Open

- No device/simulator UI run or E2E was performed here; the screens are covered
  by pure-helper tests and typecheck, not a renderer.
- Customer payment UI, Razorpay/QR/cash controls, push and backend changes are
  out of scope.

---

## 2026-12-12 — Provider invoice review follow-up

### Changed

- Invoice rows now use `formatInvoicePaise()`: whole-rupee amounts stay compact
  and server amounts with paise keep exactly two decimals (303378 → ₹3,033.78,
  303400 → ₹3,034). `formatPaise()` and unrelated screens are unchanged.
- `JobCard` renders the navigation body and the action button as sibling
  controls. The card is one accessible button; Start journey / Start work /
  Create invoice / View invoice is a separate button with its own EN/TA hint.
- The amount hint is rendered once, through `TextField.hint`.
- Reconciliation success now records a confirmed-finalization snapshot. The
  editable form disappears immediately even if the follow-up booking refetch
  fails, and the refetched snapshot supplies the read-only invoice.
- A missing route id no longer calls `GET /api/v1/bookings/`;
  `fetchBookingOrNull()` returns null so the not-found screen stays API-free.
- Documented the intentional whole-rupee mobile UX restriction versus the wider
  integer-paise backend contract.

### Why

Freebuff's review found rounded invoice paise, an action button hidden inside an
accessible card wrapper, a duplicated hint, a stale form after confirmed
finalization, and an empty booking detail request.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `cd apps/mobile-provider && node --test tests/*.test.ts` | **62 passed** |
| `node_modules/.bin/tsc -p apps/mobile-provider/tsconfig.json --noEmit` | **pass** |
| `cd packages/mobile-core && node --test tests/*.test.ts` | **52 passed** |
| `bash scripts/scan-secrets.sh` | **pass** |

### Open

- No device/simulator screen-reader run; accessibility structure is covered by
  the pure card-control model plus typecheck, not a rendered tree.

---

## 2026-12-14 — Native hosted-checkout bridge (PR 1, backend only)

### Changed

- Added `payment_checkout_sessions` (migration
  `0007_payment_checkout_sessions`, down_revision
  `0006_booking_client_request`): `payment_id`, `booking_id`, `customer_id`,
  `token_hash` (unique SHA-256 hex), `method`, `amount_paise`, `currency`,
  `expires_at`, `consumed_at`, `created_at`; FKs with `CASCADE`; CHECK
  `method = 'razorpay'` and `amount_paise > 0`; indexes on payment/booking/
  customer/expiry.
- Added `POST /api/v1/payments/bookings/{booking_id}/checkout-session`
  (customer only). It composes `create_intent()` and returns a single-use
  `checkout_url` = `{PUBLIC_CHECKOUT_ORIGIN}/pay#t={opaque_token}`.
- Added public `POST /api/v1/payments/checkout-sessions/exchange` (token only,
  CSRF-exempt, `20/minute`) returning non-secret checkout data and atomically
  consuming the token with booking→payment→session locks.
- Added `PUBLIC_CHECKOUT_ORIGIN` config validation (origin only, HTTPS in
  production, never from `Host`, fail-closed `409 checkout_unavailable`) and
  included it in the CORS/origin allow-list.
- Documented the design in
  `docs/decisions/ADR-0007-native-hosted-checkout-bridge.md` (parent:
  ADR-0006) and updated the API/database plan and roadmap.

### Why

The native Customer app needs a system-browser Razorpay checkout without a Web
login, while keeping the existing server-owned intent, amount, status and
webhook-capture rules. The token is a short-lived capability, hashed at rest,
single-use, and cannot capture, change booking state, alter invoices or mint a
second Razorpay order.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q` | **234 passed, 96 skipped** (SQLite; PostgreSQL tests skip without `TEST_POSTGRES_URL`) |
| `cd apps/api && .venv/bin/pytest -q tests/test_checkout_session.py` | **22 passed** |
| `cd apps/api && .venv/bin/pytest -q tests/test_payment_integrity.py tests/test_payment_lifecycle.py` | **67 passed** |
| `cd apps/api && .venv/bin/alembic upgrade head` (SQLite) | **pass**, head `0007_payment_checkout_sessions` |
| `cd apps/api && .venv/bin/alembic check` (SQLite) | **No new upgrade operations detected** |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** |
| `bash scripts/scan-secrets.sh` | **pass** |

### Open

- PostgreSQL row-lock races (concurrent session creation and concurrent token
  exchange) and the PostgreSQL migration round-trip are written but **not run
  locally**: no PostgreSQL server, PostGIS extension, or Docker daemon is
  available in this environment. They are skipped unless `TEST_POSTGRES_URL`
  is set and must be run in CI/staging (`make verify-migrations`).
- Razorpay sandbox end-to-end is **not** claimed. The public Web `/pay` page
  (PR 2) and the native Customer payment UI/deep-link return (PR 3) are out of
  scope for this PR.

---

## 2026-12-15 — Production CSP hardening follow-up (PR 2)

### Changed

- Added `apps/web/src/lib/razorpay-hashes.ts` as the single source of Razorpay
  inline-style variants: variant ids, their `style-src`/`style-src-attr`
  SHA-256 hashes, variant-aware extraction and `known`/`empty`/`unexpected`
  classification.
- `apps/web/src/lib/csp.ts` now serves the union of every known variant for
  `style-src` and `style-src-attr` (the latter with `'unsafe-hashes'`).
  Production keeps `'unsafe-inline'` out of every script and style directive.
- Rewrote `scripts/razorpay-csp-hashes.mjs` to accept a local `checkout.js` or
  fetch the live file, extract variant-aware strings, and exit non-zero on
  empty, partial or unexpected hashes instead of printing stale values.
- Added deterministic fixtures `apps/web/tests/fixtures/razorpay-variant-legacy.js`
  (138 KB build: 751-byte overlay, 116-byte keyframes, 233-byte loader
  attribute) and `razorpay-variant-compact.js` (64 KB build: 101-byte block,
  214-byte attribute), with `.d.ts` type surfaces.
- `apps/web/tests/csp.test.ts` re-derives every pinned hash from those fixtures,
  asserts the exact SHA-256 values, checks the union sizes, and covers
  `known`/`empty`/stale/partial/mixed classification.
  `e2e-production/csp-production.spec.ts` asserts the built server serves every
  pinned hash.
- Added `scripts/start-standalone.mjs`: builds with the required
  `NEXT_PUBLIC_API_URL`, copies `.next/static` and `public` into the standalone
  tree, then starts `.next/standalone/apps/web/server.js`. The production
  Playwright config now runs that script instead of `next start`.
- Added `test:e2e:production` / `test:e2e:production:report` root scripts and a
  dedicated `csp-production` CI job that uploads
  `playwright-report-production/` and `test-results-production/` on failure.
- Updated `docs/decisions/ADR-0007-native-hosted-checkout-bridge.md` (nonce
  architecture, strict policy, Razorpay hash limits, standalone execution,
  build-time `NEXT_PUBLIC_API_URL`, Safari 15.4+ floor) and
  `docs/V1-ISSUES-AND-SECURITY.md`.

### Why

Freebuff's post-audit found two served `checkout.js` variants: the older 138 KB
build and a newer 64 KB build whose style/attribute hashes
(`sha256-twhjK…`, `sha256-cDLk6…`) were missing, so the strict CSP blocked the
newer modal CSS. Both audited hashes were independently re-derived from captured
source before use, not copied on trust. The production suite also ran
`next start` while deployments run the standalone server, so CI could miss
standalone-only static/asset gaps.

### Evidence (captured sources)

- Legacy 138 KB build: style `sha256-VYoJM+B5VwF3YDs5YIEt5XASBqk8M2apkiuz5wugOu4=`
  (751 B) and `sha256-x8KwkBlDnBKg2FKvRD2OrmWxJgLZcjB8E1HEMQTqnCs=` (116 B),
  attribute `sha256-/1RzQeRcRf63a79SAFFw8Q69YB4Xz9gVociaP3apyUY=` (233 B).
- Compact 64 KB build: style
  `sha256-twhjKut0sH54Pd9MJk5NfNRG9SjsPfvZZkpOZsN4xDo=` (101 B), attribute
  `sha256-cDLk6csQpb6vNIEensePP/KedHSBHUxvCtsD+k0VTQ4=` (214 B).
- The live `checkout.js` fetched at verification time matched the compact
  variant; the audit values were reproduced, not trusted.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `npm --workspace @clutchd/web run test` | **199 passed, 11 skipped, 0 failed** (210 total; skips are Redis-backed) |
| `npm run typecheck` | **pass** |
| `npm run test:e2e:production` | **6 passed** against the standalone artifact (build included) |
| `node scripts/razorpay-csp-hashes.mjs <legacy fixture>` | **matches legacy-138k**, exit 0 |
| `node scripts/razorpay-csp-hashes.mjs <compact fixture>` | **matches compact-64k**, exit 0 |
| `node scripts/razorpay-csp-hashes.mjs <live checkout.js>` | **matches compact-64k**, exit 0 |
| transformed/empty fixtures | **exit 1** with an explicit next step |
| `bash scripts/scan-secrets.sh` | **pass** |
| `git diff --check` | **pass** |

### Open

- Hash drift is a third-party risk: a future `checkout.js` rotation degrades the
  modal overlay/loader CSS until re-pinned. Payment is unaffected (CSSOM writes
  still apply), and the hash script fails loudly.
- The browser floor is Safari/iOS 15.4+ for `'strict-dynamic'`/`'unsafe-hashes'`;
  older versions fall back to the host allowlist and degrade cosmetically.
- Real Razorpay sandbox end-to-end remains a staging step; no live keys or
  credentials were enabled.

---

## 2026-12-15 — CSP inventory and harness follow-up

### Changed

- Aligned the production Playwright harness with the dev harness: the
  `--disable-features=LocalNetworkAccessChecks` flag is now applied in
  `playwright.production.config.ts` as a test-only launch option. The CSP suite
  fulfils one document to inject an un-nonced script; without the flag Chromium
  may treat that document as public and block same-origin hydration. No
  application CSP or production header is weakened.
- Rewrote `extractRazorpayInlineStyles` to inventory **all** inline CSS in a
  source instead of matching only known patterns: every JavaScript string
  literal that is a stylesheet or a CSS declaration list is collected, plus
  every `<style>` block. Verification compares the complete extracted hash set
  to the pinned variant, so extra, missing, partial, stale and mixed sets all
  fail.
- Inventorying the real builds exposed two previously unpinned strings:
  - legacy loader attribute is assembled as a 233-byte base plus one of two
    branches (100-byte parent branch or 35-byte standalone branch), so the old
    233-byte pin was a fragment, not the final attribute value;
  - compact injects a separate 555-byte mobile-layout stylesheet via
    `style.textContent`, which was not pinned at all.
  The production CSP now deliberately pins the two assembled legacy values
  (`sha256-LdIiU…`, `sha256-tEXNQ…`) and the compact 555-byte stylesheet
  (`sha256-uwlsm…`). Nothing is added automatically; each value is asserted by
  a fixture test.
- Added `apps/web/tests/fixtures/razorpay-variant-unexpected.js`: it retains
  every known compact string and adds one undeclared `background:red;color:blue`
  style attribute. `apps/web/tests/razorpay-verifier.test.ts` runs the real CLI
  against both known fixtures (exit 0) and this fixture (exit non-zero), so
  deterministic verification runs in CI without any live download.
- Added an offline fixture-verification step to the `csp-production` CI job.
- Clarified in ADR-0007 that `NEXT_PUBLIC_API_URL` is build-time configuration:
  changing it only at runtime does not update the built frontend or its CSP;
  the application must be rebuilt.

### Why

Freebuff's second audit found that the extractor could miss an additional
inline style or attribute while all known strings remained, and that the
production harness lacked the dev harness's Local Network Access flag. The
inventory rewrite closes both the detection gap and two real unpinned styles.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `node scripts/razorpay-csp-hashes.mjs <legacy fixture>` | **matches legacy-138k**, exit 0 |
| `node scripts/razorpay-csp-hashes.mjs <compact fixture>` | **matches compact-64k**, exit 0 |
| `node scripts/razorpay-csp-hashes.mjs <unexpected fixture>` | **unexpected**, exit 1 |
| `node scripts/razorpay-csp-hashes.mjs <real legacy capture>` | **matches legacy-138k**, exit 0 |
| `node scripts/razorpay-csp-hashes.mjs <real compact capture>` | **matches compact-64k**, exit 0 |
| `npm --workspace @clutchd/web run test` | **pass** (includes the offline verifier test) |
| `npm run typecheck` | **pass** |

### Open

- Static inventory covers literals and `<style>` blocks. It cannot follow
  arbitrary runtime assembly or CSSOM writes (`element.style.x = …`, which CSP
  does not govern). The runtime-assembled legacy attribute is handled by pinning
  the observed final values explicitly; a future build that assembles CSS in a
  new way fails classification and is reviewed manually.

---




## 2026-12-15 — Staging deployment safety (Stage A)

### Changed

- `infra/docker-compose.yml`: PostgreSQL and Redis now use long-form port
  bindings with `host_ip: ${POSTGRES_HOST_IP:-127.0.0.1}` /
  `${REDIS_HOST_IP:-127.0.0.1}`. The API and web ports remain unpublished.
- The default Compose network is pinned to `172.30.99.0/24` and Caddy gets the
  fixed address `172.30.99.10`; the API runs with `--proxy-headers` and
  `FORWARDED_ALLOW_IPS=172.30.99.10`. It no longer trusts forwarded headers
  from every peer.
- `PUBLIC_API_URL` is gone. `NEXT_PUBLIC_API_URL` is the single canonical
  build-time API origin: it is the web build arg, the web runtime value used by
  the checkout CSP, and the value the route handler reads. The Compose build
  fails if it is unset.
- `apps/web/src/lib/api-origin.ts` resolves and validates that origin;
  `config.ts`, `csp.ts` and `next.config.ts` all use it, so the bundle and
  `connect-src` cannot drift. A production build rejects a missing value, a
  path/query/fragment/credential, or plain HTTP on a non-loopback host.
- `apps/api/app/core/config.py`: production refuses to boot with
  `COOKIE_SECURE=false`; `COOKIE_CROSS_SITE` requires `COOKIE_SECURE`; a
  production Razorpay deployment must set an HTTPS `PUBLIC_CHECKOUT_ORIGIN`.
- `name:` is `${COMPOSE_PROJECT_NAME:?...}` so every environment names its
  project explicitly and staging cannot reuse another environment's volumes.
- `.env.example` documents every Compose variable (project name, domain, host
  ports, bind addresses, trusted proxy) and keeps placeholder values only.
- `Makefile build` defaults `NEXT_PUBLIC_API_URL` to the loopback dev origin.
- The documented Compose command now passes `--env-file .env`. Compose
  interpolates `${...}` from the project directory (`infra/`), so a root `.env`
  was silently ignored and every interpolated value — including the database
  password in the DSN — fell back to its default.
- Removed a duplicate `depends_on` key in the `web` service that made
  `docker compose config` fail on Compose v2 (YAML parsers that keep the last
  key had hidden it).

### Why

Stage A of the staging readiness audit: B-01, B-02, B-03, B-09, B-10, B-13 and
B-19. Docker port publishing bypasses UFW, so the bind address is the control;
and a bundle whose CSP blocks its own API origin fails only at checkout time,
which is too late to discover.

### Verified

| Command | Result |
| --- | --- |
| `docker compose --env-file .env -f infra/docker-compose.yml config` (staging `.env`) | **pass**; db/redis render `host_ip: 127.0.0.1`, caddy `172.30.99.10`, subnet `172.30.99.0/24` |
| same with `cp .env.example .env` | **pass** (`name: clutchd`) |
| same with `NEXT_PUBLIC_API_URL=` or `COMPOSE_PROJECT_NAME=` | **fails** with the intended required-variable error |
| `cd apps/api && .venv/bin/pytest -q` | **257 passed, 96 skipped** (SQLite; Postgres/Redis tests skip) |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** |
| `npm run typecheck` | **pass** |
| `NEXT_PUBLIC_API_URL=https://staging.example.com npm run build` | **pass**; the origin is inlined in the client bundle and the server CSP chunk |
| `npm run build` without the variable | **fails**: `NEXT_PUBLIC_API_URL is not set` |
| `NEXT_PUBLIC_API_URL=http://staging.example.com npm run build` | **fails**: `must use HTTPS for a public host` |
| `npm --workspace @clutchd/web run test` | **210 passed, 11 skipped** (221 tests) |
| `bash scripts/scan-secrets.sh` | **pass** |
| `git diff --check` | **pass** |

### Open

- B-04 (continuous offer expiry), B-05 (admin bootstrap), B-06 (backups),
  B-07 (versioned rollback) and B-08 (refund execution) are Stage B or later.
- The API healthcheck still probes liveness `/health`, not `/health/ready`.

---

## 2026-12-15 — Stage A final polish (Freebuff review)

Follow-up to the entry above, resolving three non-blocking observations and
cleaning up two stale records. No payment, refund or schema code was touched.

### Changed

- `apps/web/Dockerfile`: `ARG NEXT_PUBLIC_API_URL` no longer has a
  `http://localhost:8000` default. A Docker build that does not pass the
  argument now fails at the `next.config.ts` gate instead of baking localhost
  into a production image. The documented local Compose build still passes
  `http://localhost:8080` from `.env`, so it is unaffected.
- `apps/api/tests/test_staging_config.py`: added `env_values` fixture and
  `test_env_example_forwarded_allow_ips_matches_caddy`, asserting the template
  value equals Caddy's fixed `ipv4_address`.
- `test_no_service_publishes_on_every_interface` now rejects IPv4 and IPv6
  wildcards (`0.0.0.0`, `[::]`, `:::`, `host_ip: "::"`), parses long-form
  `host_ip` with `ipaddress` and requires `is_loopback`, and allows short-form
  bindings only on `caddy`.
- Added `test_web_dockerfile_has_no_default_api_origin` to stop the Dockerfile
  default from returning.
- `apps/api/app/main.py`: removed the obsolete startup warning about
  `COOKIE_SECURE` — `Settings` already refuses to boot, so the warning was
  unreachable — with a comment pointing at `app/core/config.py`.
- `docs/PRE-PUSH-REVIEW.md`: added a "historical record" banner and dated
  **Resolved** notes for M-03 (cookie enforcement) and M-04 (proxy-aware rate
  limiting), including the Cookies and rate-limit table rows. Original findings
  and wording are unchanged.

### Why

Freebuff approved Stage A with non-blocking observations. The Dockerfile
default was the only remaining way to produce a silently misconfigured image;
the two test gaps allowed a future edit to reintroduce wildcard publication or
a trusted-proxy mismatch without failing CI.

### Verified

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q` | **265 passed, 96 skipped** (eight new tests: template/Caddy parity, Dockerfile guard, and six wildcard-binding parametrisations) |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** |
| `npm run typecheck` | **pass** |
| `npm --workspace @clutchd/web run test` | **210 passed, 11 skipped** (221 tests) |
| `NEXT_PUBLIC_API_URL=https://staging.example.com npm run build` | **pass** |
| `npm run build` with no `NEXT_PUBLIC_API_URL` | **fails** at the config gate |
| `docker compose --env-file .env -f infra/docker-compose.yml config` | **pass** with the staging `.env`; renders loopback binds and the pinned Caddy address |
| `bash scripts/scan-secrets.sh` | **pass** |
| `git diff --check` | **pass** |

### Open

- Same Stage B+ items as above. The FastAPI healthcheck still probes
  `/health`, not `/health/ready` (B-15).

---

## 2026-12-16 — Provider capabilities and service-aware dispatch (PR #16)

### Changed

- Provider capabilities (native provider app): added a capability screen
  with canonical grouped multi-select services from
  `packages/domain/taxonomy.json`; expertise is derived via
  `@clutchd/domain` `expertiseForServices`, not picked separately.
- `CreateProviderInput` now requires `expertise` + `services`, sent
  sorted/deduped in snake_case; added `updateCapabilities` (PATCH) for
  the same fields. Backend `_validate_tags` validates and persists
  server-side as the union of declared expertise and service-implied
  expertise, including a PATCH flush-deletes-first fix.
- Saved services/expertise are rendered on the account tab. EN/TA
  strings were added on mobile and for the web
  `error.service_not_dispatchable` message.
- Service-aware dispatch: `dispatch_expertise` is the single rule in
  `taxonomy.py`. Service-only bookings filter by the canonical service
  expertise; issue-tag-only behaviour is unchanged, and when both
  inputs are present the issue tag takes precedence.
- Unknown service fails closed with `422 unknown_service`, validated
  before precedence (search fix, commit `8801167`), on
  `GET /providers/search` (new optional `service_id`), booking
  create and estimate. A known but unmapped service (`towing`) returns
  `422 service_not_dispatchable` only when no resolvable issue
  expertise is present; with a valid issue tag it keeps precedence.
- An unknown issue tag keeps only the legacy no-filter behaviour in
  search/ranking; booking create/estimate still validate strictly.
  No new endpoints, schema changes or migrations were added for
  dispatch.
- Integration: this branch was merged with `origin/main` `3e40d8b`
  (PRs #15/#17/#18/#19) via a merge commit; the web locale overlap was
  resolved keeping both key sets.

### Why

Providers advertise services, so expertise should follow from those
services instead of a free-standing declaration, and dispatch should
match a service-only booking to providers with that service's
expertise. Issue-tag precedence is preserved where an issue is known,
while unknown services fail closed rather than silently matching
everyone.

### Verified (local, this tree)

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/python -m pytest -q` | **290 passed, 96 skipped** (Postgres/Redis unavailable locally) |
| `cd apps/api && .venv/bin/python -m pytest -q tests/test_service_dispatch.py tests/test_matching.py` | **34 passed** |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** (`All checks passed!`) |
| `npm run test:mobile` | **pass** — core 52, customer 133, provider 71 |
| `npm run typecheck:mobile` | **pass** (clean) |
| `bash scripts/scan-secrets.sh` | **pass** (`No obvious credentials found.`) |

### Open

- The 96 local skips need `TEST_POSTGRES_URL`/Redis; CI runs the
  Postgres suites. No local PostgreSQL verification is claimed.
- `towing` is known but not dispatchable, pending a product decision.
- The capability screen was not viewed on a device; CI compiles the
  Android/iOS apps only.

---

## 2026-12-16 — Staging operations reliability (Stage B1)

### Changed

- `app/jobs/expire_offers.py` now takes a PostgreSQL session-scoped advisory
  lease before sweeping, so a second worker, an overlapping systemd tick or a
  manual run cannot sweep concurrently. The per-booking row locks and
  conditional updates keep it idempotent independently of the lease.
- New `app/jobs/expire_offers_worker.py` runs the same sweep every
  `OFFER_EXPIRY_INTERVAL_SECONDS` (60), retries a failure with capped
  exponential backoff (`OFFER_EXPIRY_RETRY_SECONDS`, 10s), and shuts down
  gracefully on `SIGTERM`/`SIGINT` after the in-flight sweep commits.
- `infra/docker-compose.yml`: `expire-offers` is now a long-running worker
  (`restart: unless-stopped`, `stop_grace_period: 30s`) rather than a one-shot.
  The systemd timer keeps its one-minute one-shot cadence and is safe alongside
  it because both take the same lease.
- New `app/services/admin_bootstrap.py` and `app/cli/bootstrap_admin.py`:
  `python -m app.cli.bootstrap_admin --email …` grants the first `admin` role to
  an existing, active, MFA-enabled staging account. It refuses any
  `DEPLOYMENT_ENV` other than `staging`, refuses if an administrator already
  exists, writes the role and `admin.bootstrap` audit row in one transaction,
  and serialises concurrent attempts on PostgreSQL. No password or secret is
  accepted on the command line.
- New `deployment_env` setting (`DEPLOYMENT_ENV`, default `development`). It is
  independent of `APP_ENV`; staging can keep `APP_ENV=production` for the strict
  validators while marking itself as staging for this operation.
- New `docs/STAGING-OPERATIONS.md`: scheduler overlap/retry/shutdown behaviour,
  log events, SQL health checks, bootstrap preconditions, audit queries and
  troubleshooting.
- `.env.example` documents `DEPLOYMENT_ENV`, `OFFER_EXPIRY_INTERVAL_SECONDS` and
  `OFFER_EXPIRY_RETRY_SECONDS`.

### Why

B-04 (recurring expiry) and B-05 (first-admin bootstrap). Compose previously
ran the sweep only once per `up`, and a fresh deployment had no supported way to
create its first administrator without manual SQL. The advisory lease and the
in-Postgres serialisation keep both operations safe under duplicate or
overlapping execution; the environment marker keeps the bootstrap off
production without weakening the strict `APP_ENV=production` validators.

### Verified

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q tests/test_offer_expiry_worker.py tests/test_admin_bootstrap.py tests/test_staging_config.py` | **59 passed** |
| `cd apps/api && .venv/bin/pytest -q` | **293 passed, 96 skipped** (Postgres-only tests skip without `TEST_POSTGRES_URL`) |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** |
| `npm run typecheck` | **pass** |
| `npm --workspace @clutchd/web run test` | **210 passed, 11 skipped** (221 tests) |
| `NEXT_PUBLIC_API_URL=https://staging.example.com npm run build` | **pass** |
| `docker compose --env-file .env -f infra/docker-compose.yml config` | **pass**; renders `app.jobs.expire_offers_worker`, `restart: unless-stopped`, `stop_grace_period: 30s`, both `OFFER_EXPIRY_*` values |
| `python -m app.jobs.expire_offers_worker` / `python -m app.cli.bootstrap_admin --help` | **imports and parser verified**; no database or worker runtime exercised (see limitations) |
| `bash scripts/scan-secrets.sh` | **pass** |
| `git diff --check` | **pass** |

### Open

- The worker exposes health through structured logs and SQL checks, not a
  metrics endpoint (B-14 remains open).
- No customer notification is sent when an offer or booking expires.
- The bootstrap grants the role only; the operator still enrols the account and
  MFA through the normal flows. `DEPLOYMENT_ENV` is an operator-set marker, not
  a hardware-enforced production boundary.
- The systemd timer remains a repository asset; this change does not deploy,
  enable or observe it.
- The Docker daemon was not reachable from the authoring environment
  (`/var/run/docker.sock` permission denied), so Compose was validated with
  `docker compose config` only: no image build or container runtime check. The
  worker loop, retry/backoff and shutdown path are covered by unit tests with a
  stubbed sweep, not by a live container stop.

---

## 2026-12-16 — Stage B1 review remediation (Freebuff)

Third-party review of the Stage B1 work raised two blocking findings (admin MFA
enforcement, deployment identity) and two medium findings (advisory-lock
connection correctness, real PostgreSQL concurrency coverage), plus low-severity
documentation gaps. All are addressed in this entry; the earlier Stage B1 entry
above is left unchanged.

### Changed

- **H-1 — admin MFA is enforced, not optional.**
  `app/core/config.py` rejects `APP_ENV=production` with
  `ADMIN_MFA_REQUIRED=false`. `app/api/deps.py` requires an MFA claim whenever
  `app_env=production`, even if the flag were somehow false.
  `app/cli/bootstrap_admin.py` no longer accepts a `require_mfa` override and
  `app/services/admin_bootstrap.py` always requires `mfa_enabled=true`. There is
  no remaining path that can bootstrap or reach an admin route without MFA.
- **H-2 — the database carries its own deployment identity.**
  New singleton table `deployment_identity` (`id = 1`,
  `environment ∈ {staging, production}`, `initialized_at`, `initialized_by`)
  added by `migrations/versions/0008_deployment_identity.py`. It is created
  empty and written exactly once by
  `python -m app.cli.init_deployment_identity --environment staging`, which
  refuses an existing row (no relabelling), refuses a staging database that
  already holds users, requires the loaded `DEPLOYMENT_ENV` to match the
  requested identity, and records a `deployment.identity.initialized` audit row
  in the same transaction. `app/services/deployment_identity.py` provides the
  non-secret target descriptor (`host:port/database` plus a SHA-256 fingerprint
  of those three fields, never the URL or credentials) and the
  `require_staging_database()` check.
  `app/services/admin_bootstrap.py` now requires **both** the process marker
  (`DEPLOYMENT_ENV=staging`) and the database identity (`staging`); a missing
  row, an unknown value or any mismatch maps to a distinct
  `AdminBootstrapError` and fails closed. The CLI prints the target and identity
  and requires the operator to type the database name before writing.
- **M-1 — the advisory lock and the sweep share one connection.**
  `app/jobs/expire_offers.py` takes `pg_try_advisory_lock` on a dedicated
  connection, commits to end the lock transaction, then builds an
  `async_sessionmaker(bind=connection)` so the sweep commits on that same
  connection before `pg_advisory_unlock` runs in `finally`. A dropped connection
  releases a session lock with the session. Unlock failures are logged
  (`offer_sweep_unlock_failed`), invalidate the DBAPI connection so the lock
  cannot survive in the pool, and are swallowed so they cannot mask the sweep's
  own exception. `run_once()` returns `None` when the lease is lost; the one-shot
  and worker interfaces are unchanged. `POST /admin/offers/sweep` documents that it
  deliberately runs in the request transaction without the lease, relying on row
  locks and conditional updates.
- **M-2 — PostgreSQL concurrency coverage.** New
  `apps/api/tests/test_operations_postgres_concurrency.py` exercises concurrent
  bootstrap (one admin, one audit row), rollback on an aborted transaction, two
  simultaneous sweeps (one skips), and lease release after both a failure and a
  cancellation. The `postgres-concurrency` CI job runs it with the other
  Postgres suites and `REQUIRE_POSTGRES=1`, so a skip is a failure.
- **L-1/L-2 — shutdown and capacity documented.** The runbook now states that
  the 30s `stop_grace_period` is not a guarantee, that a `SIGKILL` rolls back the
  open transaction and PostgreSQL releases the session lock, and that the next
  tick retries. It documents the 500-booking batch limit (about 500/min at a 60s
  interval) and how to detect a growing backlog instead of raising the limit.
- **L-3 — runbook accuracy.** SQL examples use the container's configured
  `POSTGRES_USER`/`POSTGRES_DB` via `exec -T … sh -c 'psql -U "$POSTGRES_USER" -d
  "$POSTGRES_DB"'` with a heredoc. The exit-code table now says `2` only for a
  wrong process `DEPLOYMENT_ENV`; every other refusal is `1`. The CLI writes
  errors to a real `stderr` separate from its injected `stdout`.
- **L-4 — manual sweep bypass documented.** `POST /admin/offers/sweep` keeps its
  current behaviour (no lease) and is documented in the endpoint docstring and
  the runbook; behaviour did not change, so its existing tests stand.
- Docs updated: `docs/STAGING-OPERATIONS.md`, `docs/V2-DATABASE-PLAN.md`,
  `docs/V2-API-PLAN.md`, `docs/V2-ARCHITECTURE.md`, `docs/V2-ROADMAP.md`,
  `README.md`, `.env.example`.

### Why

The Stage B1 review marked the PR **BLOCKED**. `ADMIN_MFA_REQUIRED=false` could
disable the admin MFA control that the deployment safety work assumes, the
bootstrap trusted a process environment variable an operator could override on
the command line, and the advisory lock could be acquired on a different pooled
connection from the one that committed the sweep. Each finding is fixed at the
enforcement point rather than documented around, and the concurrency claims are
now backed by tests that fail if the guard is removed.

### Verified

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q tests/test_admin_bootstrap.py tests/test_offer_expiry_worker.py` | **49 passed** |
| `cd apps/api && .venv/bin/pytest -q` | **315 passed, 101 skipped** (Postgres/Redis-only tests skip without `TEST_POSTGRES_URL`) |
| `cd apps/api && .venv/bin/ruff check app tests` | **pass** |
| `npm run typecheck` | **pass** |
| `npm --workspace @clutchd/domain run test` | **32 passed** |
| `npm --workspace @clutchd/web run test` | **210 passed, 11 skipped** (221 tests) |
| `NEXT_PUBLIC_API_URL=https://staging.example.com npm run build` | **pass** |
| `docker compose --env-file .env -f infra/docker-compose.yml config --quiet` | **pass** |
| `bash scripts/scan-secrets.sh` | **pass** |
| `git diff --check` | **pass** |
| local `pgserver` (plain PostgreSQL, schema from models) exercising lease, sweep, failure/cancel release and concurrent bootstrap | **pass**; one sweep commits, overlapping sweep returns `None`, lease re-acquires after failure and cancellation, concurrent bootstrap yields exactly one admin and one `admin.bootstrap` audit row |
| `apps/api/tests/test_operations_postgres_concurrency.py` against PostGIS + Alembic | **runs in CI** (`postgres-concurrency` job); not executable locally because the authoring environment has no PostGIS |

### Open

- No local PostGIS. The Alembic migration tests and the new concurrency file run
  against the CI PostgreSQL service; the local `pgserver` check used
  `Base.metadata.create_all` instead of the real migration chain.
- The Docker daemon was still unreachable (`/var/run/docker.sock` permission
  denied), so Compose was validated with `docker compose config` only.
- The deployment identity is a database row plus a process marker. Both are
  operator-controlled; together they defeat an inline environment override and
  accidental cross-environment use, but they are not a hardware-attested
  production boundary.
- `ADMIN_MFA_REQUIRED` remains a setting for non-production profiles only; it can
  no longer weaken production.

---

## 2026-12-16 — Stage B1 final review fixes (O-2/O-3/O-4)

Final non-blocking review findings on the Stage B1 remediation. No behaviour
change beyond O-3's cleanup path; no schema, payment or auth change.

### Changed

- **O-3 — advisory-lock release covers the post-acquire commit.**
  `app/jobs/expire_offers.py`: the `connection.commit()` that closes the
  lock-acquisition transaction now sits inside the `try/finally`, so every
  exception or cancellation after a successful `pg_try_advisory_lock` — a failed
  or cancelled commit included — enters cleanup on the same connection:
  rollback, then `pg_advisory_unlock`, then connection invalidation if the
  unlock fails. Cleanup exceptions never replace the original error (pinned by
  tests where the unlock also fails). New stub tests cover cancellation and
  failure of the post-acquire commit; a new PostgreSQL test cancels that commit
  on a real server and proves a separately held probe connection can then
  acquire the lock.
- **O-4 — identity CLI exit codes documented accurately.**
  `docs/STAGING-OPERATIONS.md` now distinguishes argparse usage errors (exit
  `2`, before application code runs — verified with an invalid
  `--environment` choice) from runtime refusals (`0` recorded, `1` refused,
  `2` process/identity mismatch).
- **O-2 — residual risk stated plainly.** The runbook now says database identity
  initialisation is **not tamper-proof**: an empty production database could be
  mislabelled `staging` if the process is misconfigured or its `DEPLOYMENT_ENV`
  is overridden, and the identity alone does not prevent that. Initialisation
  now requires an independently verified, deployment-specific provisioning
  record (created-by record showing deployment, region and endpoint) checked
  against the printed `Database target:` line before the command runs. The
  earlier "defeating an inline override" claim is qualified accordingly: that
  holds for a correctly initialised production database.

### Verified

| Command | Result |
| --- | --- |
| `cd apps/api && .venv/bin/pytest -q tests/test_offer_expiry_worker.py` | **20 passed** (includes O-3 stub tests; existing sweep/failure/cancellation/unlock-failure tests unchanged in outcome) |
| local `pgserver` check incl. cancelling the real post-acquire commit | **pass**; a separately held probe connection acquired the lock afterwards, then a normal sweep ran |
| PostgreSQL concurrency suite (`tests/test_operations_postgres_concurrency.py`, incl. new O-3 test) | **run in CI** (`postgres-concurrency` job, `REQUIRE_POSTGRES=1`); no local PostGIS |
| `python -m app.cli.init_deployment_identity --environment bogus` | **exit 2** (argparse usage error), as documented |
| `ruff check` / `bash scripts/scan-secrets.sh` / `git diff --check` | **pass** (see commit-run results recorded at push time) |

### Open

- The database identity remains operator-controlled (see O-2 above); the
  provisioning-record check is a procedural control, not a technical one.
- A cancellation delivered *during cleanup itself* (rather than during the
  commit or sweep) still relies on connection close/invalidation to drop the
  session lock.

---

## 2026-12-16 — Admin MFA session assurance

Security fix from the PR #20 second audit. Previously admin assurance trusted
`users.mfa_enabled` alone: access tokens minted `mfa=user.mfa_enabled` at
login and at refresh, so a session created before MFA enrolment was silently
upgraded by rotation, and enrolment left those sessions usable.

### Changed

- New per-session `auth_sessions.mfa_verified` (migration
  `0009_auth_session_mfa_verified`, backfilled `false`). It is set only when
  login completes a TOTP challenge (`authenticate()` now returns
  `(user, mfa_verified)`, threaded into `issue_session(..., mfa_verified=...)`
  and stored on the session + copied to the token claim).
- `rotate_refresh()` copies the stored flag verbatim to the replacement
  session and token; it never derives assurance from `user.mfa_enabled`.
- `get_auth()` requires the signed `mfa` claim **and** the session flag to
  agree (`AuthContext.mfa`), so legacy tokens minted from the account flag
  alone cannot pass after migration.
- `require_roles("admin")`, when MFA is mandatory, now requires both
  `user.mfa_enabled` **and** `auth.mfa`. Development behaviour with MFA
  deliberately disabled is unchanged; production still cannot load with
  `ADMIN_MFA_REQUIRED=false`.
- `confirm_mfa_enrolment()` enables MFA and revokes **all** of the user's
  sessions (`revoked_reason="mfa_enrolled"`) in the same transaction —
  including the current one. The user must log in again with password + TOTP.
  Pre-enrolment access tokens get `401 session_revoked`; pre-enrolment refresh
  tokens are rejected. Documented in `docs/V2-API-PLAN.md`.
- Downgrade drops the column; re-upgrading backfills `false` again, so trust
  is never silently restored.

### Verified

| Command | Result |
| --- | --- |
| `pytest -q tests/test_mfa_session_assurance.py tests/test_auth_api.py tests/test_admin_bootstrap.py tests/test_mfa_session_postgres.py` | **49 passed, 2 skipped** (PG locally skipped) |
| `pytest -q` (full API) | **330 passed, 105 skipped** |
| local `pgserver` enrolment check | uncommitted enrolment invisible to a second connection and rolled back cleanly; committed enrolment revoked the session (`mfa_enrolled`) and the old refresh token was rejected |
| `alembic heads` + offline upgrade/downgrade SQL for 0009 | head `0009_auth_session_mfa_verified`; renders `ADD COLUMN mfa_verified BOOLEAN DEFAULT false NOT NULL` / `DROP COLUMN` |
| domain / web tests | **32 pass / 210 pass, 11 skipped** |
| `make typecheck` + production build | **pass** |
| `ruff check` / `scripts/scan-secrets.sh` / `git diff --check` | **pass** |
| PostgreSQL suites (migrations incl. legacy-row default test, MFA session transactions) | **run in CI**; no local PostGIS |

### Open

- Users with live pre-migration sessions are logged out of admin assurance
  (not of the app): they keep working non-admin routes, but admin routes
  require a fresh password + TOTP login. This is intentional.
- The web client currently lets a user continue after `POST /auth/mfa/enable`
  returns 204; its next authenticated call now returns `401`, which the API
  client's existing handling surfaces as a re-login. No web change was needed.

---

## 2026-12-17 — Encrypted backups and restore automation

Production-quality host-side backup tooling: PostgreSQL custom-format dumps
streamed (never written unencrypted to disk) into client-side-encrypted
Restic snapshots on a generic S3-compatible backend, Caddy state archiving,
retention/verification, a safe restore drill, and systemd scheduling assets.
No bucket/server provisioned, nothing deployed, no credentials committed.

### Changed

- `scripts/backup-lib.sh`: shared config/validation — env files (backup +
  deployment), password-file permission check (0600, no group/other bits,
  contents never printed), S3 credential presence checks, repository
  deployment-guard, `flock` host lock, deployment-identity validation
  against the database row, compose/direct DB access modes.
- `scripts/backup-postgres.sh`: `pg_dump -Fc` streamed into
  `restic backup --stdin` with `app/env/kind/stamp` tags; fails on any
  dump/upload error and verifies the snapshot landed.
- `scripts/backup-caddy.sh`: tar stream of Caddy `/data` + `/config` into
  the same repository.
- `scripts/backup-init.sh`, `backup-snapshots.sh`, `backup-verify.sh`
  (`restic check`, optional `--read-data` full mode), `backup-retention.sh`
  (14 daily / 8 weekly / 12 monthly defaults; **dry-run preview by default**,
  `--apply` for `forget --prune`, scoped to this deployment's tags),
  `backup-status.sh` (latest per kind + staleness gate).
- `scripts/restore-drill.sh`: restores a chosen/`latest` snapshot into a
  uniquely named scratch database, validates essential tables, migration
  revision, restored deployment identity and PostGIS, and reports. It
  refuses the application database as a target, never drops anything except
  its own pattern-matched scratch after a passed validation with explicit
  `--cleanup-scratch`, and retains + names failed scratches for inspection.
- `infra/systemd/clutchd-backup{,-retention,-verify}.{service,timer}`:
  hardened oneshot units + daily/weekly timers. **Not installed or enabled**
  by anything in this repo.
- `.env.backup.example` (placeholders only) and `docs/BACKUP-RESTORE.md`
  (dependencies, init, generic S3 config, permissions, schedules, retention,
  restore, interrupted/corrupted recovery, RPO/RTO assumptions). Explicitly
  does not claim any remote storage is configured.
- Tests: `apps/api/tests/test_backup_restore.py` (local encrypted repo,
  identity gating, lock, interrupted backup, corruption detection, retention
  preview/apply, restore drill incl. retain-on-failure and source-target
  refusal, Caddy archive) and a `backup-restore` CI job (PostgreSQL 16 +
  PostGIS service, pinned Restic, ShellCheck, `REQUIRE_BACKUP_TOOLS=1`).

### Verified

| Command | Result |
| --- | --- |
| `pytest -q tests/test_backup_restore.py` (local pgserver + local Restic repo, synthetic data) | **16 passed** |
| ShellCheck on `scripts/*.sh` | **pass** (no findings) |
| `ruff check` / secret scan / `git diff --check` | **pass** |
| CI `backup-restore` job (PostGIS restore drill) | **see PR body** |

### Open

- A real S3-compatible bucket, credentials, host installation of Restic, and
  systemd enablement remain deployment-host tasks; none is provisioned here.
- Redis state is intentionally not backed up (operational cache only), so
  RPO for PostgreSQL is bounded by the daily cadence (~24h) until the
  schedule is tightened.

#### Final safety fix (same day)

Review found the drill's unfiltered `latest` could select a Caddy snapshot
in the shared repository, Restic multi-`--tag` filters are OR-ed (retention
was therefore broader than intended), and the drill never validated the
source server's identity. Fixed: comma-separated AND tag filters everywhere
(filtering is also re-checked in Python), tag-verified snapshot resolution
(newest PostgreSQL snapshot by timestamp, explicit IDs tag-checked, no
`latest` fallback), source identity validation before scratch creation,
backup-env-file permission enforcement before sourcing, identity validation
before `backup-init.sh`'s existing-repository no-op, and pg_restore error
classification tightened to `pg_restore:`/`ERROR:`/`FATAL:` diagnostics
(benign only when every diagnostic is the unrecognized-GUC class). Backup
tests grew 16 → **28 passed** locally, incl. PostgreSQL-after-Caddy
selection, explicit Caddy/other-env refusal, no-scratch-on-failed-selection,
source-identity mismatch, and pg_restore compat/mixed/fatal stub cases.

Follow-up (same day): systemd units now set `CacheDirectory=clutchd-restic`
(mode `0750`) + `RESTIC_CACHE_DIR=/var/cache/clutchd-restic` so Restic can
cache under `ProtectSystem=strict`; the misleading `ExecStartPre` flock
check was removed — it only held the lock while `true` ran, and the scripts'
own fd-held flock is the single, accurately documented lock holder. Verified
with `systemd-analyze verify` and a live user-manager sandbox probe (cache
created 0750 by systemd, env visible, Restic init+backup succeeded under
`ProtectSystem=strict`); the test harness now runs Restic with a configured
`RESTIC_CACHE_DIR` and asserts it is populated.

Last correctness pass (same day): `BACKUP_LOCK_INHERITED=1` alone no longer
bypasses locking — the inherited path verifies fd 9 is open, refers to the
same device+inode as the configured lock file, and that the lock is
actually held (a probe flock must fail), else it fails closed; values
injected via backup.env/systemd EnvironmentFile are therefore inert.
`pg_restore` stderr classification is now line-strict: every non-empty line
must be the exact `transaction_timeout` diagnostic, its `Command was:`
continuation, or the `errors ignored on restore: N` summary with N matching
the diagnostic count — compat+Killed/Terminated/arbitrary/fatal all fail
closed with the scratch retained. Backup tests: **41 passed**.

Edge-case correction (same day): inherited-lock acceptance now validates
fd 9 directly with `flock -n 9` (same-OFD relock succeeds, contended fd
fails closed, unlocked fd with no holder acquires) instead of a
separate-open probe that another process's lock could defeat; and the
`pg_restore` compatibility tolerance is anchored exact-match with count
enforcement (diagnostics = Command-was continuations = summary count,
exactly one summary), so suffixes, missing/duplicate continuations, and
bad counts all fail closed. Backup tests: **47 passed** locally.

Final observations (same day): runbook credential examples now uniformly
create files `clutchd:clutchd` 0600 under `/etc/clutchd` 0750 (no
root-owned creation examples remain), and `POSTGRES_PASSWORD` is kept as an
unexported shell variable — direct-mode auth uses the temporary `0600`
PGPASSFILE only, compose mode reads its explicit `--env-file` as before.
Follow-up: inherited `PGPASSWORD` (even empty-but-present, which a
non-empty-string check misses) is now explicitly unset after config load
and stripped via `env -u` in `run_direct_pg`, so direct auth uses the
PGPASSFILE exclusively; parametrized absent/empty/non-empty guard tests
pass (backup suite **50 passed**).

Audit follow-up (same day): the password guard test now exercises
`backup-postgres.sh` against a real delegating `pg_dump` stub (presence
checks, PGPASSFILE mode/content verification, execution marker, temp-file
removal) across absent/empty/wrong `PGPASSWORD` and inherited
`POSTGRES_PASSWORD` cases, and the library sanitizes the environment as
its first action (pure-Bash root resolution, parameter-expansion sourcing
in every entry script) so even `dirname`/`stat` helpers spawned during
initialization cannot inherit either password variable — proven with PATH
shims. Backup tests: **52 passed**.

Final safety remediation (same day, F-1…F-5): the shared lock no longer
falls back to `/tmp` (per-service under `PrivateTmp`) — the configured lock
file is opened directly and the run fails closed if it cannot be, proven by
readonly-parent/missing-parent tests and a live two-unit `PrivateTmp=true`
probe where the same-lock contender failed and a different-lock contender
succeeded. Snapshot selection is tag-verified with source-identity gating;
`pg_restore` failures are tolerated only when every diagnostic is the
unrecognized-GUC class (empty/`Killed`/`Terminated`/fatal/mixed all fail
closed with the scratch retained). Credential files must be
`clutchd:clutchd` 0600 under a traversable `/etc/clutchd` (documented with
exact install commands; root-owned 600 is insufficient). The backup service
now runs `scripts/backup.sh`, one lock across the PostgreSQL + Caddy pair
(children inherit via `BACKUP_LOCK_INHERITED`, no nested flock). Manual
cancellation must target the process group (children inherit the lock fd);
systemd's cgroup kill is safe by default. Backup tests: **35 passed**.

---

## 2026-12-23 — Virtual Garage profile management (VG-01)

### Changed

- Backend: `ProviderOut` now exposes a structured optional
  `virtual_garage_details` object backed by the existing
  `virtual_garage_details` table (no migration, no new table).
  `virtual_garage` creation accepts `storage_capacity` (non-negative int),
  `access_hours` (≤80 chars) and `pickup_available`; supplying them for any
  other kind is rejected (422) instead of silently dropped.
  `PATCH /providers/{id}` accepts partial VG updates (only submitted keys
  change; a legacy VG provider without a details row gets one created),
  plus `city`, and maps wire `lat`/`lon` onto `base_lat`/`base_lon` —
  previously `lat`/`lon` updates were setattr'd onto non-column attributes
  and silently lost. Ownership still goes through `owned_provider`; search
  shape unchanged (`ProviderMatchOut` carries the nested object or null).
- Provider mobile app: the capability screen now maintains the full
  business profile in create *and* edit mode (seeded from server values,
  edited fields preserved, coordinates sent only when explicitly
  re-picked), with a Virtual-Garage-only section for capacity (validated
  whole-number input), access hours and a pickup `Switch`. The Account
  screen displays saved VG details and an Edit Profile action.
  `updateProviderProfile` sends only provided keys. Contracts
  (`VirtualGarageDetails`) and EN/TA locales updated together.
- No pricing, booking lifecycle, KYC-upload, role, or dispatch changes;
  `verified`/`available` remain server-owned.

### Verified

| Command | Result |
| --- | --- |
| `pytest -q tests/test_virtual_garage_profile.py` | **10 passed** |
| Full API suite | **365 passed, 157 skipped** locally |
| `npm run typecheck:mobile` (+ web `make typecheck`) | **pass** |
| `npm run test:mobile` | core 52, customer 133, provider **78 passed** |
| `expo install --check` + Expo Doctor (both apps) | up to date; **20/20** each |
| Ruff / ShellCheck / secret scan / `git diff --check` | **pass** |

### Open

- Follow-up corrections (same day): `storage_capacity` is bounded by
  `MAX_STORAGE_CAPACITY = 2_147_483_647` (signed-32-bit PostgreSQL INTEGER)
  on both create and update — schema-level parity on SQLite too, no
  migration; `display_name` is stripped by a `mode="before"` field
  validator on both `ProviderIn` and `ProviderUpdate` (an explicitly
  supplied null `display_name` on update is likewise 422 — omission is how
  callers preserve the saved name), so whitespace-only names are 422
  instead of stored empty; provider-app
  `errors.virtual_garage_only` / `errors.invalid_virtual_garage_details`
  locales added (EN/TA). VG backend tests: **14 passed**; provider mobile
  tests: **80 passed**.
- Physical-garage details (`bay_count`/`opening_hours`) remain write-only on
  creation as before; VG-style editing for physical garages is a follow-up.
- KYC remains identifier-only (no document upload), unchanged.

---

## 2026-12-31 — Baseline verification and documentation reconciliation (M0)

### Changed

- Created isolated development worktree `/home/darkdevil/ClutchD-2.0-m0-docs`
  on branch `docs/m0-baseline-reconciliation` from verified `origin/main`
  (`88f17e90cdb893827e521bb90c7c3ff5754cc0fc`, PR #24 VG-01).
- Original checkout (`/home/darkdevil/ClutchD-2.0`, divergent
  `feat/scheduling-dispatch-reliability` at `c16cda7`) and its untracked
  `docs/PHASE-1-1-ARCHITECTURE-ASSESSMENT.md` (written against `171f367` and
  migrations `0003`–`0006`) were left completely untouched and not merged
  because `origin/main` is already at migration `0009`.
- Reconciled stale statements in `docs/V2-ROADMAP.md` (recorded `towing`
  launch exclusion, merged PR #14/#15/#17/#18 hosted checkout & CSP, merged
  PR #21 session-level admin MFA, merged PR #19/#20/#23 staging & backup
  assets, and `ADR-0007`), `README.md` (`## Status`), and
  `docs/V2-ARCHITECTURE.md` (recurring offer-expiry worker).
- Added `docs/PROGRESS-LOG.md` to track milestones, verified tests, PR status,
  external owner dependencies, and next actions.
- Documentation-only change; no runtime code, schema, or deployment changes.

### Verified

All baseline checks were executed on clean `88f17e9` before documentation edits:

| Command | Result |
| --- | --- |
| `make lint` | exit 0 (`All checks passed!`) |
| `make secret-scan` | exit 0 (`No obvious credentials found.`) |
| `make typecheck` | exit 0 (`@clutchd/web`) |
| `make typecheck-mobile` | exit 0 (`mobile-core`, `mobile-customer`, `mobile-provider`) |
| `make test-api` | exit 0 (**369 passed, 157 skipped**, 21 Starlette 422 deprecation warnings; 430.11s) |
| `make test-domain` | exit 0 (**32 passed, 0 failed, 0 skipped**) |
| `make test-web` | exit 0 (**210 passed, 0 failed, 11 skipped**; Redis-backed geocoder tests skipped locally) |
| `make test-mobile` | exit 0 (**core 52, customer 133, provider 80 passed**; 0 skipped) |
| `make build` | exit 0 (Next.js 16.2.3 Turbopack, 21/21 static pages) |
| `make doctor-mobile` | exit 0 (**20/20** checks each for customer and provider) |

PostgreSQL 16 + PostGIS, Redis 7, Restic (`psql`/`redis-server`/`restic`),
Playwright Chromium, Android Gradle, and macOS iOS simulator jobs were not
executed on this Linux host and remain CI-verified only.

### Open

- M1: VG-02 architecture closure & adversarial security review (resolving all
  12 documented blockers before any VG-02 migration or code).
- M2a–M2e: VG-02 implementation slices (schema/storage/upload, ClamAV
  scanner, admin preview/review & verification gate, native provider upload,
  retention/deletion).
- M3–M7: Provider ops, Razorpay sandbox E2E & refunds, notifications & Redis
  WS fan-out, admin/legal/account-deletion/a11y/device QA, and ops readiness.

---

## 2026-12-31 — VG-02 KYC schema, PG roles, storage adapter & bounded upload (M2a)

### Changed

- Canonical taxonomy (`packages/domain/taxonomy.json`, TS & Python loaders):
  added `superseded` to `kyc_statuses` and added `kyc_upload_statuses`,
  `kyc_scan_statuses`, and `kyc_rejection_reasons` (EN & TA labels).
- Pure domain modules: `apps/api/app/domain/kyc_state.py` (state transitions
  and evidence-eligibility rules) and `apps/api/app/domain/kyc_media.py`
  (magic-byte MIME sniffing, constant-time SHA-256 hex/base64 verification,
  printable-ASCII idempotency keys).
- Storage adapter & config: `apps/api/app/services/kyc_storage.py`
  (`S3KycObjectStore` targeting AWS S3 `ap-south-1` / MinIO + dev/test
  `LocalFakeKycObjectStore`), `boto3>=1.35,<2` in `pyproject.toml`, and
  production boot guards in `Settings._check_kyc_storage`.
- Schema & migration `0010_kyc_evidence_lifecycle`: added upload/scan/review/
  supersession/deletion lifecycle columns to `provider_kyc_documents`,
  `kyc_grandfather_snapshot` table, portable ANSI CHECK constraints,
  `uq_kyc_provider_idempotency` partial unique index, `ix_kyc_scan_queue`,
  PostgreSQL `trg_kyc_grandfather_guard` trigger, and fail-closed downgrade
  guard for `superseded` or non-legacy `completed` rows.
- Upload API: `POST /api/v1/providers/{provider_id}/kyc/upload` (bounded 64 KiB
  streaming, hard 8 MiB abort, provider row lock, active-doc & 24h quotas,
  idempotency replay, version pinning) and `KYC_ALLOW_LEGACY_IDENTIFIER_ONLY`
  retirement flag on `POST /{provider_id}/kyc` (`410 kyc_upload_required`).
- Web error mappings & EN/TA dictionaries updated for all new KYC error codes.
- CI updated (`kyc_grandfather_snapshot` in migration allowlist +
  `tests/test_kyc_postgres_roles.py` in `postgres-concurrency`).

### Verified

| Command | Result |
| --- | --- |
| SQLite `alembic upgrade head && alembic check && alembic downgrade 0009_auth_session_mfa_verified && alembic upgrade head` | exit 0 (`No new upgrade operations detected.`) |
| `make lint` | exit 0 (`All checks passed!`) |
| `make secret-scan` | exit 0 (`No obvious credentials found.`) |
| `pytest -q tests/test_kyc_domain.py tests/test_kyc_upload.py tests/test_booking_flow.py tests/test_booking_wizard.py tests/test_service_dispatch.py tests/test_payment_lifecycle.py` | exit 0 (**83 passed**, 3 Starlette 422 warnings; 130.91s) |
| `npm --workspace @clutchd/domain run test` | exit 0 (**32 passed**, 0 skipped) |
| `npm --workspace @clutchd/web run test` (incl. `api-errors.test.ts`) | exit 0 (**210 passed, 11 skipped**) |
| `npm run typecheck && npm run typecheck:mobile` | exit 0 |
| `npm run test:mobile` | exit 0 (**core 52, customer 133, provider 80 passed**) |
| `make build` | exit 0 (Next.js 16.2.3 Turbopack, 21/21 pages) |

PostgreSQL role/trigger tests (`test_kyc_postgres_roles.py`), full PG
migrations/concurrency, Redis geocoder, Restic, Playwright, and native builds
run in GitHub Actions CI.

### Open

- M2b: ClamAV malware scanner & durable lease worker.
- M2c: Admin review transition/lock enforcement, verification gate & safe
  rasterized PNG preview.
- M2d: Native Provider mobile KYC upload UI & EN/TA copy.
- M2e: Configurable DPDP retention, version-aware deletion & orphan sweeper.

---

## 2026-12-31 — VG-02 ClamAV malware scanner & durable lease worker (M2b)

### Changed

- Added scanner settings (`KYC_SCANNER_BACKEND`, ClamAV host/port/timeout,
  signature max age, lease seconds, max attempts, batch/interval/retry) in
  `apps/api/app/core/config.py`; production validator refuses
  `KYC_SCANNER_BACKEND != "clamav"`.
- Added `apps/api/app/services/kyc_scanner.py` with `ClamAvScanner`
  (async TCP `zVERSION` signature freshness + `zINSTREAM` scanning),
  `FakeMalwareScanner` (EICAR detection + fault injection for dev/tests), and
  `parse_clamav_version`.
- Added `apps/api/app/jobs/scan_kyc.py` (signature-freshness gate, lease-fenced
  claiming with `SKIP LOCKED` on PostgreSQL, exact pinned `storage_version_id`
  read, SHA-256 & magic-byte re-verification, quarantine + audit for infected
  files, terminal error on integrity mismatch or max attempts).
- Added `apps/api/app/jobs/scan_kyc_worker.py` (recurring loop with graceful
  `SIGTERM`/`SIGINT` shutdown and capped exponential backoff).
- Extended `/health/ready` to report `checks.kyc_scanner` and return `503`
  when `KYC_SCANNER_BACKEND=clamav` and signatures are stale or unreachable.
- Added `apps/api/tests/test_kyc_scanner.py`.

### Verified

| Command | Result |
| --- | --- |
| `make lint` | exit 0 (`All checks passed!`) |
| `make secret-scan` | exit 0 (`No obvious credentials found.`) |
| `git diff --check` | exit 0 |
| `pytest -q tests/test_kyc_domain.py tests/test_kyc_upload.py tests/test_kyc_scanner.py tests/test_admin_bootstrap.py tests/test_staging_config.py` | exit 0 (**95 passed**, 0 skipped; 104.71s) |

### Open

- M2c: Admin review transition/lock enforcement, verification gate & safe
  rasterized PNG preview.

---

## 2026-12-31 — VG-02 admin review gate, lock ordering & safe preview (M2c)

### Changed

- Added `apps/api/app/services/kyc_preview.py` (bounded server-side PNG
  rasterizer using Pillow + `pdftoppm`/`pdfinfo` subprocess caps; max 10 pages,
  2000 px, 25 MP, EXIF-stripped; fails closed with `422 preview_unavailable`).
- Added `pillow>=10.4,<12` to `apps/api/pyproject.toml`.
- Added `review_kyc_document`, `verify_provider_with_kyc_gate`,
  `admin_kyc_payload`, and `load_clean_evidence_bytes` in
  `apps/api/app/services/kyc.py` enforcing `providers -> document` lock order,
  canonical `kyc_state.py` transitions (incl. `rejection_reason` and
  `superseded_by_document_id`), reviewer snapshots, and the evidence-backed
  verification gate.
- Extended `apps/api/app/api/v1/admin.py`: filterable `GET /admin/kyc`,
  `GET /admin/kyc/{id}/preview`, `GET /admin/kyc/{id}/preview/pages/{page}`
  (headers: `nosniff`, `default-src 'none'; sandbox`, `no-store, private`,
  audited), and updated `review`/`verify` routes.
- Updated `apps/web/src/app/admin/page.tsx` with upload/scan badges,
  canonical rejection-reason dropdown, `evidence_eligible` approve guard, and
  safe blob-URL `<img>` preview modal with `URL.revokeObjectURL` cleanup.
- Mapped `preview_unavailable` and new admin KYC copy in EN/TA.
- Updated booking/dispatch test helpers (`tests/kyc_test_helper.py`), added
  `tests/test_kyc_admin_review.py` and `tests/test_kyc_postgres_concurrency.py`
  (wired into CI).

### Verified

| Command | Result |
| --- | --- |
| `make lint` | exit 0 (`All checks passed!`) |
| `make secret-scan` | exit 0 (`No obvious credentials found.`) |
| `pytest -q tests/test_kyc_admin_review.py` | exit 0 (**2 passed** incl. `PRAGMA foreign_keys=ON` snapshot survival; 5.49s) |
| `pytest -q` (affected suite: `kyc_domain`, `kyc_upload`, `kyc_scanner`, `booking_flow`, `booking_wizard`, `service_dispatch`, `payment_lifecycle`) | exit 0 (**93 passed** in prior run; only helper typo fixed in `test_kyc_admin_review.py`) |
| `npm run typecheck && npm run typecheck:mobile` | exit 0 |
| `npm --workspace @clutchd/domain run test` | exit 0 (**32 passed**) |
| `npm --workspace @clutchd/web run test` (incl. `admin.test.ts` + `api-errors.test.ts`) | exit 0 (**210 passed, 11 skipped**) |
| `make build` | exit 0 (Next.js 16.2.3 Turbopack, 21/21 pages) |

### Open

- M2d: Native Provider mobile KYC upload UI & EN/TA copy.

---

## 2026-12-31 — VG-02 native Provider KYC evidence upload (M2d)

### Changed

- Updated `packages/mobile-core/src/api/client.ts` to send `FormData` bodies
  directly without JSON stringification or `Content-Type: application/json`,
  preserving Bearer auth and `Idempotency-Key`.
- Added `uploadKycDocument` and extended `KycRecord` in
  `apps/mobile-provider/src/lib/providers-api.ts`; marked `submitKyc`
  deprecated.
- Replaced demo-only picker handling in
  `apps/mobile-provider/app/(app)/kyc.tsx` with genuine multipart upload
  (PDF/JPEG/PNG allowlist, 8 MiB client guard, stable `Idempotency-Key` per
  selected file for safe retries, upload/scan/review status display, and
  canonical rejection reason).
- Added EN/TA copy and error mappings for all VG-02 KYC error codes in
  `apps/mobile-provider/src/locales/{en,ta}.ts`.
- Added `FormData` unit tests in `packages/mobile-core/tests/api-client.test.ts`
  and `apps/mobile-provider/tests/providers-api.test.ts`.

### Verified

- `npm run typecheck:mobile` — exit 0
- `npm run test:mobile` — exit 0 (mobile-core **53 passed**, mobile-customer **133 passed**, mobile-provider **81 passed**, 0 failed, 0 skipped)
- `make secret-scan` — exit 0

### Open

- M2e: Configurable DPDP retention, version-aware deletion & orphan sweeper.

---

## 2026-12-31 — VG-02 M2e: Configurable DPDP retention, version-aware deletion & orphan sweeper

### Changed

- Added non-destructive-by-default retention configuration to
  `apps/api/app/core/config.py`: `kyc_retention_enforcement_enabled=False`,
  `kyc_retention_days_incomplete=7`, `kyc_retention_days_rejected=90`,
  `kyc_retention_days_superseded=180`, `kyc_auto_delete_infected=False`, and
  `kyc_orphan_min_age_hours=24`.
- Extended `StoredObjectRef` with `last_modified` and added version-list
  pagination to `S3KycObjectStore.list_keys` (and timestamp tracking helpers in
  `LocalFakeKycObjectStore`) in `apps/api/app/services/kyc_storage.py`.
- Added `apps/api/app/jobs/kyc_retention.py` implementing
  `run_kyc_retention_sweep` (dry-run default, DB-first `deleted_at` markers,
  durable version-aware `delete_object_version` retry setting
  `storage_deleted_at` with `AuditLog(action='kyc.storage_deleted')`,
  active `approved` preservation, `infected` hold unless explicitly enabled,
  and aged `kyc/` orphan sweeper with `AuditLog(action='kyc.orphan_deleted')`).
- Added `apps/api/tests/test_kyc_retention.py`.

### Verified

- `make lint` — exit 0 (`All checks passed!`)
- `make secret-scan` — exit 0 (`No obvious credentials found.`)
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_kyc_domain.py apps/api/tests/test_kyc_upload.py apps/api/tests/test_kyc_scanner.py apps/api/tests/test_kyc_admin_review.py` — **33 passed** (before fixture rename in `test_kyc_retention.py`)
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_kyc_retention.py` — **3 passed** in 6.56s

### Open

- Owner/legal sign-off required before enabling
  `KYC_RETENTION_ENFORCEMENT_ENABLED=true` or `KYC_AUTO_DELETE_INFECTED=true`
  in production.

---

## 2026-12-31 — M3: Provider operations (Physical Garage PATCH, earnings, team, penalties)

### Changed

- Added `physical_garage_details` relationship on `Provider` and back-pop on
  `PhysicalGarageDetails` in `apps/api/app/models/provider.py`.
- Added `PhysicalGarageDetailsOut`, `ProviderMemberIn`, `ProviderMemberOut`,
  `ProviderEarningItemOut`, `ProviderEarningsOut`, and `ProviderPenaltyIn` in
  `apps/api/app/schemas/__init__.py`. Enforced `bay_count`/`opening_hours` as
  `physical_garage`-only on create and PATCH.
- Added `_pg_payload`, Physical Garage PATCH support, `provider_earnings`
  (captured payments only, integer paise), `list_provider_members`,
  `add_provider_member`, `remove_provider_member`, and `set_provider_penalty`
  in `apps/api/app/services/providers.py`.
- Added `GET /api/v1/providers/{id}/earnings`,
  `GET/POST /api/v1/providers/{id}/members`, and
  `DELETE /api/v1/providers/{id}/members/{member_user_id}` (owner-only mutating
  routes) in `apps/api/app/api/v1/providers.py`.
- Added audited `POST /api/v1/admin/providers/{id}/penalty` (admin + MFA,
  mandatory reason, takes provider offline immediately, optional `suspend`) in
  `apps/api/app/api/v1/admin.py`.
- Added EN/TA error mappings for `physical_garage_only`,
  `invalid_physical_garage_details`, `member_exists`, `cannot_remove_owner`,
  and `penalty_reason_required` in `apps/web/src/lib/api.ts`, `en.ts`, and
  `ta.ts`.
- Added `apps/api/tests/test_provider_ops.py`.

### Verified

- `make lint` — exit 0 (`All checks passed!`)
- `make secret-scan` — exit 0 (`No obvious credentials found.`)
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_provider_ops.py` — **3 passed** (1 Starlette 422 deprecation warning) in 6.76s
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_virtual_garage_profile.py apps/api/tests/test_service_dispatch.py` — **39 passed** (ran with `test_provider_ops.py` before fixture updates)

### Open

- Mobile/web UI surfaces for Physical Garage editing, earnings tab, team
  management, and admin penalty controls follow on top of these endpoints.

---

## 2026-12-31 — M4: Admin refund workflow & IST daily settlement reconciliation summary

### Changed

- Added `PaymentRefundIn` in `apps/api/app/schemas/__init__.py`.
- Added `request_or_record_refund` (never simulates real gateway refunds:
  queues `refund_pending` + deduplicated `payment.refund_required` outbox event
  when no `gateway_refund_id` is supplied, transitions to `refunded` only when
  an actual external refund reference is recorded, audited via `AuditLog`) and
  `daily_payment_summary` (IST `Asia/Kolkata` day window, integer-paise totals
  by status & captured method, manual-reconciliation and gateway-mismatch counts)
  in `apps/api/app/services/payments.py`.
- Added `POST /api/v1/admin/payments/{payment_id}/refund` and
  `GET /api/v1/admin/payments/daily-summary` in `apps/api/app/api/v1/admin.py`.
- Added EN/TA mapping for `invalid_payment_state` in
  `apps/web/src/lib/api.ts`, `en.ts`, and `ta.ts`.
- Added `apps/api/tests/test_payment_admin_ops.py`.

### Verified

- `make lint` — exit 0 (`All checks passed!`)
- `make secret-scan` — exit 0 (`No obvious credentials found.`)
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_payment_admin_ops.py` — **2 passed** in 4.53s

### Open

- Live Razorpay sandbox end-to-end verification requires owner-supplied test
  API keys and webhook secret.

---

## 2026-12-31 — M4 hardening: migration 0011, manual attestation, locking & PG concurrency

### Changed

- Added `apps/api/migrations/versions/0011_payment_refund_evidence.py`
  (revises `0010_kyc_evidence_lifecycle`) and matching columns/constraints on
  `Payment` (`refund_reference`, unique normalized
  `refund_reference_normalized`, `refund_source`,
  `refund_attested_by_user_id`). Updated `HEAD_REVISION` in
  `apps/api/tests/test_migrations_postgres.py`.
- Hardened `request_or_record_refund` in `apps/api/app/services/payments.py`:
  `SELECT ... FOR UPDATE` on PostgreSQL, `attestation_confirmed=True` required
  for manual attestation (never claims gateway verification), normalized
  reference uniqueness check + `IntegrityError` handling, nested-savepoint
  outbox dedupe, and distinct `payment.refund_manually_attested` audit action.
- Updated `daily_payment_summary` to aggregate `captured` by `captured_at`,
  `refunded` by `refunded_at`, and non-settled statuses by `created_at`, with
  `aggregation_semantics` and `captured_without_timestamp_count`.
- Added EN/TA mappings for `refund_attestation_required` and
  `duplicate_refund_reference` in `apps/web/src/lib/api.ts`, `en.ts`, `ta.ts`.
- Added `apps/api/tests/test_payment_refund_concurrency.py` and wired it into
  `.github/workflows/ci.yml` (`postgres-concurrency`).

### Verified

- SQLite `alembic upgrade head && alembic check && alembic downgrade 0010_kyc_evidence_lifecycle && alembic upgrade head` — exit 0, zero drift
- `make lint` — exit 0
- `make secret-scan` — exit 0
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_payment_admin_ops.py apps/api/tests/test_payment_lifecycle.py` — **17 passed** (1 Starlette 422 deprecation warning) in 55.29s

### Open

- Authoritative Razorpay Refund API execution and live sandbox E2E remain
  external dependencies pending owner-supplied test credentials.

---

## 2026-12-31 — M5: Notification adapters, durable outbox worker & Redis WS fan-out

### Changed

- Extended `apps/api/app/ws/manager.py` with optional Redis pub/sub fan-out
  (`set_publisher`, `handle_pubsub_message`, origin-based echo suppression)
  while preserving single-process fallback.
- Added `apps/api/app/services/notifications.py` with `EmailSender`,
  `SmsSender`, and `PushSender` protocols, dev/test recording adapters,
  fail-closed `UnconfiguredPushSender`, and `persist_and_notify_user`.
- Added `apps/api/app/jobs/dispatch_outbox.py` processing notification topics
  only (`NOTIFICATION_TOPICS`), with `FOR UPDATE SKIP LOCKED` on PostgreSQL,
  exponential retry backoff, dead-letter capping (`MAX_ATTEMPTS = 5`), and
  explicit exclusion of financial reconciliation topics.
- Added `apps/api/tests/test_notifications_realtime.py`.

### Verified

- `make lint` — exit 0 (`All checks passed!`)
- `make secret-scan` — exit 0 (`No obvious credentials found.`)
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_notifications_realtime.py` — **2 passed** in 2.60s

### Open

- Live transactional email, India DLT SMS/OTP, and FCM/Expo push delivery
  require owner-supplied external provider credentials.

---

## 2026-12-31 — M6: Admin booking inspection/override, account export/deletion & draft EN/TA legal pages

### Changed

- Added `BookingOverrideIn` and `AccountDeleteIn` in
  `apps/api/app/schemas/__init__.py`.
- Added `GET /api/v1/admin/bookings/{booking_id}` (full timeline, offers,
  payments) and audited `POST /api/v1/admin/bookings/{booking_id}/override`
  (admin + MFA, mandatory reason, `AuditLog(action='booking.admin_override')`)
  in `apps/api/app/api/v1/admin.py`.
- Added `GET /api/v1/me/export` (DPDP-friendly JSON export excluding secrets,
  hashes, and other users' data) and `POST /api/v1/me/delete-request`
  (requires `confirm: true`, deactivates account, revokes all active sessions,
  audits `account.deletion_requested`, preserves legally required ledger rows)
  in `apps/api/app/api/v1/me.py`.
- Added bilingual draft pages under `apps/web/src/app/legal/{terms,privacy,cancellation}/page.tsx`
  explicitly marked pending human/legal review before public launch.
- Added EN/TA mapping for `delete_confirmation_required` in
  `apps/web/src/lib/api.ts`, `en.ts`, and `ta.ts`.
- Added `apps/api/tests/test_m6_admin_account.py`.

### Verified

- `make lint` — exit 0 (`All checks passed!`)
- `make secret-scan` — exit 0 (`No obvious credentials found.`)
- `git diff --check` — exit 0
- `apps/api/.venv/bin/pytest -q apps/api/tests/test_m6_admin_account.py` — **2 passed** in 5.62s

### Open

- Legal pages require human/legal approval before public launch.
- Physical Android device QA, iOS Simulator QA, and app-store submission
  checklists remain external/release steps.

---

## 2026-12-31 — M7: Production operations runbooks & launch readiness docs

### Changed

- Added `docs/PRODUCTION-RUNBOOKS.md` covering Compose/systemd supervision,
  health/alert thresholds, JWT/Razorpay/admin-MFA/compromised-admin rotation
  procedures, migration checklist (`0011_payment_refund_evidence`), backup &
  restore drill steps, and the external owner launch checklist.
- Updated `docs/PROGRESS-LOG.md` with the verified status of PRs #25–#36 and
  explicit external owner dependencies.

### Verified

- `make secret-scan` — exit 0
- `git diff --check` — exit 0

### Open

- No staging or production deployment executed; awaits explicit owner
  authorization and external credentials.

---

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
