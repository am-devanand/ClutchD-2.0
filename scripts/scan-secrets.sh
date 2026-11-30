#!/usr/bin/env bash
# Scan the working tree for credentials. Prints file:line only, never the
# matched value, so the report itself cannot leak a secret.
set -uo pipefail

cd "$(dirname "$0")/.." || exit 2

status=0
EXCLUDES=(
  --exclude-dir=.git
  --exclude-dir=node_modules
  --exclude-dir=.next
  --exclude-dir=.venv
  --exclude-dir=venv
  --exclude-dir=__pycache__
  --exclude-dir=.ruff_cache
  --exclude-dir=.pytest_cache
  --exclude-dir=coverage
  --exclude='*.example'
  --exclude='scan-secrets.sh'
  --exclude='package-lock.json'
  --exclude='*.db'
  --exclude='*.sqlite'
)

PATTERNS=(
  'rzp_live_[A-Za-z0-9]+'
  'sk_live_[A-Za-z0-9]+'
  'AKIA[0-9A-Z]{16}'
  'AIza[0-9A-Za-z_-]{35}'
  'ghp_[0-9A-Za-z]{36}'
  'github_pat_[0-9A-Za-z_]{20,}'
  'xox[baprs]-[0-9A-Za-z-]+'
  '-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----'
  'postgres(ql)?://[^[:space:]:$]+:[^[:space:]@$]+@'
)

for pattern in "${PATTERNS[@]}"; do
  matches=$(grep -RInE "${EXCLUDES[@]}" -- "$pattern" . 2>/dev/null || true)
  if [[ -n "$matches" ]]; then
    echo "Potential secret matching /$pattern/ (value hidden):"
    echo "$matches" | cut -d: -f1,2 | sort -u | sed 's/^/  /'
    status=1
  fi
done

# Files that must never be tracked, regardless of content.
if git rev-parse --git-dir >/dev/null 2>&1; then
  tracked=$(git ls-files | grep -E '(^|/)\.env($|\.)|googleauth\.txt|\.(pem|key|p12|keystore|jks)$' | grep -vE '\.example$' || true)
  if [[ -n "$tracked" ]]; then
    echo "Forbidden files are tracked by git:"
    echo "$tracked" | sed 's/^/  /'
    status=1
  fi
fi

if [[ "$status" -eq 0 ]]; then
  echo "No obvious credentials found."
fi
exit "$status"
