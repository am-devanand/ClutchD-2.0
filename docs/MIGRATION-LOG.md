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
