# ClutchD 2.0

Vehicle care for Coimbatore, rebuilt from the ground up. One account can be a
customer, a mechanic, a Virtual Garage and a physical garage at the same time.
English and Tamil, INR only, every amount stored as integer paise.

> V1 (`dharaneesh-sys/ClutchD-Frontend`, `ClutchD-Backend`) is the read-only
> reference. This repository is a clean rebuild; it does not share history,
> configuration or credentials with V1.

## What is here

| Path | Purpose |
| --- | --- |
| `apps/api` | FastAPI + async SQLAlchemy 2 + PostgreSQL/PostGIS + Redis |
| `apps/web` | Next.js 16 App Router + React 19 + Tailwind 4 (Admin console) |
| `apps/mobile-customer` | Expo SDK 58 native Customer app (Android + iOS) |
| `apps/mobile-provider` | Expo SDK 58 native Provider app (Android + iOS) |
| `packages/mobile-core` | Shared mobile API client, secure session, i18n, theme, UI primitives |
| `packages/domain` | Canonical taxonomy JSON + pure TypeScript helpers |
| `packages/contracts` | Wire-format types shared with the web and mobile clients |
| `infra` | Docker Compose, Dockerfiles, Caddy, systemd units |
| `scripts` | Secret scan and developer utilities |
| `docs` | V1 audit, reuse matrix, architecture, plans, migration log |

## Prerequisites

- Node.js 22+ (built with 26) and npm 10+
- Python 3.11+ (the API targets 3.11; 3.12/3.13 also work)
- PostgreSQL 16 with PostGIS 3.4 for the real database, or SQLite for tests
- Redis 7 (rate limiting and the cache; the API degrades without it in dev)

## Quick start

```bash
cp .env.example .env          # fill in placeholders; never commit .env
make install                  # API venv + npm workspace install

# Database (PostGIS + Redis only)
docker compose -f infra/docker-compose.yml up -d db redis
make migrate                  # alembic upgrade head

make dev-api                  # http://localhost:8000/docs
make dev-web                  # http://localhost:3000
```

No seeded accounts ship with the repo. Register through `/register`; the first
admin must be promoted deliberately (see `docs/V2-ARCHITECTURE.md`).

## Tests and checks

```bash
make test          # pytest + domain tests + web helper tests
make lint          # ruff (API)
make typecheck     # tsc across the web app
make build         # production Next.js build
make secret-scan   # fails on committed credentials
```

### Native mobile apps

The Customer and Provider apps are real Expo/React Native builds (Expo SDK 58,
React Native 0.88, New Architecture). They are not a WebView or Capacitor
shell. See `docs/MOBILE-PRODUCTION-ROADMAP.md` and the ADRs in
`docs/decisions/`.

```bash
make install-mobile     # npm workspaces (also covered by `make install`)
make typecheck-mobile   # tsc across mobile-core and both apps
make test-mobile        # Node tests for mobile-core and both apps
make doctor-mobile      # expo-doctor for both apps

# Run an app against a local API (needs an Expo dev build, not Expo Go):
cd apps/mobile-customer && npx expo start
cd apps/mobile-provider && npx expo start
```

Native projects (`android/`, `ios/`) are generated on demand with
`npx expo prebuild` and are **not** committed. Production identifiers come from
`CUSTOMER_APP_ID` / `PROVIDER_APP_ID`; development and preview identifiers are
derived automatically. See `docs/MOBILE-PRODUCTION-ROADMAP.md` for build and
store constraints.

The API test suite runs against SQLite with the fake payment gateway. Most tests
need no external services, but the geocoder budget is a cross-process,
cross-language contract and its tests run against a **real Redis**:

```bash
redis-server --port 6399 --save "" --appendonly no     # terminal 1
GEOCODER_TEST_REDIS_URL=redis://127.0.0.1:6399/0 make test
```

Without a reachable Redis those integration tests skip with a message naming the
URL, so a local run stays usable. CI provisions Redis 7, points
`GEOCODER_TEST_REDIS_URL` at it and sets `REQUIRE_REDIS=1`; in that mode a
missing or unreachable server fails the run instead of skipping. The web helper
tests (`npm --workspace @clutchd/web run test`) use the same variables. Results
are recorded in `docs/MIGRATION-LOG.md`.

### Browser tests (Playwright)

The reproducible browser suite lives in `e2e/` and uses `@playwright/test` with
Chromium. It starts only the Next.js dev server and intercepts every
`/api/v1/**` request with deterministic fixtures, so no API process, account,
Razorpay key or real payment is involved.

```bash
npx playwright install chromium   # once per machine
npm run test:e2e                  # headless Chromium, starts/stops the web server
npm run test:e2e:headed           # watch the browser
npm run test:e2e:report           # open the last HTML report
```

The runner uses `http://127.0.0.1:3100` by default (`PLAYWRIGHT_PORT` overrides
it) and starts the web server itself with
`npm --workspace @clutchd/web run dev -- --port 3100`. It fails on unexpected
browser console errors; a test that intentionally exercises a conflict opts in
to that specific error. Traces and screenshots for failures are written to
`test-results/` and the HTML report to `playwright-report/`; both are
git-ignored.

GitHub Actions runs the same suite in an isolated `e2e` job with Node 22,
`npx playwright install --with-deps chromium` and `npm run test:e2e`. It needs
no API process, credentials or Razorpay access, and a failure blocks the check;
the HTML report and failure traces upload only when the job fails.

### Updating the visual checkpoints

The 12 committed screenshots in `e2e/customer-visual.spec.ts-snapshots/` are
font-sensitive. DejaVu Sans and Noto Sans have different glyph metrics, so an
update made on an arbitrary host produces baselines that CI cannot match.

