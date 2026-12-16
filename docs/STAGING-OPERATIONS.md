# Staging operations runbook

Operational procedures for the two long-running staging concerns that are not
part of the request path: recurring offer expiry and the first-admin bootstrap.

Nothing in this document asks for a password, TOTP secret or API key on a
command line. All credentials stay in the deployment's environment file.

## Environment markers

| Variable | Values | Meaning |
| --- | --- | --- |
| `APP_ENV` | `development`, `test`, `production` | Application profile. Staging usually runs `production` so the strict production validators (cookies, checkout origin, JWT length) execute. |
| `DEPLOYMENT_ENV` | `development`, `staging`, `production` | Where the process actually runs. Operations that are staging-only read this marker. |

`DEPLOYMENT_ENV` does **not** relax any `APP_ENV=production` validation. A
production host must set `DEPLOYMENT_ENV=production`; the first-admin bootstrap
refuses every value except `staging`.

## Recurring offer expiry

### How it runs

`expire-offers` is a dedicated Compose service:

```bash
docker compose --env-file .env -f infra/docker-compose.yml ps expire-offers
docker compose --env-file .env -f infra/docker-compose.yml logs -f expire-offers
```

It runs `python -m app.jobs.expire_offers_worker`, which sweeps immediately and
then every `OFFER_EXPIRY_INTERVAL_SECONDS` (default `60`). `restart:
unless-stopped` and `stop_grace_period: 30s` let Compose replace it without
killing an in-flight transaction.

The same sweep is available as a one-shot:

```bash
docker compose --env-file .env -f infra/docker-compose.yml run --rm expire-offers \
  python -m app.jobs.expire_offers
```

The VM/systemd install keeps `clutchd-expire-offers.timer`, which runs the
one-shot every minute. Running both is safe: see the lease below.

### Overlap and duplicate protection

Before sweeping, the job takes a PostgreSQL session-scoped advisory lock
(`pg_try_advisory_lock`, key `0x434C555443480001`). A second worker, a timer tick
that overlaps a slow sweep, or a manual one-shot logs `offer_sweep_skipped` and
does nothing. The lock is released when the connection closes; a killed process
therefore cannot leave a permanent lock.

Independently of the lease, the sweep is idempotent: each offer update is
conditional on `status = 'pending'` and `expires_at <= now`, and each booking is
row-locked before its status changes to `expired`. Repeating a tick cannot
duplicate a booking event. On SQLite (tests and local development only) a
per-event-loop lock provides the same in-process serialisation.

### Retries and shutdown

- A failed sweep logs `offer_sweep_failed` and is retried after
  `OFFER_EXPIRY_RETRY_SECONDS` (default `10`), doubling up to one interval. A
  later success resets the backoff.
- `SIGTERM`/`SIGINT` set a stop flag; the worker finishes the current sweep,
  logs `offer_worker_stopped` and exits. No transaction is interrupted by a
  normal redeploy or `docker compose stop`.
- The one-shot exits `0` when it committed or when another process held the
  lease, and non-zero on an exception so systemd records the failed tick.

### Health inspection

There is no separate metrics endpoint yet. Health is observable from structured
JSON logs and the row state:

```bash
# Last sweep outcome and cadence
docker compose --env-file .env -f infra/docker-compose.yml logs --since 10m expire-offers \
  | grep -E 'offer_sweep|offer_worker'

# Prove the process is up and restarting cleanly
docker compose --env-file .env -f infra/docker-compose.yml ps expire-offers

# Prove no offers are silently rotting (expect zero rows older than the TTL)
docker compose --env-file .env -f infra/docker-compose.yml exec db \
  psql -U clutchd -d clutchd -c \
  "select count(*) from booking_offers
    where status = 'pending' and expires_at < now() - interval '2 minutes';"

# Prove searching bookings with no live offer are being closed
docker compose --env-file .env -f infra/docker-compose.yml exec db \
  psql -U clutchd -d clutchd -c \
  "select count(*) from bookings b
    where b.status = 'searching'
      and not exists (select 1 from booking_offers o
                       where o.booking_id = b.id
                         and o.status = 'pending'
                         and o.expires_at > now());"
```

