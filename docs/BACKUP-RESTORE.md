# Backup and restore runbook

ClutchD backups are PostgreSQL custom-format dumps streamed into
**client-side-encrypted Restic snapshots** on an S3-compatible backend, plus
a tar archive of Caddy's state. PostgreSQL is the source of truth. Redis
holds only operational cache/rate-limit state and is **not** backed up in
this milestone.

Nothing here provisions a bucket or a server. Remote storage is whatever
S3-compatible destination the operator configures in the backup env file;
until an operator creates that bucket and fills in `/etc/clutchd/backup.env`,
no remote backup exists.

## Host dependencies

On the deployment host:

- `bash`, `flock` (util-linux), `python3` (snapshot-id parsing), `docker`
  with the Compose plugin (default `BACKUP_DB_MODE=compose`), **or** a local
  PostgreSQL 16 client (`psql`, `pg_dump`, `pg_restore`, major version >= the
  server) for `BACKUP_DB_MODE=direct`.
- `restic` (any recent 0.16+; CI pins v0.20.0) — install the static binary to
  `/usr/local/bin/restic` or anywhere on `PATH`; scripts honour `RESTIC_BIN`.

All scripts live in `scripts/` and resolve the repo root themselves.

## Configuration and secrets

Two env files are involved. Both are shell-safe `KEY=value` files:

| File | Holds | Mode |
|---|---|---|
| Application `.env` (existing, e.g. `/etc/clutchd/clutchd.env`) | `POSTGRES_*`, `DEPLOYMENT_ENV`, ports | `clutchd:clutchd 600`, never committed |
| Backup env (`/etc/clutchd/backup.env`, template: `.env.backup.example`) | `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`, `AWS_*`, retention, `BACKUP_DB_MODE` | `clutchd:clutchd 600`, never committed |

Never print the password file or cloud keys; the scripts only ever log
whether they are set/unset, and redact repository URLs.

Restic password file:

```bash
sudo install -o clutchd -g clutchd -m 0600 /dev/null /etc/clutchd/restic-password
sudo -u clutchd sh -c 'openssl rand -base64 32 > /etc/clutchd/restic-password'   # generate as clutchd so the file stays clutchd-owned
```

### Credential file ownership (systemd runs as `clutchd`)

All backup services execute as `User=clutchd` / `Group=clutchd`, so the
three credential files must be **readable by that user**. Mode `600` on a
root-owned file is *not* sufficient — `clutchd` cannot read it, systemd
cannot load the `EnvironmentFile`, and the scripts refuse. Install them
owned by `clutchd:clutchd` at `0600`, in a directory `clutchd` can traverse
(`0750`, group `clutchd`):

```bash
sudo install -d -o clutchd -g clutchd -m 0750 /etc/clutchd
sudo install -o clutchd -g clutchd -m 0600 .env.backup.example /etc/clutchd/backup.env   # then fill in values on the host
sudo install -o clutchd -g clutchd -m 0600 /path/to/app.env /etc/clutchd/clutchd.env     # existing application env
sudo install -o clutchd -g clutchd -m 0600 /dev/null /etc/clutchd/restic-password        # then write the password in
# Verify (never print file contents):
sudo -u clutchd test -r /etc/clutchd/backup.env && echo backup.env readable
sudo -u clutchd test -r /etc/clutchd/clutchd.env && echo clutchd.env readable
sudo -u clutchd test -r /etc/clutchd/restic-password && echo restic-password readable
```

The scripts also enforce this themselves: the backup env file and the
Restic password file must have no group/other permission bits or every run
refuses.

The scripts refuse to run unless the password file exists, is non-empty and
has **no group/other permission bits**. In `direct` DB mode the scripts
also avoid `PGPASSWORD` in the process environment: credentials reach
libpq through a short-lived `0600` `PGPASSFILE` deleted after each command. Losing this password means the
backups are unrecoverable — store a copy in the organisation's secret
manager, separately from the host.