Update them only through the pinned official image:

```bash
npm run test:e2e:update
```

The script reads the exact `@playwright/test` version from `package-lock.json`,
runs `mcr.microsoft.com/playwright:v<version>-noble`, installs dependencies and
regenerates the snapshots inside that environment. It fails with a clear error
when Docker is unavailable or when it is invoked from an unpinned Playwright
install; it never silently writes host-font snapshots. Normal
`npm run test:e2e` remains a host command — only the baselines are pinned.

The Playwright image tag must match the lockfile exactly. When the dependency is
upgraded, update the image by running the script again; a mismatch is reported
rather than guessed.

## Money and pricing

- All money crossing the API is integer paise (`₹1 = 100 paise`).
- The server computes totals from the booking; clients never send amounts.
- GST is 18%. Distance is ₹1/km by day and ₹2/km between 20:00 and 06:00 IST.
- A cancellation fee (₹30) applies only when the customer cancels after a
  provider committed, inside the two-hour window. Provider cancellations and
  cancellations while still searching are free.

## Security posture

- Argon2id password hashing; short-lived JWT access tokens.
- Opaque refresh tokens, stored only as SHA-256 hashes, rotated on every use,
  with family revocation on replay.
- httpOnly cookies for the web, Bearer tokens for mobile. CSRF double-submit
  plus Origin checks on state-changing requests.
- Admin TOTP MFA required by default; admin actions are audited.
- Razorpay webhooks verify signatures against the raw body and compare amounts
  server-side. A QR code is never marked paid without a capture record.
- Uploads are size-limited and never trusted for content type.

See `docs/V1-ISSUES-AND-SECURITY.md` for the defects this design closes.

## Deployment

`infra/docker-compose.yml` runs PostGIS, Redis, migrations, the API, the web app
and Caddy behind one origin. Copy `.env.example` to `.env`, set
`COMPOSE_PROJECT_NAME` (for example `clutchd-staging` — never reuse another
environment's value), `DOMAIN`, `HTTP_PORT=80`, `HTTPS_PORT=443` and the single
build-time API origin `NEXT_PUBLIC_API_URL=https://<host>`, point DNS at the
host, and run:

```bash
docker compose --env-file .env -f infra/docker-compose.yml up --build -d
```

`--env-file` is required: Compose interpolates `${...}` from the project
directory (`infra/`), so without it a root `.env` is ignored and every value
falls back to its default.

`NEXT_PUBLIC_API_URL` is inlined by `next build` and also supplies the checkout
CSP's `connect-src`; changing it requires a rebuild, not a restart. The build
fails if it is missing, malformed, or plain HTTP on a public host.

Postgres and Redis bind to `127.0.0.1` (`POSTGRES_HOST_IP`/`REDIS_HOST_IP`) and
the API and web ports are never published; only Caddy is reachable from outside.
The API trusts `X-Forwarded-*` only from Caddy's fixed address on the private
Compose network (`FORWARDED_ALLOW_IPS`).

Production requires `APP_ENV=production`, a 48+ character `JWT_SECRET`,
`PAYMENT_GATEWAY=razorpay` with real keys, `COOKIE_SECURE=true`,
`AUTH_DEBUG_CODES=false`, and a same-origin HTTPS `PUBLIC_CHECKOUT_ORIGIN`. The
API refuses to boot otherwise.

The `expire-offers` worker sweeps lapsed offers every minute (at most 500
bookings per sweep) and the first administrator is granted with an audited CLI,
both documented in [`docs/STAGING-OPERATIONS.md`](docs/STAGING-OPERATIONS.md).
The bootstrap requires `DEPLOYMENT_ENV=staging` from the loaded configuration
**and** a matching `staging` row in the database's own `deployment_identity`
table, which an operator records once on a newly provisioned database. Neither
check relaxes the production `APP_ENV` validators.

The geocoder's shared Redis budget has its own operational runbook:
[`docs/GEOCODER-OPERATIONS.md`](docs/GEOCODER-OPERATIONS.md). It covers the exact
key, fail-closed behaviour, safe inspection and repair, persistence/eviction,
and the structured log events to alert on. Both web and API must reach the same
Redis with an eviction policy that cannot drop
`clutchd:geocoder:budget:upstream`.

Alternative: `infra/systemd/` contains hardened units for a VM install.

## Status

Delivered on `main` (verified baseline `88f17e9`, migrations `0001`–`0009`):
canonical domain taxonomy, database schema, auth with rotating sessions and
session-level admin MFA, unified providers with VG-01 Virtual Garage profile
management, service-aware capability onboarding and dispatch, vehicle CRUD,
booking lifecycle and recurring offer-expiry worker, integer-paise pricing,
payments and hosted checkout bridge (public Web `/pay` with production CSP and
native customer checkout integration), reviews, admin queues/audit, web UI,
Expo SDK 58 Customer and Provider native apps, staging safety controls, and
encrypted Restic backup/restore tooling (local CI drill).

Not yet built or externally verified: VG-02 KYC document upload, private
storage, malware scanning, and safe admin preview; live Razorpay sandbox E2E
capture/replay and audited admin refunds; transactional email, SMS/OTP, and push
delivery workers; multi-worker Redis WebSocket fan-out; provider earnings and
suspension controls; Physical Garage profile PATCH editing; legal/policy and
account-deletion flows; and remote staging/production deployment.
`docs/V2-ROADMAP.md`, `docs/MOBILE-PRODUCTION-ROADMAP.md` and
`docs/PROGRESS-LOG.md` keep the list honest.

## License

Private and proprietary. All rights reserved.
