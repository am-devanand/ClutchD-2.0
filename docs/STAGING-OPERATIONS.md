# Staging operations runbook

Operational procedures for the two long-running staging concerns that are not
part of the request path: recurring offer expiry and the first-admin bootstrap.

Nothing in this document asks for a password, TOTP secret or API key on a
command line. All credentials stay in the deployment's environment file, and no
command here prints a database URL. Commands that show a database print
`host:port/database (sha256:…)` only.

## Environment markers and the database identity

| Variable | Values | Meaning |
| --- | --- | --- |
| `APP_ENV` | `development`, `test`, `production` | Application profile. Staging usually runs `production` so the strict production validators (cookies, checkout origin, JWT length, admin MFA) execute. |
| `DEPLOYMENT_ENV` | `development`, `staging`, `production` | Where the process runs. It is loaded from the deployment's environment file. Staging operations require exactly `staging`. |

`DEPLOYMENT_ENV` does **not** relax any `APP_ENV=production` validation. It is
also **not sufficient on its own**: it is process configuration that an operator
can override on a command line, so the database carries its own identity.

`deployment_identity` is a singleton row inside the database
(`id = 1`, `environment ∈ {staging, production}`). It is written once on a newly
provisioned database and never updated. The first-admin bootstrap refuses unless
**both** the process (`DEPLOYMENT_ENV=staging`) and the database
(`deployment_identity.environment = 'staging'`) agree that the target is
staging. A missing row, an unrecognised value or any mismatch fails closed.

**Residual risk — the database identity is not tamper-proof.** It is a row an
operator-controlled process wrote, and its initialisation checks only that the
process marker matches the requested identity and, for staging, that no accounts
exist yet. An *empty* production database could therefore be incorrectly
labelled `staging` if the process pointing at it is itself misconfigured or its
`DEPLOYMENT_ENV` marker is overridden. The database identity alone does **not**
prevent that scenario; it prevents bootstrap against a database that was
correctly initialised as production, and against any database that already has
an identity or accounts. That is why the provisioning control below is
required: never initialise an identity until the target database has been
independently verified to belong to this deployment.

### One-time identity initialisation

This is the only supported way to record the identity. It is a separate command,
not a bootstrap option, and it refuses to change an existing row, so an
already-identified or already-populated database cannot be relabelled through
it. It also refuses a staging database that already contains users. It cannot,
by itself, prove that an empty database really is staging — see the residual
risk above.

Run it exactly once, on a **newly provisioned** database, after migrations and
before any account is created. **Before running it**, independently verify —
from a source other than the process's own environment — that the target
database belongs to this deployment: for example the provisioning record or
infrastructure output that created it, showing the deployment name, region and
database endpoint, checked by the operator (ideally a second person). Confirm
the endpoint in that record matches the `Database target:` line the command
prints. If the two disagree, stop and fix the deployment configuration; do not
initialise. This deployment-specific provisioning control is what stands
between an empty production database and a mistaken `staging` label:

```bash
# The deployment's own .env supplies DEPLOYMENT_ENV=staging.
docker compose --env-file .env -f infra/docker-compose.yml run --rm api \
  python -m app.cli.init_deployment_identity --environment staging
```

The command prints the target database identity (no credentials) and the
database name, then asks you to type the database name to confirm. It records
the row and a `deployment.identity.initialized` audit entry in one transaction.

Exit codes: `0` recorded, `1` refused (identity already exists, database not
empty, confirmation mismatch), `2` the process `DEPLOYMENT_ENV` does not match
the requested identity. Those are the application's runtime codes. Separately,
argparse exits `2` for a usage error — a missing `--environment`, an unknown
option, or a value outside the `staging`/`production` choices — before any
application code runs, so a `2` there means "fix the command line", not
"environment mismatch"; check the message on stderr to tell them apart. Never
pass `DEPLOYMENT_ENV=...` inline for this command: fix the deployment
configuration instead.

Verify:

```bash
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select environment, initialized_at, initialized_by from deployment_identity;
SQL
```

A production deployment should be initialised the same way with
`--environment production`. When the deployment correctly reports
`DEPLOYMENT_ENV=production`, this command will refuse to record `staging`
(process/identity mismatch); the residual risk above covers the case where the
process itself is misconfigured.

## Recurring offer expiry

### How it runs

`expire-offers` is a dedicated Compose service:

```bash
docker compose --env-file .env -f infra/docker-compose.yml ps expire-offers
docker compose --env-file .env -f infra/docker-compose.yml logs -f expire-offers
```

It runs `python -m app.jobs.expire_offers_worker`, which sweeps immediately and
then every `OFFER_EXPIRY_INTERVAL_SECONDS` (default `60`).

