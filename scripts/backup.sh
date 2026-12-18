#!/usr/bin/env bash
# Backup pair wrapper: PostgreSQL + Caddy under ONE lock acquisition.
#
# Historically the systemd backup service ran backup-postgres.sh and
# backup-caddy.sh sequentially, each taking and releasing the shared flock
# separately — the pair was serialized per-script but not atomic, and a
# retention run could slip in between the two. This wrapper acquires the
# lock once (fd held for the wrapper's whole lifetime) and exports
# BACKUP_LOCK_INHERITED=1 so the child scripts share that lock instead of
# flock-ing again (no nested acquisition, no deadlock). Manual single-script
# runs still acquire the lock themselves via backup-lib.sh.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock
export BACKUP_LOCK_INHERITED=1

info "backup pair start env=$DEPLOYMENT_ENV"
"$BACKUP_ROOT/scripts/backup-postgres.sh"
"$BACKUP_ROOT/scripts/backup-caddy.sh"
info "backup pair complete env=$DEPLOYMENT_ENV"