Repository URL must contain the deployment env name (`staging` or
`production`); otherwise every script refuses, so staging retention can
never prune a production repository by accident. Examples:

```bash
RESTIC_REPOSITORY=s3:s3.amazonaws.com/my-clutchd-backups-staging
# generic S3-compatible provider (endpoint host in the URL):
RESTIC_REPOSITORY=s3:https://s3.example-provider.com/my-clutchd-backups-production
# or set BACKUP_S3_ENDPOINT for providers restic cannot infer:
BACKUP_S3_ENDPOINT=s3.example-provider.com
AWS_ACCESS_KEY_ID=...        # scoped to this bucket prefix only
AWS_SECRET_ACCESS_KEY=...
AWS_DEFAULT_REGION=...       # e.g. the provider's region code
```

Use a dedicated bucket (or bucket prefix) per deployment environment, with a
key that can only access that prefix. No backup credential ever goes into
Git, frontend variables, or a Docker image layer: the scripts run on the
host, not in containers.

## Deployment identity gate

Before any backup/retention/init work the scripts check that
`DEPLOYMENT_ENV` (from the env files) equals the `deployment_identity`
row **inside the database**, and fail closed on a missing, unknown or
mismatched value. This reuses the same database-side identity the admin
bootstrap trusts (see `docs/STAGING-OPERATIONS.md` for its residual risk:
identity initialisation itself needs the independently verified
provisioning control described there).

Concurrency: all mutating scripts take one host lock
(`BACKUP_LOCK_FILE`, default `/var/lock/clutchd-backup.lock`). A second
backup/retention/verify run exits `75` immediately instead of racing the
repository. Interrupted runs release the lock on process exit; Restic
records no *usable* snapshot for a failed stdin backup: a dump that dies
mid-stream would otherwise leave a truncated snapshot behind, so the backup
scripts detect the failed pipeline and forget any snapshot Restic reported
(see the caveat in `backup-postgres.sh`). A hard kill (SIGKILL) mid-upload
can still leave Restic's own incomplete-upload state, which the next run's
repository lock handling surfaces as an error to investigate, not a success.

## One-time repository initialisation

After the deployment identity exists and the bucket exists:

```bash
sudo install -o clutchd -g clutchd -m 0600 .env.backup.example /etc/clutchd/backup.env   # then fill in values on the host
BACKUP_ENV_FILE=/etc/clutchd/backup.env scripts/backup-init.sh
```

`backup-init.sh` is idempotent: an existing repository is reported and left
alone. The systemd units expect the lock file to exist and be writable by
the `clutchd` user:

```bash
install -o clutchd -g clutchd -m 0644 /dev/null /var/lock/clutchd-backup.lock
```

## Manual backup

```bash
BACKUP_ENV_FILE=/etc/clutchd/backup.env scripts/backup.sh          # pair: PG + Caddy under one lock
BACKUP_ENV_FILE=/etc/clutchd/backup.env scripts/backup-postgres.sh # or individually (each locks itself)
BACKUP_ENV_FILE=/etc/clutchd/backup.env scripts/backup-caddy.sh
```

Each prints `snapshot=<id>` on success and exits non-zero on any dump,
encryption or upload failure. The PostgreSQL dump is streamed
(`pg_dump -Fc | restic backup --stdin`): **no unencrypted dump file is ever
written**. Snapshot tags: `app=clutchd`, `env=<staging|production>`,
`kind=postgres|caddy`, `stamp=<UTC timestamp>`.

## Scheduled operation (systemd, not installed by this repo)

Unit files live in `infra/systemd/` and are **not** installed/enabled by
anything in this repository. To enable on a host (after copying the repo to
`/srv/clutchd`, creating the `clutchd` user, and placing env files):

```bash
sudo install -m 0644 infra/systemd/clutchd-backup.* infra/systemd/clutchd-backup-retention.* infra/systemd/clutchd-backup-verify.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now clutchd-backup.timer clutchd-backup-retention.timer clutchd-backup-verify.timer
```

