# ADR-0003 — Mobile authentication and session security

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering
- **Related:** `apps/api/app/api/v1/auth.py`, `app/services/auth.py`,
  `packages/mobile-core/src/session/`

## Context

The API already supports refresh-token rotation with replay detection. Web
clients use httpOnly cookies and CSRF. Native clients cannot use cookies
reliably and must never put credentials in `AsyncStorage`, plain files or
`localStorage`.

Mobile auth must survive process death without weakening the rotation family
guarantees.

## Decision

### Token placement

| Token | Storage | Lifetime |
| --- | --- | --- |
| Access token | **Memory only** (`SessionController.accessToken`) | `expires_in` from the API (900s) |
| Refresh token | **`expo-secure-store`** → iOS Keychain / Android Keystore | Server-configured TTL |

- `AsyncStorage` is used only for the non-sensitive locale preference.
- The refresh token key is namespaced per app
  (`clutchd.customer.refresh-token`, `clutchd.provider.refresh-token`) so a
  shared backup cannot cross sessions.
- The access token is never written to disk. On launch it is re-minted by
  rotating the stored refresh token.

### Transport

- Native requests send `X-Client-Type: mobile`.
- Login, register and refresh are called with `auth: false`; the refresh token
  travels in the JSON body, never a URL.
- Logout sends the in-memory access token as `Bearer` and revokes the session by
  `sid`; local state is cleared even if the network call fails.
- Cookies are irrelevant to native clients; CSRF does not apply.

### Rotation and replay

- Refresh calls are **single-flight** inside `SessionController`. Concurrent
  401s share one rotation, so two screens cannot race the server into treating
  the second rotation as replay.
- On `invalid_refresh`, `refresh_reused`, `refresh_expired` or
  `session_revoked`:
  - clear the Keychain/Keystore entry,
  - drop the access token,
  - move the app to `signed_out`.
- On a **network/timeout** failure:
  - keep the stored refresh token,
  - expose an `unavailable` state with retry,
  - never silently sign the user out.

### Launch behaviour

1. Show the splash screen while restoring.
2. Read the refresh token from SecureStore.
3. If absent → `signed_out`.
4. If present → rotate once.
5. On success → `signed_in`; on auth failure → clear and `signed_out`; on
   transient failure → `unavailable` with retry.

### Errors

Errors are PII-safe: only a machine code, HTTP status and request id are kept.
The server's human message, email, phone and password are never copied onto the
error object or rendered.

## Consequences

- A stolen device file cannot yield an access token; a stolen refresh token is
  still revocable server-side and detects replay.
- Process death requires one network round trip on launch.
- Offline launch shows an honest retry screen instead of a fake logged-in UI.
- Biometric gating of SecureStore is supported by the adapter options but not
  enabled in PR #6; enabling it needs a product decision and UX.

## Verification

`packages/mobile-core/tests/session.test.ts` covers persistence, rotation,
single-flight refresh, replay sign-out, transient-failure retention, logout and
registration forwarding. `apps/mobile-*/tests/auth-api.test.ts` covers the wire
bodies and fail-closed parsing.
