# ClutchD Mobile (reserved)

This directory is intentionally empty of code. The launch target is the web
app; a Capacitor shell will wrap the same API and `packages/contracts` types
later.

Planned constraints when work starts:

- Bearer access tokens; refresh tokens in OS secure storage (Keychain/Keystore),
  never `localStorage`.
- `COOKIE_CROSS_SITE=true` is **not** required for Bearer clients; use it only
  if a cookie flow is explicitly added.
- Push tokens register through `POST /api/v1/me/device-tokens`; delivery is a
  roadmap item.
- No separate business rules: pricing, state transitions and authorization stay
  server-side.

See `docs/V2-ROADMAP.md` Phase 3.
