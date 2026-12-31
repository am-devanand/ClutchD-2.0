# ClutchD 2.0 — Production Operations Runbooks (M7)

> **Status:** Prepared for launch readiness. **No staging or production deployment
> has been executed.** External credentials, DNS, paid cloud resources, and
> legal sign-offs remain explicit owner actions.

## 1. Service Supervision

### Docker Compose (`infra/docker-compose.yml`)
- `db` (`postgis/postgis:16-3.4`), `redis` (`redis:7-alpine`), both bound to loopback only (`127.0.0.1`).
- `migrate` (one-shot `alembic upgrade head`).
- `api` (2 uvicorn workers, `--proxy-headers`, `FORWARDED_ALLOW_IPS` locked to Caddy).
- `expire-offers` (`python -m app.jobs.expire_offers_worker`, PostgreSQL advisory lease, `stop_grace_period: 30s`).
- `dispatch-outbox` (`python -m app.jobs.dispatch_outbox_worker`, notification topics only, `stop_grace_period: 30s`).
- `web` (Next.js standalone, production CSP).
- `caddy` (single TLS entry point).

### Systemd equivalents (`infra/systemd/`)
- `clutchd-api.service`, `clutchd-web.service`
- `clutchd-expire-offers.{service,timer}`
- `clutchd-dispatch-outbox.{service,timer}`
- `clutchd-backup.{service,timer}`, `clutchd-backup-verify.{service,timer}`, `clutchd-backup-retention.{service,timer}`

## 2. Health Checks & Monitoring Alerts

| Signal | Endpoint / Source | Alert threshold | Action |
| --- | --- | --- | --- |
| API liveness | `GET /health` | Any failure > 2 min | Restart API / inspect logs |
| API readiness | `GET /health/ready` | Non-200 > 2 min | Check PostgreSQL, Redis, ClamAV signature freshness |
| 5xx error rate | Caddy / structured JSON logs | > 1% over 5 min | Check recent deploy, rollback if needed |
| Dead-letter notifications | `GET /api/v1/admin/outbox/dead-letter` | > 0 rows | Inspect `last_error`, external SMTP/MSG91/Expo status |
| Payment reconciliation | `GET /api/v1/admin/payments/reconciliation` | Any `refund_pending` > 24h | Verify in Razorpay dashboard; never fake refunds |
| Payment investigations | `GET /api/v1/admin/payments/investigations` | Any new row | Reconcile unmatched webhook / duplicate manual ref |
| Daily settlement totals | `GET /api/v1/admin/payments/daily-summary` | Mismatch count > 0 | Compare `captured_at` / `refunded_at` IST window vs Razorpay report |
| KYC scanner freshness | `/health/ready` | Signature age > 48h | Restart `freshclam` / verify `clamd` socket |

## 3. Credential Rotation Runbooks

### 3.1 Rotate `JWT_SECRET`
1. Generate a new 48+ character cryptographically random secret (never reuse or commit).
2. Update `JWT_SECRET` in the host environment file (`/etc/clutchd/api.env` or deployment secret store).
3. Restart `api` and worker services.
4. **Expected impact:** all existing access tokens become invalid immediately; clients refresh or re-authenticate cleanly.
5. Verify `GET /health/ready` returns 200 and an admin login with MFA succeeds.

### 3.2 Rotate Razorpay Keys & Webhook Secret
1. Generate new test/live key pair and webhook secret in the Razorpay Dashboard.
2. Update `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET`.
3. Restart `api`.
4. Send a test webhook and verify signature acceptance (no 401/400 on valid signature; tampered signature rejected).

### 3.3 Revoke a Compromised Admin Account
1. From a separate MFA-verified admin session, revoke the `admin` role via `POST /api/v1/admin/users/{user_id}/roles` (`{"role": "admin", "grant": false}`).
2. Disable the account (`is_active = false`) and revoke all `auth_sessions` rows for `user_id`.
3. Inspect `GET /api/v1/admin/audit` for actions by `actor_user_id` during the exposure window.
4. Rotate `JWT_SECRET` if token leakage is suspected.

### 3.4 Admin MFA Recovery
1. Verify operator identity out-of-band (two-person approval recommended).
2. Use the host shell break-glass procedure to reset `mfa_enabled = false` and clear the TOTP secret on the specific admin account, and revoke all existing `auth_sessions`.
3. Have the admin re-enroll MFA immediately on next login and re-verify `ADMIN_MFA_REQUIRED=true`.
4. Record the recovery event in the incident log.

## 4. Database Migrations

1. Take an encrypted backup (`clutchd-backup.service` / Restic) before upgrading production.
2. Inspect pending revisions with `alembic current` and `alembic heads`.
3. Run `alembic upgrade head` (separate migration role where configured — see `docs/VG-02-KYC-ARCHITECTURE.md`).
4. Verify zero drift with `alembic check`.
5. Current Alembic head on the M7 branch: `0011_payment_refund_evidence`.

## 5. Backup & Restore Verification

1. Encrypted PostgreSQL backups are automated via `clutchd-backup.{service,timer}` and verified via `clutchd-backup-verify.{service,timer}` (tested continuously in CI's `Backup/restore drills` job using local Restic).
2. To run a manual restore drill against a disposable database:
   - Restore the latest Restic snapshot to a temp directory.
   - Load into an isolated PostGIS 16 database.
   - Confirm `alembic current`, table row counts, and `GET /health/ready` against the restored database.
   - Never overwrite the production database during a drill.

## 6. External Owner Launch Checklist (Required Before Public Launch)

- [ ] Supply production `JWT_SECRET`, PostgreSQL, Redis, and Caddy domain/DNS config.
- [ ] Supply Razorpay live/sandbox API keys & webhook secret; complete sandbox E2E capture + refund verification.
- [ ] Provision AWS S3 `ap-south-1` (Mumbai) versioned private KYC bucket + IAM credentials (no public access).
- [ ] Provision ClamAV (`clamd` + `freshclam`) host/sidecar and verify signature freshness.
- [ ] Supply SMTP, India DLT MSG91, and Expo/FCM push credentials.
- [ ] Complete human/legal review of `/legal/terms`, `/legal/privacy`, `/legal/cancellation` and DPDP KYC retention windows before enabling `KYC_RETENTION_ENFORCEMENT_ENABLED=true`.
- [ ] Complete physical Android device QA, iOS Simulator QA, and app-store submission metadata.
- [ ] Explicitly authorize staging/production deployment.
