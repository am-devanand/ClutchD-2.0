# ClutchD 2.0 — Autonomous Engineering Progress Log

Permanent tracking record maintained across milestones from verified `origin/main` baseline `88f17e90cdb893827e521bb90c7c3ff5754cc0fc` (PR #24, VG-01).

## Current Status

- **Current milestone:** M0 — Repository alignment, baseline verification & documentation reconciliation
- **Next milestone:** M1 — VG-02 KYC architecture closure & adversarial security review
- **Development worktree:** `/home/darkdevil/ClutchD-2.0-m0-docs`
- **Active branch:** `docs/m0-baseline-reconciliation`
- **Starting commit (`origin/main`):** `88f17e90cdb893827e521bb90c7c3ff5754cc0fc`
- **Original checkout preserved untouched:** `/home/darkdevil/ClutchD-2.0` (`feat/scheduling-dispatch-reliability` at `c16cda7`, with untracked legacy `docs/PHASE-1-1-ARCHITECTURE-ASSESSMENT.md`)
- **Latest Alembic migration on `origin/main`:** `0009_auth_session_mfa_verified`
- **Deployment authorization:** None (staging and production deployments remain unauthorized)

## Milestone Tracker

| Milestone | Scope | Branch / PR | Status |
| --- | --- | --- | --- |
| **M0** | Isolated worktree, baseline verification, stale doc reconciliation & progress log | `docs/m0-baseline-reconciliation` | In progress (PR pending) |
| **M1** | VG-02 secure KYC architecture closure & adversarial security review (all 12 blockers) | TBD | Pending |
| **M2a** | VG-02 schema, PG roles, private S3/MinIO storage adapter & bounded upload lifecycle | TBD | Pending |
| **M2b** | VG-02 ClamAV malware scanner, durable lease worker & signature freshness | TBD | Pending |
| **M2c** | VG-02 review state machine, verification gate & safe sandboxed admin preview | TBD | Pending |
| **M2d** | VG-02 native Provider KYC upload, EN/TA & identifier-only retirement strategy | TBD | Pending |
| **M2e** | VG-02 retention, version-aware deletion & orphan sweeper | TBD | Pending |
| **M3** | Provider operations (Physical Garage PATCH, earnings, penalties/suspensions, 3-kind E2E) | TBD | Pending |
| **M4** | Payments (Razorpay sandbox E2E, admin refund execution + worker, daily reconciliation) | TBD | Pending |
| **M5** | Transactional email, SMS/OTP adapters, durable outbox notification worker, push & Redis WS fan-out | TBD | Pending |
| **M6** | Admin booking overrides, role management UI, EN/TA legal/policy pages, account deletion, a11y/360px/device QA | TBD | Pending |
| **M7** | Ops readiness, remote backup drill, monitoring/alerts, runbooks & load checks | TBD | Pending |

## Baseline Verification (`88f17e9`)

Executed in `/home/darkdevil/ClutchD-2.0-m0-docs` prior to documentation edits (2026-12-31):

| Command | Exit | Result | Notes |
| --- | --- | --- | --- |
| `make lint` | 0 | `All checks passed!` | `ruff check app tests` |
| `make secret-scan` | 0 | `No obvious credentials found.` | `scripts/scan-secrets.sh` |
| `make typecheck` | 0 | pass | `@clutchd/web` `tsc --noEmit` |
| `make typecheck-mobile` | 0 | pass | `mobile-core`, `mobile-customer`, `mobile-provider` |
| `make test-api` | 0 | **369 passed, 157 skipped**, 21 warnings | 430.11s; PG/Redis/Restic tests skipped locally |
| `make test-domain` | 0 | **32 passed, 0 failed, 0 skipped** | `node --test` |
| `make test-web` | 0 | **210 passed, 0 failed, 11 skipped** | Redis-backed geocoder tests skipped locally |
| `make test-mobile` | 0 | **core 52, customer 133, provider 80 passed** | 0 skipped |
| `make build` | 0 | pass | Next.js 16.2.3 Turbopack, 21/21 static pages |
| `make doctor-mobile` | 0 | pass | 20/20 checks each for customer & provider |

**Not run locally on host:** PostgreSQL 16 + PostGIS migrations/concurrency, Redis 7 geocoder budget integration tests, Restic backup/restore drill (`psql`/`redis-server`/`restic` absent on host), Playwright Chromium E2E / production CSP, Android Gradle native compile, macOS iOS simulator build.

## Known Defects & Technical Debt

- **Baseline warnings:** 21 `DeprecationWarning` messages in API tests for Starlette's `HTTP_422_UNPROCESSABLE_ENTITY` (replace with `HTTP_422_UNPROCESSABLE_CONTENT` in a later cleanup).
- **VG-02 blockers:** KYC is currently identifier-only with demo-only mobile picker; all 12 blockers listed in M1 must be closed before writing VG-02 code.
- **Physical Garage editing:** `bay_count` and `opening_hours` are currently write-only on create (addressed in M3).
- **In-process WebSockets:** `apps/api/app/ws/manager.py` is single-worker only (addressed in M5).
- **Unmapped service `towing`:** Product decision recorded (2026-12-31) — excluded from Coimbatore launch; API continues to fail closed with `422 service_not_dispatchable`.
- **Legacy untracked file:** `/home/darkdevil/ClutchD-2.0/docs/PHASE-1-1-ARCHITECTURE-ASSESSMENT.md` targets obsolete baseline `171f367` and migrations `0003`–`0006`; preserved untouched and not merged.

## External Owner Dependencies (Action Required Later)

These items cannot be completed autonomously without owner credentials, spend approval, legal sign-off, or deployment authorization:

1. **Cloud object storage:** Production S3-compatible vendor, bucket provisioning, IAM credentials, and region confirmation (initial target: AWS S3 `ap-south-1` Mumbai).
2. **KYC retention & DPDP legal sign-off:** Final approved retention windows (pending, rejected, approved, superseded, infected) and erasure rules before enabling destructive production deletion.
3. **Payment gateway:** Live/sandbox Razorpay keys and webhook secret for live sandbox E2E proof and production activation.
4. **Messaging providers:** Transactional email credentials/sender domain and India DLT-compliant SMS/OTP credentials/templates; FCM/APNs push credentials.
5. **Legal documents:** Human/legal review of Terms, Privacy Policy, Cancellation Policy, and Data Retention Disclosure (EN & TA).
6. **Tamil copy review:** Native-speaker review of all EN/TA launch copy.
7. **Domain, hosting & backups:** Production/staging host, domain/DNS, remote encrypted backup bucket credentials, and explicit staging/production deployment authorization.
8. **Mobile app store release:** Confirmed production bundle IDs (`CUSTOMER_APP_ID` / `PROVIDER_APP_ID`), signing credentials, EAS project ownership, and store accounts.

## Next Actions

1. Complete M0 verification (`git diff --check`, `make secret-scan`, `make lint`, doc sanity), commit, push, open PR, and verify CI checks.
2. Begin **M1**: Reconstruct the complete VG-02 architecture spec against `origin/main` closing all 12 blockers, conduct an explicit adversarial security review (clearly labeled if self-reviewed), and proceed into M2a–M2e vertical-slice PRs.
