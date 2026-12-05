#!/usr/bin/env bash
#
# Regenerate the Playwright visual checkpoints in the canonical environment.
#
# The baselines are sensitive to the fontconfig stack: DejaVu Sans and Noto Sans
# have different glyph metrics, so `--update-snapshots` on an arbitrary host
# writes images that GitHub Actions will never match. This script therefore
# refuses to update on the host and runs inside the official Playwright image
# whose version matches the repository's `@playwright/test` exactly.
#
#   npm run test:e2e:update
#
# Requires Docker (or a shell already inside the canonical image).
# Normal `npm run test:e2e` remains a host command; only updates are guarded.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PLAYWRIGHT_VERSION="$(
  node -p "require('./package-lock.json').packages['node_modules/@playwright/test'].version"
)"
IMAGE="mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble"

usage_error() {
  cat >&2 <<EOF
error: visual baselines must be updated in the canonical Playwright image.

  required image: ${IMAGE}
  reason: screenshots depend on the image's font stack; a host with a different
          sans-serif font writes baselines that CI cannot match.

Run this command on a machine with Docker:
  npm run test:e2e:update

If you are already inside the canonical image, set:
  PLAYWRIGHT_BASELINE_ENV=canonical
EOF
  exit 1
}

update_baselines() {
  npx playwright test e2e/customer-visual.spec.ts --update-snapshots "$@"
}

# Inside the container: verify the pinned version, then update for real.
if [[ "${PLAYWRIGHT_BASELINE_ENV:-}" == "canonical" ]]; then
  INSTALLED="$(npx playwright --version | awk '{print $2}')"
  if [[ "${INSTALLED}" != "${PLAYWRIGHT_VERSION}" ]]; then
    cat >&2 <<EOF
error: this is not the pinned Playwright environment.
  repository: ${PLAYWRIGHT_VERSION}
  installed:  ${INSTALLED}
Refusing to write baselines that CI would not reproduce.
EOF
    exit 1
  fi
  update_baselines "$@"
  exit 0
fi

command -v docker >/dev/null 2>&1 || usage_error
docker info >/dev/null 2>&1 || usage_error

echo "Updating visual baselines in ${IMAGE}"
docker run --rm \
  -e PLAYWRIGHT_BASELINE_ENV=canonical \
  -e HOST_UID="$(id -u)" \
  -e HOST_GID="$(id -g)" \
  -v "${ROOT}:/work" \
  -w /work \
  "${IMAGE}" \
  bash -lc '
    set -euo pipefail
    npm ci --no-audit --no-fund
    bash scripts/update-visual-baselines.sh "$@"
    # Files written by the container are root-owned; hand the snapshots back to
    # the invoking user so the checkout remains editable.
    chown -R "${HOST_UID}:${HOST_GID}" e2e/customer-visual.spec.ts-snapshots
  ' -- "$@"