Schedule: backup daily 03:15 (randomised 15m), retention weekly Sun 04:15,
full verification weekly Sun 05:15 — all `Persistent=true`. Units are
hardened (`ProtectSystem=strict`, `NoNewPrivileges`, private `/tmp`).
Each unit sets `CacheDirectory=clutchd-restic` (mode `0750`) and
`RESTIC_CACHE_DIR=/var/cache/clutchd-restic`, so systemd creates that
cache directory owned by the `clutchd` user and Restic can write its
cache inside the sandbox (without it, `ProtectSystem=strict` leaves
`/var/cache` read-only and Restic cannot cache). Manual script runs
outside systemd use Restic's default cache location unless
`RESTIC_CACHE_DIR` is set.

Locking guarantee: the **scripts** hold the shared flock
(`/var/lock/clutchd-backup.lock`, via an open fd for each script's whole
lifetime; contenders exit 75). There is **no fallback lock path**: if the
configured lock file cannot be opened the run fails closed — a `/tmp`
fallback would be a different lock per systemd service under
`PrivateTmp=true` and would silently break mutual exclusion. The units
deliberately have **no** `ExecStartPre` flock: `flock -n <file> true`
would release its lock as soon as `true` exits, i.e. it never held the
lock for the service lifetime — claiming otherwise would be a false
guarantee, and nesting it around the scripts' own flock would risk
double-lock confusion. One holder, one lock: the scripts.

The scheduled backup runs the pair wrapper (`scripts/backup.sh`), which
acquires the lock **once** and holds it across both the PostgreSQL and
Caddy operations (children inherit it via `BACKUP_LOCK_INHERITED=1` — and
the child verifies fd 9 really is that locked file, same device+inode with
the flock actually held, so the variable alone, e.g. injected via the env
file, can never bypass locking), so
there is no nested flock and no deadlock). Running the two scripts
manually one after another still serializes each operation individually,
but the pair is not atomic then — use the wrapper when both must complete
under one lock window.

#### Cancelling a manual run

Child processes (`pg_dump`, `restic`, `tar`) **inherit the lock fd**, so
sending `SIGTERM` to only the parent shell leaves children holding the
lock until they finish or are killed. Cancel the whole process group:
in a terminal, `Ctrl-C` already signals the foreground group; from
another shell use `kill -- -<pgid>` (or `pkill -g <pgid>`). Under systemd
this is not a concern: the default `KillMode=control-group` terminates
the entire cgroup, children included, and the lock releases with them.

Inspect:

```bash
systemctl list-timers 'clutchd-backup*'
systemctl status clutchd-backup.service
journalctl -u clutchd-backup.service -n 100 --no-pager
scripts/backup-status.sh        # latest per kind + staleness (exit 1 if stale/missing)
scripts/backup-snapshots.sh     # list this deployment's snapshots
```

## Retention

Defaults (override in the backup env file):

| Policy | Keep |
|---|---|
| Daily | 14 |
| Weekly | 8 |
| Monthly | 12 |

```bash
scripts/backup-retention.sh            # DRY RUN preview, deletes nothing
scripts/backup-retention.sh --apply    # restic forget --prune, scoped by app/env tags
```

Retention only ever sees snapshots tagged for this deployment, and the
repository guard runs first. Preview output lists what *would* be removed;
review it before the first `--apply`.

## Verification

```bash
scripts/backup-verify.sh                          # restic check (structure/indexes)
BACKUP_VERIFY_FULL=1 scripts/backup-verify.sh     # + --read-data (every pack hashed)
```

The weekly systemd verify service sets `BACKUP_VERIFY_FULL=1`.

## Restore drill (acceptance path) and real restore

The drill restores into a **new scratch database on the same server** and
validates it. It never touches the application database:

```bash
scripts/restore-drill.sh --environment staging                 # latest snapshot, scratch retained
scripts/restore-drill.sh --environment staging --snapshot <id> # specific snapshot
scripts/restore-drill.sh --environment staging --cleanup-scratch
```

The drill refuses a `--target-db` equal to the application database,
first validates that the **source server's** database identity matches
`--environment`, and resolves the snapshot by required tags
(`app=clutchd`, `env=<environment>`, `kind=postgres`), newest by timestamp —
never an unfiltered `latest`, which in a shared repository could be a Caddy
snapshot. An explicit `--snapshot <id>` must carry all three tags or the
drill refuses before downloading anything. It then
validates essential tables (`users`, `bookings`, `audit_logs`,
`alembic_version`, `deployment_identity` by default), the migration
revision, the restored deployment identity against `--environment`, and the
PostGIS extension. A `pg_restore` that fails *only* with the exact known
compatibility diagnostics — unrecognized `transaction_timeout`, its
`Command was:` continuation, and the matching `errors ignored on restore: N`
summary (a newer client dumping GUCs an older server rejects) — is tolerated
because the validation is authoritative; **every** non-empty stderr line
must match one of those forms, so empty stderr, `Killed`, `Terminated`,
unknown warnings, fatal messages, or mixed genuine errors all fail the drill
with the scratch retained. On validation failure the scratch database is **retained
and named** in the output for investigation — never silently deleted.
`--cleanup-scratch` (explicit, post-validation only) drops only that
drill-named scratch.

A real disaster restore follows the same shape, on the replacement host:
provision PostgreSQL 16 + PostGIS, run migrations **not** (the dump carries
schema + `alembic_version`), then restore as the drill does into the real
database name only after explicit operator confirmation, validate with the
queries above, repoint the app env, and record the incident. Test that path
with the drill before you need it. Caddy state restores separately: stop
Caddy, dump the `kind=caddy` snapshot (`restic dump <id> caddy.tar`), and
untar it over the `caddydata`/`caddyconfig` volumes before starting Caddy.

## Recovery scenarios

**Interrupted backup.** Re-run the same script. The lock is released on
process exit, and a gracefully-failed pipeline forgets any partial snapshot
Restic managed to record (see the caveat in `backup-postgres.sh`); no
unencrypted dump exists anywhere on the backup path. If a run was
SIGKILLed mid-upload, check `backup-snapshots.sh` for a truncated snapshot
from that timestamp and forget it before trusting `latest`.

**Corrupted repository.** Stop timers (`systemctl stop 'clutchd-backup*'`).
Run `scripts/backup-verify.sh` to see what `restic check` reports; for
missing packs, `restic check` prints recovery hints (`restic repair index`
for index damage). Corrupted data packs may be unrecoverable per-snapshot —
restore the newest readable snapshot with the drill and treat anything
newer as lost. Never run `forget --prune` against a repository that has
failed `check` until an operator has reviewed the damage.

**Lost Restic password.** Backups are unrecoverable by design. This is why
the password also lives in the organisation's secret manager.

**Corrupted source database.** Restore the latest snapshot that passes a
drill into a scratch database first; only then cut over. PostGIS objects,
extensions, indexes, constraints and migration history are all inside the
custom-format dump.

## Limitations and RPO/RTO assumptions

- Daily cadence ⇒ **RPO ≤ ~24h** of PostgreSQL writes (plus Caddy state at
  backup time). Tighten by running the backup service more often.
- Restore time is dominated by download/decrypt + `pg_restore`; there is no
  measured RTO in this repo — time your first drill and record it here.
- Redis state (rate-limit/geocoder budgets) is not backed up: after restore
  it repopulates empty, which may briefly loosen rate limits.
- Backup credentials, the bucket, and the systemd enablement are
  deployment-host concerns; nothing in this repository creates them.
- `BACKUP_DB_MODE=direct` needs a host `pg_dump` at least as new as the
  server; `compose` mode dumps with the container's own tools and avoids
  that mismatch.
