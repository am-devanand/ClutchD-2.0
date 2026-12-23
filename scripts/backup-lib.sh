#!/usr/bin/env bash
# Shared helpers for the ClutchD backup/restore scripts.
#
# Sourced, never executed directly. This file must stay free of secrets: it
# only ever logs counts, names and redacted identifiers. See
# docs/BACKUP-RESTORE.md for the operator contract.

set -euo pipefail

# Sanitize the environment FIRST, before any external command runs in this
# process: child processes must never inherit password variables (presence
# matters, not non-emptiness). POSTGRES_PASSWORD keeps its value for
# in-process PGPASSFILE generation but loses its export attribute;
# PGPASSWORD is removed outright so libpq can only use the PGPASSFILE.
unset PGPASSWORD
export -n POSTGRES_PASSWORD 2>/dev/null || true

# Resolve the repository root (scripts/ lives directly under it) with pure
# Bash parameter expansion — no dirname/cd/pwd child processes, which would
# otherwise run before sanitization when this file is sourced. Entry
# scripts are invoked by path (absolute under systemd, relative in docs),
# so BASH_SOURCE[0] is <root>/scripts/backup-lib.sh or scripts/backup-lib.sh.
_backup_lib_dir="${BASH_SOURCE[0]%/*}"
case "$_backup_lib_dir" in
    */*) BACKUP_ROOT="${_backup_lib_dir%/*}" ;;
    *) BACKUP_ROOT="." ;;
esac
unset _backup_lib_dir
export BACKUP_ROOT

log() { local level="$1"; shift; printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$level" "$*" >&2; }
info() { log "info" "$*"; }
warn() { log "warn" "$*"; }
die() {
    local code="$1"; shift
    log "error" "$*"
    exit "$code"
}

# Fail unless $1 exists and has no group/other permission bits. Used for
# files that hold credentials (backup env file, Restic password file).
require_owner_only_file() {
    local file="$1" label="$2" perm
    [ -f "$file" ] || die 1 "$label does not exist: $file"
    perm="$(stat -c '%a' "$file" 2>/dev/null || stat -f '%Lp' "$file")"
    if [ $((8#$perm & 8#077)) -ne 0 ]; then
        die 1 "$label must have no group/other permissions (chmod 600): $file"
    fi
}

load_env_file() {
    local file="$1"
    [ -f "$file" ] || die 1 "env file not found: $file"
    # Env files are KEY=value shell-safe assignments (see docs/BACKUP-RESTORE.md).
    set -a
    # shellcheck disable=SC1090
    . "$file"
    set +a
}

redact_repo() {
    # Strip any userinfo so a repository URL can be logged safely.
    printf '%s' "$1" | sed -E 's#(://)[^/@]+@#\1***@#'
}

require_command() {
    command -v "$1" >/dev/null 2>&1 || die 1 "required dependency not found: $1"
}

# Load operator configuration. Order: backup env file (credentials + backup
# tuning) then the deployment env file (POSTGRES_*, DEPLOYMENT_ENV, ports).
# Variables already set in the process environment win over the deployment
# file so tests and systemd can override without editing files.
load_backup_config() {
    local backup_env="${BACKUP_ENV_FILE:-}"
    if [ -z "$backup_env" ]; then
        if [ -f /etc/clutchd/backup.env ]; then
            backup_env=/etc/clutchd/backup.env
        else
            backup_env="$BACKUP_ROOT/.env.backup"
        fi
    fi
    [ -f "$backup_env" ] || die 1 "backup env file not found (set BACKUP_ENV_FILE): $backup_env"
    # The backup env file holds cloud credentials: refuse to source it
    # unless it is owner-only, before any of its values take effect.
    require_owner_only_file "$backup_env" "backup env file"
    load_env_file "$backup_env"

    local deploy_env="${CLUTCHD_ENV_FILE:-$BACKUP_ROOT/.env}"
    [ -f "$deploy_env" ] || die 1 "deployment env file not found (set CLUTCHD_ENV_FILE): $deploy_env"
    # Preserve caller-provided values over the deployment file.
    local keep_db_mode="${BACKUP_DB_MODE:-}" keep_host="${POSTGRES_HOST_IP:-}"
    local keep_port="${POSTGRES_PORT:-}" keep_user="${POSTGRES_USER:-}"
    local keep_pass="${POSTGRES_PASSWORD:-}" keep_db="${POSTGRES_DB:-}"
    local keep_deploy="${DEPLOYMENT_ENV:-}"
    load_env_file "$deploy_env"
    [ -n "$keep_db_mode" ] && BACKUP_DB_MODE="$keep_db_mode"
    [ -n "$keep_host" ] && POSTGRES_HOST_IP="$keep_host"
    [ -n "$keep_port" ] && POSTGRES_PORT="$keep_port"
    [ -n "$keep_user" ] && POSTGRES_USER="$keep_user"
    [ -n "$keep_pass" ] && POSTGRES_PASSWORD="$keep_pass"
    [ -n "$keep_db" ] && POSTGRES_DB="$keep_db"
    [ -n "$keep_deploy" ] && DEPLOYMENT_ENV="$keep_deploy"

    export BACKUP_DB_MODE="${BACKUP_DB_MODE:-compose}"
    export DEPLOYMENT_ENV="${DEPLOYMENT_ENV:-}"
    export POSTGRES_USER="${POSTGRES_USER:-clutchd}"
    POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-}"
    export POSTGRES_DB="${POSTGRES_DB:-clutchd}"
    export POSTGRES_HOST_IP="${POSTGRES_HOST_IP:-127.0.0.1}"
    export POSTGRES_PORT="${POSTGRES_PORT:-5432}"
    export CLUTCHD_COMPOSE_FILE="${CLUTCHD_COMPOSE_FILE:-$BACKUP_ROOT/infra/docker-compose.yml}"
    export CLUTCHD_ENV_FILE="$deploy_env"
    export BACKUP_KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"
    export BACKUP_KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"
    export BACKUP_KEEP_MONTHLY="${BACKUP_KEEP_MONTHLY:-12}"
    export BACKUP_REQUIRE_POSTGIS="${BACKUP_REQUIRE_POSTGIS:-1}"
    export BACKUP_ESSENTIAL_TABLES="${BACKUP_ESSENTIAL_TABLES:-users bookings audit_logs alembic_version deployment_identity}"
    export RESTIC_BIN="${RESTIC_BIN:-restic}"
    export PG_DUMP_BIN="${PG_DUMP_BIN:-pg_dump}"
    export PG_RESTORE_BIN="${PG_RESTORE_BIN:-pg_restore}"
    export PSQL_BIN="${PSQL_BIN:-psql}"
    # The DB password stays a shell variable only: sourcing the env files
    # (set -a) exports it, so explicitly drop the export attribute. Child
    # processes must never inherit it; direct-mode auth goes through the
    # short-lived PGPASSFILE built by run_direct_pg from this variable.
    # Likewise remove any inherited PGPASSWORD (even an empty one): libpq
    # would otherwise prefer it over PGPASSFILE, and an empty-but-present
    # variable is still inherited environment we do not control.
    export -n POSTGRES_PASSWORD
    unset PGPASSWORD
}

validate_common_config() {
    require_command "$RESTIC_BIN"
    require_command flock
    require_command python3
    case "${DEPLOYMENT_ENV:-}" in
        staging|production) ;;
        *) die 1 "DEPLOYMENT_ENV must be staging or production (got '${DEPLOYMENT_ENV:-unset}')" ;;
    esac
    [ -n "${RESTIC_REPOSITORY:-}" ] || die 1 "RESTIC_REPOSITORY is not set"
    [ -n "${RESTIC_PASSWORD_FILE:-}" ] || die 1 "RESTIC_PASSWORD_FILE is not set"

    # Password file: must exist, be non-empty and owner-only.
    local pw_file="$RESTIC_PASSWORD_FILE"
    [ -f "$pw_file" ] || die 1 "RESTIC_PASSWORD_FILE does not exist: $pw_file"
    [ -s "$pw_file" ] || die 1 "RESTIC_PASSWORD_FILE is empty: $pw_file"
    require_owner_only_file "$pw_file" "RESTIC_PASSWORD_FILE"
    export RESTIC_PASSWORD_FILE="$pw_file"

    # S3 credentials are required only for s3: repositories; never printed.
    case "$RESTIC_REPOSITORY" in
        s3:*)
            [ -n "${AWS_ACCESS_KEY_ID:-}" ] || die 1 "AWS_ACCESS_KEY_ID is not set for s3 repository"
            [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] || die 1 "AWS_SECRET_ACCESS_KEY is not set for s3 repository"
            [ -n "${AWS_DEFAULT_REGION:-}" ] || die 1 "AWS_DEFAULT_REGION is not set for s3 repository"
            ;;
    esac

    # Retention/backup must never target another deployment's repository.
    # The env name must appear as a delimited token, and the OTHER
    # environment's name must not appear at all (so a path like
    # "production-staging-backups" is refused for both deployments).
    local other_env="production"
    [ "$DEPLOYMENT_ENV" = "production" ] && other_env="staging"
    if [ "${BACKUP_REPO_GUARD:-on}" = "off" ]; then
        if [ "$DEPLOYMENT_ENV" = "production" ]; then
            die 1 "BACKUP_REPO_GUARD=off is refused for production deployments"
        fi
        warn "BACKUP_REPO_GUARD=off: repository/deployment guard disabled (local tests only)"
    else
        if [[ "$RESTIC_REPOSITORY" =~ (^|[^a-z0-9])${other_env}([^a-z0-9]|$) ]]; then
            die 1 "RESTIC_REPOSITORY also names '$other_env'; refusing to use a cross-deployment repository"
        fi
        if ! [[ "$RESTIC_REPOSITORY" =~ (^|[^a-z0-9])${DEPLOYMENT_ENV}([^a-z0-9]|$) ]]; then
            die 1 "RESTIC_REPOSITORY does not contain deployment env '$DEPLOYMENT_ENV' as a delimited token; refusing (set BACKUP_REPO_GUARD=off only for local tests)"
        fi
    fi

    case "$BACKUP_DB_MODE" in
        compose) require_command docker ;;
        direct)
            require_command "$PSQL_BIN"
            require_command "$PG_DUMP_BIN"
            require_command "$PG_RESTORE_BIN"
            ;;
        *) die 1 "BACKUP_DB_MODE must be compose or direct (got '$BACKUP_DB_MODE')" ;;
    esac
}

# Hold an exclusive host lock for the lifetime of the calling script.
# Backups, retention and verification share it: overlapping operations are
# refused with exit 75 instead of racing the repository index.
#
# The configured lock file is opened directly — there is deliberately NO
# fallback path. A fallback to /tmp would be per-service under
# PrivateTmp=true, letting two systemd services hold different locks at
# once. If the configured file cannot be opened, fail closed.
acquire_backup_lock() {
    local lock_file="${BACKUP_LOCK_FILE:-/var/lock/clutchd-backup.lock}"
    if [ "${BACKUP_LOCK_INHERITED:-0}" = "1" ]; then
        # Claimed inherited lock (set by scripts/backup.sh after it acquired
        # the lock itself). An environment variable alone must NEVER bypass
        # locking — it can be injected via backup.env or a systemd
        # EnvironmentFile — so verify the descriptor before trusting it:
        #   1. fd 9 is open in this process;
        #   2. fd 9 refers to the same underlying file (device+inode) as the
        #      configured lock file;
        #   3. the lock is validated directly on fd 9 with `flock -n 9`
        #      (util-linux fd form): if the wrapper genuinely holds it via
        #      this open file description, re-locking fd 9 succeeds; if fd 9
        #      is open but unlocked while another process holds the lock, it
        #      fails and we fail closed; if fd 9 is open and unlocked and
        #      nobody holds it, `flock -n 9` safely acquires it for us. A
        #      separate-open probe could not distinguish these cases.
        # Genuine wrapper children inherit fd 9 (same open file description
        # as the wrapper's lock), so this holds there; anything else
        # fails closed instead of silently skipping mutual exclusion.
        local fd_target="" file_id="" fd_id=""
        if [ -e "/proc/self/fd/9" ]; then
            fd_target="$(readlink "/proc/self/fd/9" 2>/dev/null || true)"
        fi
        if [ -n "$fd_target" ] && [ -f "$lock_file" ]; then
            file_id="$(stat -c '%d:%i' "$lock_file" 2>/dev/null || stat -f '%d:%i' "$lock_file" 2>/dev/null || true)"
            fd_id="$(stat -c '%d:%i' "$fd_target" 2>/dev/null || stat -f '%d:%i' "$fd_target" 2>/dev/null || true)"
        fi
        if [ -z "$fd_target" ] || [ -z "$file_id" ] || [ "$file_id" != "$fd_id" ]; then
            die 1 "invalid inherited lock: fd 9 does not refer to $lock_file; refusing to bypass locking (BACKUP_LOCK_INHERITED is only valid from scripts/backup.sh)"
        fi
        if ! flock -n 9 2>/dev/null; then
            die 1 "invalid inherited lock: fd 9 does not hold $lock_file (another process holds it); refusing to bypass locking"
        fi
        info "backup lock inherited from wrapper file=$lock_file"
        export BACKUP_LOCK_FILE_HELD="$lock_file"
        return 0
    fi
    # fd 9 stays open (and locked) until the script exits, however it exits.
    # Children inherit fd 9 while they run, so the lock also covers them;
    # see "Cancelling a manual run" in docs/BACKUP-RESTORE.md (F-5).
    exec 9>"$lock_file" || die 1 "cannot open lock file $lock_file (create it owned by the service user, see docs/BACKUP-RESTORE.md); refusing to run without a lock"
    if ! flock -n 9; then
        die 75 "another backup operation holds the lock ($lock_file); refusing to run concurrently"
    fi
    export BACKUP_LOCK_FILE_HELD="$lock_file"
    info "backup lock acquired file=$lock_file"
}

run_compose() {
    docker compose --env-file "$CLUTCHD_ENV_FILE" -f "$CLUTCHD_COMPOSE_FILE" "$@"
}

# Run a libpq client in direct mode with credentials via a short-lived
# 0600 PGPASSFILE instead of PGPASSWORD, so the database password never
# sits in the process environment (/proc/<pid>/environ) for the command's
# lifetime. The file is removed immediately after the command returns.
run_direct_pg() {
    local pf esc_host esc_user esc_pass rc=0
    pf="$(mktemp "${TMPDIR:-/tmp}/clutchd-pgpass.XXXXXX")"
    chmod 600 "$pf"
    esc_host="$(printf '%s' "${POSTGRES_HOST_IP}" | sed 's/\\/\\\\/g; s/:/\\:/g')"
    esc_user="$(printf '%s' "${POSTGRES_USER}" | sed 's/\\/\\\\/g; s/:/\\:/g')"
    esc_pass="$(printf '%s' "${POSTGRES_PASSWORD}" | sed 's/\\/\\\\/g; s/:/\\:/g')"
    printf '%s:%s:*:%s:%s\n' "$esc_host" "${POSTGRES_PORT}" "$esc_user" "$esc_pass" > "$pf"
    env -u PGPASSWORD PGHOST="${POSTGRES_HOST_IP}" PGPORT="${POSTGRES_PORT}" \
    PGUSER="${POSTGRES_USER}" PGPASSFILE="$pf" "$@" || rc=$?
    rm -f "$pf"
    return "$rc"
}

# Run psql against $1 (database) with the SQL in $2. Output goes to stdout.
db_psql() {
    local dbname="$1" sql="$2"
    case "$BACKUP_DB_MODE" in
        compose)
            run_compose exec -T db psql -v ON_ERROR_STOP=1 \
                -U "$POSTGRES_USER" -d "$dbname" -At -c "$sql"
            ;;
        direct)
            run_direct_pg "$PSQL_BIN" -v ON_ERROR_STOP=1 -d "$dbname" -At -c "$sql"
            ;;
    esac
}

# Stream a custom-format dump of the application database to stdout.
db_dump_stream() {
    case "$BACKUP_DB_MODE" in
        compose)
            run_compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc
            ;;
        direct)
            run_direct_pg "$PG_DUMP_BIN" -d "$POSTGRES_DB" -Fc
            ;;
    esac
}

# The database's own deployment identity, or an empty string when absent.
db_identity_value() {
    local value
    value="$(db_psql "$POSTGRES_DB" "SELECT environment FROM deployment_identity WHERE id = 1" 2>/dev/null || true)"
    printf '%s' "$value"
}

# Fail closed unless process env and database identity agree. When $1 is
# given it is the expected environment (restore drill); otherwise the
# configured DEPLOYMENT_ENV is expected.
validate_deployment_identity() {
    local expected="${1:-$DEPLOYMENT_ENV}"
    local actual
    actual="$(db_identity_value)"
    if [ -z "$actual" ]; then
        die 1 "no deployment_identity row in database; refusing (initialise the identity first)"
    fi
    case "$actual" in
        staging|production) ;;
        *) die 1 "unrecognised deployment identity '$actual'; refusing" ;;
    esac
    if [ "$actual" != "$expected" ]; then
        die 1 "deployment identity mismatch: process expects '$expected', database reports '$actual'; refusing"
    fi
    info "deployment identity ok env=$actual"
}

# Restic with the optional generic S3 endpoint override.
# NOTE on filtering: multiple --tag flags are OR-ed by restic; a single
# comma-separated --tag "a=1,b=2" requires ALL tags. Always filter with the
# comma form (and tag-scope retention with it) — see restore-drill.sh.
restic_cmd() {
    if [ -n "${BACKUP_S3_ENDPOINT:-}" ]; then
        "$RESTIC_BIN" -o s3.endpoint="$BACKUP_S3_ENDPOINT" "$@"
    else
        "$RESTIC_BIN" "$@"
    fi
}

common_tags() {
    printf 'app=clutchd env=%s' "$DEPLOYMENT_ENV"
}