The same sweep is available as a one-shot:

```bash
docker compose --env-file .env -f infra/docker-compose.yml run --rm expire-offers \
  python -m app.jobs.expire_offers
```

The VM/systemd install keeps `clutchd-expire-offers.timer`, which runs the
one-shot every minute. Running both is safe: see the lease below.

### Batch limit and capacity

One sweep processes at most **500 bookings** (`expire_stale_offers(limit=500)`).
At the default 60-second interval that is roughly **500 bookings/minute, or
30,000/hour**. The sweep is not unbounded by design: a large backlog is drained
across ticks instead of holding one transaction for an unbounded time.

If the number of due bookings exceeds one batch per interval, the backlog grows
even though the worker is healthy. Detect that with the "rotting offers" and
"unclosed searching bookings" queries below. A sustained backlog, or a
`offer_sweep` log line that always reports exactly `expired_offers=500`, is the
signal to investigate volume, not to raise the limit blindly.

### Overlap and duplicate protection

Before sweeping, the job takes a PostgreSQL **session-scoped advisory lock**
(`pg_try_advisory_lock`, key `0x434C555443480001`) on a dedicated connection and
runs the entire sweep on that **same connection**. The lock is therefore held for
the whole transaction and released explicitly before the connection returns to
the pool. A second worker, a timer tick that overlaps a slow sweep, or a manual
one-shot logs `offer_sweep_skipped` and does nothing.

A dropped or killed connection releases a session-scoped advisory lock with the
session, so a crashed worker cannot strand it. If the explicit unlock fails, the
failure is logged (`offer_sweep_unlock_failed`) and the DBAPI connection is
invalidated so the lock cannot survive in the pool; the unlock error never masks
the sweep's own exception.

Independently of the lease, the sweep is idempotent: each offer update is
conditional on `status = 'pending'` and `expires_at <= now`, and each booking is
row-locked before its status changes to `expired`. Repeating a tick cannot
duplicate a booking event. On SQLite (tests and local development only) a
per-event-loop lock provides the same in-process serialisation.

`POST /api/v1/admin/offers/sweep` is the audited manual trigger and deliberately
**does not take the advisory lock**: it runs in the request's transaction and
relies on the same row locks and conditional updates, so it is safe alongside a
worker but does not add a second connection per request. Use the one-shot
command above when you want the lease-protected path.

### Retries and shutdown

- A failed sweep logs `offer_sweep_failed` and is retried after
  `OFFER_EXPIRY_RETRY_SECONDS` (default `10`), doubling up to one interval. A
  later success resets the backoff.
- `SIGTERM`/`SIGINT` set a stop flag; the worker finishes the current sweep,
  logs `offer_worker_stopped` and exits. Compose allows 30 seconds
  (`stop_grace_period`) before it sends `SIGKILL`.
- **That grace period is not a guarantee.** If a sweep exceeds it, Docker force
  terminates the process; the open transaction rolls back, PostgreSQL releases
  the session lock when the connection drops, and the next worker tick retries
  safely. Nothing is partially committed, and the next sweep is not blocked. A
  single sweep is one transaction over at most 500 bookings and is far below the
  grace period at expected volume, but operators should treat the worker as
  at-least-once rather than exactly-once.
- The one-shot exits `0` when it committed or when another process held the
  lease, and non-zero on an exception so systemd records the failed tick.

### Health inspection

There is no separate metrics endpoint yet. Health is observable from structured
JSON logs and the row state. The queries below use the container's configured
`POSTGRES_USER` and `POSTGRES_DB` rather than a hard-coded name:

```bash
# Last sweep outcome and cadence
docker compose --env-file .env -f infra/docker-compose.yml logs --since 10m expire-offers \
  | grep -E 'offer_sweep|offer_worker'

# Prove the process is up and restarting cleanly
docker compose --env-file .env -f infra/docker-compose.yml ps expire-offers

# Prove no offers are silently rotting (expect zero rows older than the TTL)
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select count(*) from booking_offers
 where status = 'pending' and expires_at < now() - interval '2 minutes';
SQL

# Prove searching bookings with no live offer are being closed
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select count(*) from bookings b
 where b.status = 'searching'
   and not exists (select 1 from booking_offers o
                    where o.booking_id = b.id
                      and o.status = 'pending'
                      and o.expires_at > now());
SQL
```

A sustained non-zero backlog, or a worker that repeatedly logs
`offer_sweep_failed`, is the escalation signal. The audited manual trigger
`POST /api/v1/admin/offers/sweep` runs the identical service function.

## First-admin bootstrap

### Preconditions

