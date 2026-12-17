#!/usr/bin/env bash
# Backup status report: latest snapshot per kind for this deployment, their
# age, and whether the most recent backup is stale. Exits 1 when a kind has
# never been backed up or the newest postgres snapshot is older than
# BACKUP_STATUS_MAX_AGE_HOURS (default 26h for a daily cadence).
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock

max_age_hours="${BACKUP_STATUS_MAX_AGE_HOURS:-26}"

snapshots_json="$(mktemp "${TMPDIR:-/tmp}/clutchd-status.XXXXXX.json")"
trap 'rm -f "$snapshots_json"' EXIT
restic_cmd snapshots --json --tag app=clutchd --tag "env=$DEPLOYMENT_ENV" >"$snapshots_json" 2>/dev/null \
    || die 1 "failed to list snapshots from repository"

python3 - "$snapshots_json" "$max_age_hours" "$DEPLOYMENT_ENV" <<'PY'
import json, sys
from datetime import datetime, timezone

max_age_hours = float(sys.argv[2])
env = sys.argv[3]
with open(sys.argv[1], encoding="utf-8") as fh:
    snapshots = json.load(fh)

def kind_of(snap):
    for tag in snap.get("tags") or []:
        if tag.startswith("kind="):
            return tag.split("=", 1)[1]
    return "?"

latest = {}
for snap in snapshots:
    k = kind_of(snap)
    if k not in latest or snap.get("time", "") > latest[k].get("time", ""):
        latest[k] = snap

now = datetime.now(timezone.utc)
ok = True
print(f"deployment_env={env}")
for k in ("postgres", "caddy"):
    snap = latest.get(k)
    if snap is None:
        print(f"{k}: MISSING")
        ok = False
        continue
    when = datetime.fromisoformat(snap["time"].replace("Z", "+00:00"))
    age_h = (now - when).total_seconds() / 3600
    stale = " STALE" if (k == "postgres" and age_h > max_age_hours) else ""
    if stale:
        ok = False
    print(f"{k}: id={snap['id'][:12]} time={snap['time']} age_hours={age_h:.1f}{stale}")
sys.exit(0 if ok else 1)
PY
