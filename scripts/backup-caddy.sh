#!/usr/bin/env bash
# Archive Caddy's /data (certificates, account state) and /config into the
# same encrypted Restic repository, streamed via tar on stdin.
#
# Caddy state must not be assumed re-issuable on demand, so it is backed up
# with the same identity/lock discipline as the database backup.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock
validate_deployment_identity

caddy_stream() {
    if [ "${BACKUP_CADDY_MODE:-$BACKUP_DB_MODE}" = "compose" ]; then
        run_compose exec -T caddy sh -c 'tar -C / -cf - data config'
    else
        local data_dir="${BACKUP_CADDY_DATA_DIR:-/data}"
        local config_dir="${BACKUP_CADDY_CONFIG_DIR:-/config}"
        tar -C "$(dirname "$data_dir")" -cf - "$(basename "$data_dir")" \
            -C "$(dirname "$config_dir")" "$(basename "$config_dir")"
    fi
}

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
info "caddy backup start env=$DEPLOYMENT_ENV stamp=$stamp"

json_summary="$(mktemp "${TMPDIR:-/tmp}/clutchd-caddy.XXXXXX.json")"
trap 'rm -f "$json_summary"' EXIT

if ! caddy_stream | restic_cmd backup --stdin --stdin-filename caddy.tar \
        --json --tag app=clutchd --tag "env=$DEPLOYMENT_ENV" \
        --tag "kind=caddy" --tag "stamp=$stamp" \
        >"$json_summary" 2>/dev/null; then
    # Same truncated-stream caveat as the postgres backup: forget any
    # partial snapshot restic recorded before tar/the upload failed.
    partial_id="$(python3 - "$json_summary" <<'PY'
import json, sys
last = None
try:
    for line in open(sys.argv[1], encoding="utf-8"):
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(obj, dict) and obj.get("snapshot_id"):
            last = obj["snapshot_id"]
except OSError:
    pass
print(last or "")
PY
)"
    if [ -n "$partial_id" ]; then
        warn "removing partial snapshot $partial_id recorded by the failed backup"
        restic_cmd forget "$partial_id" >/dev/null 2>&1 || warn "failed to forget partial snapshot $partial_id; delete it manually"
    fi
    die 1 "caddy backup failed (tar or restic upload); no usable snapshot recorded for stamp=$stamp"
fi

snapshot_id="$(python3 - "$json_summary" <<'PY'
import json, sys
last = None
for line in open(sys.argv[1], encoding="utf-8"):
    line = line.strip()
    if not line:
        continue
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        continue
    if isinstance(obj, dict) and obj.get("snapshot_id"):
        last = obj["snapshot_id"]
print(last or "")
PY
)"
[ -n "$snapshot_id" ] || die 1 "restic caddy backup reported no snapshot id; treat as failure"

info "caddy backup complete snapshot=$snapshot_id env=$DEPLOYMENT_ENV kind=caddy stamp=$stamp"
printf 'snapshot=%s\n' "$snapshot_id"
