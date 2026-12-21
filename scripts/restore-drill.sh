#!/usr/bin/env bash
# Restore drill: restore a Restic PostgreSQL snapshot into a uniquely named
# scratch database on the SAME server, validate it, and report. The
# application database is never overwritten or dropped.
#
# Safety rules enforced here:
#   * the source server's database identity must match --environment before
#     anything is downloaded or created (fail closed);
#   * the snapshot is resolved by required tags (app=clutchd,
#     env=<expected>, kind=postgres), newest by timestamp — never an
#     unfiltered `latest`, which could be a Caddy snapshot;
#   * the target name must differ from the application database (a supplied
#     --target-db equal to it is refused before anything runs);
#   * destructive commands only ever name the generated scratch database,
#     and only a scratch that matches this drill's naming pattern;
#   * a scratch left by a failed validation is NEVER deleted silently — its
#     name is reported for investigation (the decrypted dump file itself is
#     always removed on exit; only the scratch DATABASE is retained);
#   * cleanup happens only with an explicit --cleanup-scratch after a
#     successful validation.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

snapshot="latest"
expected_env=""
target_db=""
cleanup_scratch=0

while [ $# -gt 0 ]; do
    case "$1" in
        --snapshot) snapshot="${2:?--snapshot needs a value}"; shift 2 ;;
        --environment) expected_env="${2:?--environment needs a value}"; shift 2 ;;
        --target-db) target_db="${2:?--target-db needs a value}"; shift 2 ;;
        --cleanup-scratch) cleanup_scratch=1; shift ;;
        -h|--help)
            printf 'usage: %s [--snapshot ID|latest] --environment staging|production [--target-db NAME] [--cleanup-scratch]\n' "$0"
            exit 0 ;;
        *) die 1 "unknown argument: $1" ;;
    esac
done

load_backup_config
validate_common_config
acquire_backup_lock

# The drill validates the RESTORED identity against --environment, so the
# expected env is explicit rather than inherited from the source process.
case "$expected_env" in
    staging|production) ;;
    *) die 1 "--environment staging|production is required and must match the snapshot identity" ;;
esac
# DEPLOYMENT_ENV in the loaded config must agree with the requested drill:
# restoring a production snapshot on a staging-configured host is refused.
if [ "$expected_env" != "$DEPLOYMENT_ENV" ]; then
    die 1 "drill environment '$expected_env' does not match configured DEPLOYMENT_ENV '$DEPLOYMENT_ENV'; refusing"
fi

# The database server this drill will write to must itself be the expected
# deployment (database-side identity, fail closed) — staging data must never
# land on a production server. Checked before any download or scratch work.
validate_deployment_identity "$expected_env"

# Resolve the PostgreSQL snapshot explicitly. The repository also holds
# Caddy snapshots, so an unfiltered `latest` could pick the wrong kind:
# select by required tags (app=clutchd, env=<expected>, kind=postgres),
# newest by snapshot timestamp. An explicit --snapshot ID is verified to
# carry all three tags before anything is downloaded.
resolve_snapshot_id() {
    local requested="$1" json
    if [ "$requested" != "latest" ]; then
        json="$(restic_cmd snapshots --json "$requested" 2>/dev/null)" || {
            log "error" "snapshot '$requested' not found in repository"
            return 1
        }
        printf '%s' "$json" | python3 -c '
import json, sys
expected_env, requested = sys.argv[1], sys.argv[2]
required = {"app=clutchd", f"env={expected_env}", "kind=postgres"}
snaps = json.load(sys.stdin)
if not snaps:
    print(f"snapshot {requested!r} not found in repository", file=sys.stderr)
    sys.exit(1)
snap = snaps[0]
tags = set(snap.get("tags") or [])
missing = required - tags
if missing:
    sid = snap.get("id") or requested
    print(
        "refusing snapshot " + sid[:12] + ": tags " + str(sorted(tags))
        + " do not include required " + str(sorted(missing))
        + " (caddy/other-env/unrelated snapshots are not restorable)",
        file=sys.stderr,
    )
    sys.exit(1)
print(snap["id"])
' "$expected_env" "$requested"
    else
        json="$(restic_cmd snapshots --json --tag "app=clutchd,env=$expected_env,kind=postgres" 2>/dev/null)" || {
            log "error" "failed to list snapshots from repository"
            return 1
        }
        printf '%s' "$json" | python3 -c '
import json, sys
from datetime import datetime

expected_env = sys.argv[1]
snaps = [
    snap for snap in json.load(sys.stdin)
    if {"app=clutchd", f"env={expected_env}", "kind=postgres"} <= set(snap.get("tags") or [])
]
if not snaps:
    print(
        f"no PostgreSQL snapshot found for env={expected_env} "
        f"(tags app=clutchd, env={expected_env}, kind=postgres); refusing to fall back to unfiltered latest",
        file=sys.stderr,
    )
    sys.exit(1)

def key(snap):
    raw = snap.get("time") or ""
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return raw

print(max(snaps, key=key)["id"])
' "$expected_env"
    fi
}

