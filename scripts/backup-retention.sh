#!/usr/bin/env bash
# Retention: keep the newest BACKUP_KEEP_DAILY daily, BACKUP_KEEP_WEEKLY
# weekly and BACKUP_KEEP_MONTHLY monthly snapshots **for this deployment
# only** (scoped by app/env tags, after the repository guard).
#
# Safe by default: without --apply this is a preview (`forget --dry-run`).
# --apply runs `forget --prune`. Preview output is informational; nothing is
# deleted until an operator (or the systemd retention unit with --apply)
# asks for it.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

apply=0
for arg in "$@"; do
    case "$arg" in
        --apply) apply=1 ;;
        -h|--help) printf 'usage: %s [--apply]\n' "$0"; exit 0 ;;
        *) die 1 "unknown argument: $arg (only --apply is supported)" ;;
    esac
done

load_backup_config
validate_common_config
acquire_backup_lock
validate_deployment_identity

info "retention env=$DEPLOYMENT_ENV daily=$BACKUP_KEEP_DAILY weekly=$BACKUP_KEEP_WEEKLY monthly=$BACKUP_KEEP_MONTHLY apply=$apply repository=$(redact_repo "$RESTIC_REPOSITORY")"

forget_args=(forget
    --keep-daily "$BACKUP_KEEP_DAILY"
    --keep-weekly "$BACKUP_KEEP_WEEKLY"
    --keep-monthly "$BACKUP_KEEP_MONTHLY"
    --tag app=clutchd --tag "env=$DEPLOYMENT_ENV")

if [ "$apply" = "1" ]; then
    restic_cmd "${forget_args[@]}" --prune \
        || die 1 "retention forget/prune FAILED; no further action taken, investigate repository health"
    info "retention applied env=$DEPLOYMENT_ENV"
else
    warn "DRY RUN: preview only, nothing will be deleted. Re-run with --apply to apply."
    restic_cmd "${forget_args[@]}" --dry-run
    info "retention preview complete env=$DEPLOYMENT_ENV (re-run with --apply to delete)"
fi
