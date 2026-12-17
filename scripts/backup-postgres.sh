#!/usr/bin/env bash
# Stream a PostgreSQL custom-format dump straight into an encrypted Restic
# snapshot. No unencrypted dump ever touches disk.
#
# Failure behaviour: any of pg_dump / restic failing aborts the run with a
# non-zero status. If pg_dump dies mid-stream restic would still snapshot the
# partial bytes, so the script forgets any snapshot id from the failed run —
# no truncated dump can linger as a "good" backup. The host lock is released
# on exit.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock
validate_deployment_identity

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
info "backup start env=$DEPLOYMENT_ENV repository=$(redact_repo "$RESTIC_REPOSITORY") stamp=$stamp"

# Capture restic's JSON summary only; progress chatter goes to stderr and may
# be discarded by the operator. set -o pipefail (in lib) makes a pg_dump
# failure fail the pipeline even though restic is last.
#
# Caveat handled below: if pg_dump dies mid-stream, restic still snapshots
# the partial bytes it received. A failed pipeline therefore deletes any
# snapshot id restic did report, so no truncated dump can be mistaken for a
# good backup.
json_summary="$(mktemp "${TMPDIR:-/tmp}/clutchd-backup.XXXXXX.json")"
trap 'rm -f "$json_summary"' EXIT

if ! db_dump_stream | restic_cmd backup --stdin --stdin-filename postgres.dump \
        --json --tag app=clutchd --tag "env=$DEPLOYMENT_ENV" \
        --tag "kind=postgres" --tag "stamp=$stamp" \
        >"$json_summary" 2>/dev/null; then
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
    die 1 "postgres backup failed (pg_dump or restic upload); no usable snapshot recorded for stamp=$stamp"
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
[ -n "$snapshot_id" ] || die 1 "restic backup reported no snapshot id; treat as failure and investigate"

# Verify the snapshot is actually present and readable before declaring success.
if ! restic_cmd snapshots --json --tag "env=$DEPLOYMENT_ENV" --tag "kind=postgres" 2>/dev/null \
        | python3 -c "import json,sys; ids={s.get('id') for s in json.load(sys.stdin)}; sys.exit(0 if '$snapshot_id' in ids else 1)"; then
    die 1 "snapshot $snapshot_id not found in repository after backup; investigate before relying on it"
fi

info "backup complete snapshot=$snapshot_id env=$DEPLOYMENT_ENV kind=postgres stamp=$stamp"
printf 'snapshot=%s\n' "$snapshot_id"
