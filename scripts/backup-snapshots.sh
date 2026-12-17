#!/usr/bin/env bash
# List this deployment's snapshots. Read-only; takes the shared backup lock
# briefly so the listing never races a concurrent write. Output is
# tab-separated: id, time, kind-tag, tags. IDs are not secrets.
set -euo pipefail
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

load_backup_config
validate_common_config
acquire_backup_lock

restic_cmd snapshots --json --tag app=clutchd --tag "env=$DEPLOYMENT_ENV" 2>/dev/null \
    | python3 -c "
import json, sys
for snap in json.load(sys.stdin):
    tags = snap.get('tags') or []
    kind = next((t.split('=', 1)[1] for t in tags if t.startswith('kind=')), '?')
    print('\t'.join([snap.get('id', '?'), snap.get('time', '?'), kind, ','.join(tags)]))
"
