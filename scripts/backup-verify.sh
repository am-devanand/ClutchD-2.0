#!/usr/bin/env bash
# Repository integrity verification.
#
# Default: `restic check` (structure + indexes). Set BACKUP_VERIFY_FULL=1 for
# the periodic full verification (`restic check --read-data`), which reads
# and hashes every pack. Exits non-zero on any integrity failure.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock

info "verify start env=$DEPLOYMENT_ENV full=${BACKUP_VERIFY_FULL:-0} repository=$(redact_repo "$RESTIC_REPOSITORY")"
if [ "${BACKUP_VERIFY_FULL:-0}" = "1" ]; then
    restic_cmd check --read-data || die 1 "restic check --read-data FAILED; repository integrity is broken, see docs/BACKUP-RESTORE.md corrupted-repository recovery"
else
    restic_cmd check || die 1 "restic check FAILED; repository integrity is broken, see docs/BACKUP-RESTORE.md corrupted-repository recovery"
fi

# Every latest snapshot of each kind must still be readable.
for kind in postgres caddy; do
    latest="$(restic_cmd snapshots --json --tag app=clutchd --tag "env=$DEPLOYMENT_ENV" --tag "kind=$kind" 2>/dev/null \
        | python3 -c "import json,sys; s=json.load(sys.stdin); print(s[-1]['id'] if s else '')")"
    if [ -n "$latest" ]; then
        restic_cmd cat snapshot "$latest" >/dev/null \
            || die 1 "latest $kind snapshot $latest is not readable"
        info "latest $kind snapshot readable snapshot=$latest"
    else
        warn "no $kind snapshots found for env=$DEPLOYMENT_ENV"
    fi
done

info "verify complete env=$DEPLOYMENT_ENV"