snapshot_id="$(resolve_snapshot_id "$snapshot")"
[ -n "$snapshot_id" ] || die 1 "could not resolve a PostgreSQL snapshot to restore; refusing"
info "resolved postgres snapshot snapshot=$snapshot_id"

source_db="$POSTGRES_DB"
if [ -z "$target_db" ]; then
    target_db="clutchd_restore_${expected_env}_$(date -u +%Y%m%d%H%M%S)_${RANDOM}${RANDOM}"
fi

# Refuse identical source/target before touching anything (acceptance req).
# Compared case-insensitively: PostgreSQL folds unquoted identifiers, and a
# differently-cased spelling must not slip past the guard.
target_lower="$(printf '%s' "$target_db" | tr '[:upper:]' '[:lower:]')"
source_lower="$(printf '%s' "$source_db" | tr '[:upper:]' '[:lower:]')"
if [ "$target_lower" = "$source_lower" ]; then
    die 1 "restore target '$target_db' is the application database; refusing"
fi
case "$target_db" in
    *[!a-z0-9_]*|"") die 1 "restore target name is not a safe identifier: '$target_db'" ;;
esac

scratch_created=0
dump_file=""
cleanup_dump() {
    if [ -n "$dump_file" ] && [ -f "$dump_file" ]; then
        rm -f "$dump_file"
    fi
    if [ -n "${dump_err:-}" ] && [ -f "$dump_err" ]; then
        rm -f "$dump_err"
    fi
    if [ -n "${restore_err:-}" ] && [ -f "$restore_err" ]; then
        rm -f "$restore_err"
    fi
}
fail_retain() {
    local msg="$1"
    log "error" "$msg"
    if [ "$scratch_created" = "1" ]; then
        warn "SCRATCH DATABASE RETAINED for investigation: $target_db (source database untouched: $source_db)"
    fi
    # The decrypted dump file is removed by the EXIT trap even on failure:
    # plaintext backups never linger on disk. Only the scratch database is
    # retained, per the drill contract.
    exit 1
}
trap cleanup_dump EXIT

info "restore drill start snapshot=$snapshot_id env=$expected_env target=$target_db source=$source_db"

dump_file="$(mktemp "${TMPDIR:-/tmp}/clutchd-restore.XXXXXX.dump")"
chmod 600 "$dump_file"

dump_err="$(mktemp "${TMPDIR:-/tmp}/clutchd-restore-dump.XXXXXX.err")"
trap cleanup_dump EXIT
if ! restic_cmd dump "$snapshot_id" postgres.dump >"$dump_file" 2>"$dump_err"; then
    tail -n 10 "$dump_err" | while IFS= read -r line; do warn "restic dump: $line"; done
    fail_retain "failed to download/decrypt dump for snapshot '$snapshot_id' from repository"
fi
[ -s "$dump_file" ] || fail_retain "downloaded dump is empty for snapshot '$snapshot_id'"

# Create the scratch database on the same server (admin connection to the
# maintenance database). The name was validated above and cannot be the
# application database.
db_psql postgres "CREATE DATABASE \"$target_db\"" >/dev/null \
    || fail_retain "failed to create scratch database $target_db"
scratch_created=1
info "scratch database created target=$target_db"

restore_cmd() {
    case "$BACKUP_DB_MODE" in
        compose)
            run_compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$target_db" --no-owner < "$dump_file"
            ;;
        direct)
            run_direct_pg "$PG_RESTORE_BIN" --no-owner -d "$target_db" < "$dump_file"
            ;;
    esac
}