1. The deployment's loaded configuration sets `DEPLOYMENT_ENV=staging`. The CLI
   refuses anything else, before touching the database. Do not pass it inline.
2. The database identity is `staging` (see the one-time initialisation above).
   Missing, unknown or `production` identities are refused.
3. The target account already exists and is active. Registration through the
   normal `/register` flow is fine.
4. The target has enabled TOTP MFA. This is mandatory: the bootstrap has no
   option to skip it, `ADMIN_MFA_REQUIRED=false` cannot disable it, and
   `APP_ENV=production` refuses to load with that setting off. Production admin
   endpoints enforce the same flag.
5. No administrator exists yet. If one does, use
   `POST /api/v1/admin/users/{id}/roles` from that administrator instead.

No password, TOTP secret or token is accepted. The operator must know the exact
account email; matching is case-insensitive after the same normalisation used by
login, with no prefix or wildcard matching.

### Run it

The command displays the target database (host/port/database and a SHA-256
fingerprint, never the URL or password) and the database identity, then requires
the operator to type the database name to confirm.

From the deployment (Compose supplies the environment from `.env`):

```bash
docker compose --env-file .env -f infra/docker-compose.yml run --rm api \
  python -m app.cli.bootstrap_admin --email first-admin@example.com
```

From a host shell with the API environment loaded:

```bash
cd apps/api
.venv/bin/python -m app.cli.bootstrap_admin --email first-admin@example.com
```

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Role granted and audit row committed |
| `1` | Refused: existing admin, missing/inactive account, MFA missing, database identity missing/unknown/not staging, or confirmation mismatch |
| `2` | The process `DEPLOYMENT_ENV` is not `staging`; checked before any database work |

### Safety properties

- **Two independent environment guards.** The process marker and the database
  identity must both say `staging`; a command-line `DEPLOYMENT_ENV=staging`
  cannot make a correctly-initialised production database eligible. (An empty
  production database mislabelled at initialisation time is the residual risk
  described above — the provisioning control, not the identity row, prevents
  it.)
- **Explicit confirmation.** The operator must type the target database name
  after seeing the database identity. Confirmation is additional protection, not
  a replacement for the identity check.
- **Transactional.** The `role_assignments` insert and the `audit_logs` row
  (`action = 'admin.bootstrap'`, `actor_user_id = NULL`, payload includes the
  target, both environment markers and `via = cli`) commit together or not at
  all.
- **Single first admin.** A transaction-scoped PostgreSQL advisory lock
  serialises concurrent attempts, then the command re-checks for any `admin`
  assignment. The second attempt fails with `admin_exists`; the existing unique
  `(user_id, role)` constraint is a final backstop.
- **Repeat-safe.** Re-running after success is refused without adding a role or
  an audit row.
- **MFA preserved.** The bootstrap requires `mfa_enabled` unconditionally and
  the admin dependency still enforces it; nothing disables or bypasses that
  check.
- **No credential input or output.** The parser only accepts `--email`;
  `--password` and unknown options are rejected by argparse. Errors go to
  stderr, success output to stdout.

### Verify and audit

```bash
# Who is the first admin?
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select u.email, r.role, r.granted_at
  from role_assignments r join users u on u.id = r.user_id
 where r.role = 'admin';
SQL

# The bootstrap audit trail
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select created_at, action, entity_id, payload
  from audit_logs where action = 'admin.bootstrap';
SQL

# The database's own identity
docker compose --env-file .env -f infra/docker-compose.yml exec -T db sh -c \
  'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
select environment, initialized_at from deployment_identity;
SQL
```

The audit rows are exposed by `GET /api/v1/admin/audit` once an administrator can
log in.

### Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `DEPLOYMENT_ENV must be exactly 'staging'` | Process marker missing or not staging | Set it in the deployment environment file; never inline |
| `no deployment identity` | The database was never initialised | Run the one-time identity initialisation |
| `unrecognised deployment identity` | The row holds an unsupported value | Investigate the database; do not guess. Recreate the deployment identity from the supported procedure |
| `marked 'production'` | Process says staging but the database says production | Stop. The process is pointed at the wrong database |
| `An administrator already exists` | Bootstrap already ran, or an admin was granted another way | Use the admin role API |
| `No account exists with the exact email` | Typo, wrong deployment, or account not registered yet | Register the account first; check the exact address |
| `must enable MFA` | Target has not completed TOTP enrolment | Enrol MFA through the normal account flow, then rerun |
| `target account is disabled` | `is_active = false` | Reactivate it through the normal admin path or correct the account |
| `confirmation did not match` | The typed database name differs from the target | Re-run and type the database name shown in the output |
