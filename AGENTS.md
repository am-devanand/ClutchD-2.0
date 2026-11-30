# AGENTS.md — ClutchD 2.0

This repository is a clean rebuild. Do not copy code, configuration or secrets
from the V1 repositories (`dharaneesh-sys/ClutchD-Frontend`,
`dharaneesh-sys/ClutchD-Backend`); they are read-only reference material.

## Commands

```bash
make install          # API venv (Python 3.11) + npm workspaces
make test             # pytest, domain node tests, web helper tests
make lint             # ruff
make typecheck        # tsc
make build            # next build
make secret-scan      # must stay clean before any commit
```

API tests: `cd apps/api && .venv/bin/pytest -q` (SQLite, fake payments).
Domain: `cd packages/domain && node --test tests/*.test.ts`.
Web: `cd apps/web && node --test tests/*.test.ts`.

## Hard rules

1. **Money is integer paise** everywhere in Python and TypeScript. Never send
   or store float rupees. Convert only at the UI edge (`formatMoney`).
2. **The server owns pricing.** Clients submit work/parts amounts only;
   distance, convenience, cancellation and GST are computed in
   `app/domain/pricing.py`.
3. **No secrets in git.** Only `*.example` files with placeholders. The
   secret-scan script must pass.
4. **Taxonomy is canonical.** `packages/domain/taxonomy.json` is the single
   source of truth for issue tags, services, expertise and status labels. The
   API imports it through `app/domain/taxonomy.py`; the web imports the TS
   helpers. Adding an enum means updating the JSON and any state machine maps.
5. **Authorization is explicit.** Booking transitions live in
   `app/domain/booking_state.py`; role checks use `require_roles` dependencies.
   Never trust a status or amount from the request body.
6. **Test business logic, not framework glue.** New pricing, matching,
   plate, state-machine or helper code needs a unit test. Do not claim tests
   pass unless you ran them.

## API conventions

- Routers: `app/api/v1/*.py`, prefix `/api/v1` except health and WebSocket.
- Schemas: `app/schemas/__init__.py` (snake_case wire format, `ORMModel`).
- Services: `app/services/*.py`; routers do not contain business rules.
- Errors: raise `ApiError(code, message, status_code=...)`; the handler emits
  `{error: {code, message, details}, request_id}`.
- Auth: `AuthDep` for required sessions; `auth.user_id` and `auth.session_id`
  are `uuid.UUID` (not strings).
- **Rate-limited routes must not use `from __future__ import annotations`** in
  that module — slowapi inspects the real signature and fails on string
  annotations. `auth.py` and `payments.py` deliberately omit it.
- Migrations: `alembic revision --autogenerate -m "..."`, then verify
  `alembic upgrade head` and `alembic check` against SQLite before committing.
- Keep SQLite compatibility: no geoalchemy2 column types; use the functional
  GiST index on `lat`/`lon` in the migration and a haversine fallback.

## Web conventions

- Next.js App Router, client components for interactive pages, cookies for
  auth. Never store access tokens in `localStorage`.
- API calls go through `src/lib/api.ts` (CSRF header, 401 refresh retry).
- All user-facing strings belong in `src/locales/en.ts` and `ta.ts`; the Tamil
  dictionary is typed against the English keys, so add both together.
- Read query parameters with `window.location.search` inside an effect rather
  than `useSearchParams`, to avoid Suspense/static-render friction.
- Styling: Tailwind 4 tokens in `src/app/globals.css`. Palette is paper/ink,
  terracotta and teal. Do not reintroduce V1 layouts.
- Shared display helpers live in `src/lib/format.ts`; they are pure and tested.

## Documentation

Every reusable V1 component or idea must be recorded in
`docs/V1-REUSE-MATRIX.md` with its new location. Security defects and their
fixes go in `docs/V1-ISSUES-AND-SECURITY.md`. Changes to schema, endpoints or
milestones update `docs/V2-DATABASE-PLAN.md`, `docs/V2-API-PLAN.md`,
`docs/V2-ROADMAP.md` and `docs/MIGRATION-LOG.md` in the same commit.

## Git

- Default branch `main`; private remote `am-devanand/ClutchD-2.0`.
- Conventional, scoped commit subjects (e.g. `web: add booking detail`).
- Run `make test`, `make lint`, `make typecheck` and `make secret-scan` before
  committing.