restore_err="$(mktemp "${TMPDIR:-/tmp}/clutchd-restore.XXXXXX.err")"
trap cleanup_dump EXIT
restore_rc=0
restore_cmd 2>"$restore_err" || restore_rc=$?
if [ "$restore_rc" -ne 0 ]; then
    # A newer client against an older server can emit GUCs the server does
    # not know (e.g. pg_dump 18 writes `SET transaction_timeout = 0;` for a
    # PG16 server). Those errors are benign ONLY when they are the sole
    # errors: the validation below (tables, revision, identity, PostGIS) is
    # authoritative. Any other pg_restore error fails the drill.
    # pg_restore errors do not contain credentials (PGPASSFILE is used), so
    # surfacing the tail is safe and is what an operator needs to act on.
    tail -n 10 "$restore_err" | while IFS= read -r line; do warn "pg_restore: $line"; done
    # Strict classification: EVERY non-empty stderr line must match one of
    # the three known compatibility forms, anchored exactly:
    #   1. pg_restore: error: could not execute query: ERROR:  \
    #        unrecognized configuration parameter "transaction_timeout"
    #   2. Command was: SET transaction_timeout = 0;
    #   3. pg_restore: warning: errors ignored on restore: N
    # and the counts must line up: at least one form-1 diagnostic, exactly
    # one form-2 continuation per form-1 diagnostic, exactly one summary,
    # and summary N equal to the form-1 count. Anything else — suffixes on
    # the diagnostic, unprefixed output (`Killed`, `Terminated`, arbitrary
    # text), unknown warnings, fatal messages, unrelated errors, or empty
    # stderr — fails closed. Validation below remains authoritative for
    # the one tolerated case.
    counts="$(awk '
        NF == 0 { next }
        /^pg_restore: error: could not execute query: ERROR: +unrecognized configuration parameter "transaction_timeout"$/ { benign++; next }
        /^Command was: SET transaction_timeout = 0;$/ { commands++; next }
        /^pg_restore: warning: errors ignored on restore: [0-9]+$/ {
            summary++;
            match($0, /[0-9]+$/); reported = substr($0, RSTART);
            next
        }
        { bad++ }
        END { print (bad + 0), (benign + 0), (commands + 0), (reported + 0), (summary + 0) }' "$restore_err")"
    read -r bad_lines benign_errors command_lines reported_errors summary_lines <<<"$counts"
    if [ "$bad_lines" -gt 0 ] || [ "$benign_errors" -eq 0 ] \
        || [ "$command_lines" -ne "$benign_errors" ] \
        || [ "$summary_lines" -ne 1 ] || [ "$reported_errors" -ne "$benign_errors" ]; then
        fail_retain "pg_restore into $target_db failed outside the known compatibility class (unexpected_lines=$bad_lines unrecognized_guc_errors=$benign_errors command_lines=$command_lines summary_lines=$summary_lines reported=$reported_errors); scratch retained for investigation"
    fi
    warn "pg_restore reported only the known transaction_timeout compatibility errors; continuing to validation"
fi
info "pg_restore complete target=$target_db"

query() { db_psql "$target_db" "$1"; }

# Essential tables present.
for table in $BACKUP_ESSENTIAL_TABLES; do
    case "$table" in
        *[!a-z0-9_]*|"") die 1 "BACKUP_ESSENTIAL_TABLES contains an unsafe identifier: '$table'" ;;
    esac
    present="$(query "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name='$table'")"
    [ "$present" = "1" ] || fail_retain "essential table '$table' missing in restored database $target_db"
done
info "essential tables present tables=$BACKUP_ESSENTIAL_TABLES"

# Migration revision present and reported.
migration_rev="$(query "SELECT version_num FROM alembic_version LIMIT 1" || true)"
[ -n "$migration_rev" ] || fail_retain "alembic_version is empty in restored database $target_db"
if [ -n "${BACKUP_EXPECTED_MIGRATION:-}" ] && [ "$migration_rev" != "$BACKUP_EXPECTED_MIGRATION" ]; then
    fail_retain "migration revision mismatch: expected $BACKUP_EXPECTED_MIGRATION, restored $migration_rev"
fi
info "migration revision ok revision=$migration_rev"

# Restored deployment identity must be the expected environment.
restored_identity="$(query "SELECT environment FROM deployment_identity WHERE id = 1" || true)"
if [ "$restored_identity" != "$expected_env" ]; then
    fail_retain "restored deployment identity '$restored_identity' does not match expected '$expected_env'"
fi
info "deployment identity ok env=$restored_identity"

# PostGIS extension (unless explicitly disabled for non-PostGIS test servers).
if [ "$BACKUP_REQUIRE_POSTGIS" = "1" ]; then
    postgis="$(query "SELECT count(*) FROM pg_extension WHERE extname='postgis'")"
    [ "$postgis" = "1" ] || fail_retain "PostGIS extension missing in restored database $target_db"
    info "postgis extension present"
fi

user_count="$(query "SELECT count(*) FROM users" || true)"
info "restored database validated target=$target_db users=$user_count"

printf 'snapshot=%s\n' "$snapshot_id"
printf 'restore_target=%s\n' "$target_db"
printf 'migration_revision=%s\n' "$migration_rev"
printf 'deployment_identity=%s\n' "$restored_identity"
printf 'validation=passed\n'

if [ "$cleanup_scratch" = "1" ]; then
    # Only ever drop a database matching this drill's own pattern, and never
    # the application database (re-checked immediately before the DROP).
    case "$target_db" in
        clutchd_restore_*) ;;
        *) fail_retain "refusing cleanup: target '$target_db' does not match the drill scratch pattern" ;;
    esac
    if [ "$target_lower" = "$source_lower" ]; then
        fail_retain "refusing cleanup: target equals the application database"
    fi
    db_psql postgres "DROP DATABASE \"$target_db\"" >/dev/null \
        || fail_retain "validation passed but dropping scratch $target_db failed; drop it manually"
    scratch_created=0
    info "scratch database dropped target=$target_db"
else
    info "scratch database retained for inspection target=$target_db (drop with: DROP DATABASE \"$target_db\")"
fi

cleanup_dump
trap - EXIT
