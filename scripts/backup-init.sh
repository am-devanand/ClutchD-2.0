#!/usr/bin/env bash
# Initialise the encrypted Restic repository for this deployment.
#
# Run once, after the deployment identity exists (docs/BACKUP-RESTORE.md).
# Refuses to touch a repository that does not match DEPLOYMENT_ENV, and is a
# no-op when the repository already exists.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock

info "repository=$(redact_repo "$RESTIC_REPOSITORY") env=$DEPLOYMENT_ENV"

# Validate the deployment identity before anything else — including the
# already-initialised no-op below — so re-running init can never bless a
# repository against a missing/mismatched database identity.
validate_deployment_identity

if restic_cmd cat config >/dev/null 2>&1; then
    info "repository already initialised; nothing to do"
    exit 0
fi

init_err="$(mktemp "${TMPDIR:-/tmp}/clutchd-restic-init.XXXXXX.err")"
trap 'rm -f "$init_err"' EXIT
if ! restic_cmd init 2>"$init_err"; then
    die 1 "restic init failed (see docs/BACKUP-RESTORE.md troubleshooting); stderr captured to a private temp file and discarded"
fi
info "repository initialised env=$DEPLOYMENT_ENV"
restic_cmd snapshots --json >/dev/null || die 1 "repository initialised but not readable; investigate before backing up"
info "repository readable env=$DEPLOYMENT_ENV"