A sustained non-zero backlog, or a worker that repeatedly logs
`offer_sweep_failed`, is the escalation signal. The audited manual trigger
`POST /api/v1/admin/offers/sweep` runs the identical service function.

## First-admin bootstrap

### Preconditions

1. The deployment sets `DEPLOYMENT_ENV=staging`. The CLI refuses otherwise,
   before opening a transaction.
2. The target account already exists and is active. Registration through the
   normal `/register` flow is fine.
3. The target has enabled TOTP MFA (`ADMIN_MFA_REQUIRED=true` is the default).
   Admin endpoints require the MFA flag; the bootstrap will not create an admin
   that cannot use them.
4. No administrator exists yet. If one does, use
   `POST /api/v1/admin/users/{id}/roles` from that administrator instead.

No password, TOTP secret or token is accepted. The operator must know the exact
account email; matching is case-insensitive after the same normalisation used by
login, with no prefix or wildcard matching.

### Run it

From the API container (or a host shell with the API environment loaded):

```bash
cd apps/api
DEPLOYMENT_ENV=staging .venv/bin/python -m app.cli.bootstrap_admin \
  --email first-admin@example.com
```

With Compose:

```bash
docker compose --env-file .env -f infra/docker-compose.yml run --rm api \
  python -m app.cli.bootstrap_admin --email first-admin@example.com
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Role granted and audit row committed |
| `1` | Refused (wrong environment, existing admin, missing/inactive user, MFA missing) |
| `2` | `DEPLOYMENT_ENV` is not `staging` (the CLI checks before touching the database) |

### Safety properties

- **Transactional.** The `role_assignments` insert and the `audit_logs` row
  (`action = 'admin.bootstrap'`, `actor_user_id = NULL`, payload includes the
  target, `deployment_env` and `via = cli`) commit together or not at all.
- **Single first admin.** A transaction-scoped PostgreSQL advisory lock
  serialises concurrent attempts, then the command re-checks for any `admin`
  assignment. The second attempt fails with `admin_exists`; the existing unique
  `(user_id, role)` constraint is a final backstop.
- **Repeat-safe.** Re-running after success is refused without adding a role or
  an audit row.
- **MFA preserved.** The admin dependency still requires `mfa_enabled`; nothing
  in the bootstrap disables or bypasses that check.
- **No credential input.** The parser only accepts `--email`; `--password` and
  unknown options are rejected by argparse.

### Verify and audit

```bash
# Who is the first admin?
docker compose --env-file .env -f infra/docker-compose.yml exec db \
  psql -U clutchd -d clutchd -c \
  "select u.email, r.role, r.granted_at
     from role_assignments r join users u on u.id = r.user_id
    where r.role = 'admin';"

# The bootstrap audit trail
docker compose --env-file .env -f infra/docker-compose.yml exec db \
  psql -U clutchd -d clutchd -c \
  "select created_at, action, entity_id, payload
     from audit_logs where action = 'admin.bootstrap';"
```

The same rows are exposed by `GET /api/v1/admin/audit` once an administrator can
log in.

### Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `DEPLOYMENT_ENV must be exactly 'staging'` | Marker missing or not staging | Set it in the deployment environment; never on a production host |
| `An administrator already exists` | Bootstrap already ran, or an admin was granted another way | Use the admin role API |
| `No account exists with the exact email` | Typo, wrong deployment, or account not registered yet | Register the account first; check the exact address |
| `must enable MFA` | Target has not completed TOTP enrolment | Enrol MFA through the normal account flow, then rerun |
| `target account is disabled` | `is_active = false` | Reactivate it through the normal admin path or correct the account |
