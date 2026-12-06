# ADR-0004 — Mobile API client, caching and offline behaviour

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering
- **Implementation:** `packages/mobile-core/src/api/`, `src/hooks/`

## Context

Both apps call the same FastAPI service. Screens need:

- one place for base URL, headers, timeouts and cancellation;
- a single 401 refresh-and-retry path (see ADR-0003);
- honest loading / empty / error states;
- no silent stale data after a mutation;
- no PII in logs or error UI.

The web client uses cookies and a Next.js server boundary; it cannot be reused
directly.

## Decision

### One typed client

`ApiClient` wraps `fetch` and owns:

- base URL normalisation and query serialisation;
- `X-Client-Type: mobile` and `Authorization` injection;
- a 20s default timeout and caller `AbortSignal` propagation;
- **one** refresh-and-retry on 401, skipped for the refresh endpoint itself;
- JSON parsing that treats a non-JSON 2xx response as `malformed`;
- PII-safe `MobileApiError` classification.

Screens never call `fetch` directly. App-specific modules
(`src/lib/providers-api.ts`, `src/lib/auth-api.ts`) add typed endpoints on top.

### Caching

**No global response cache in PR #6.** Rationale:

- booking and job state are money- and safety-sensitive;
- a stale cached status could show "completed" when the server says
  "in_progress";
- the dataset per screen is small.

Instead:

- `useApiResource` loads on mount, supports pull-to-refresh and aborts on
  unmount/dependency change;
- mutations (`useAsyncAction`) refetch the affected resource explicitly;
- the server remains the source of truth.

If offline-first reads become a requirement, adopt a documented query cache
(e.g. TanStack Query) with per-entity staleness and explicit mutation
invalidation. That is a new ADR, not an implicit behaviour.

### Offline and errors

- `network` and `timeout` are retryable; the UI offers a retry action.
- 4xx validation/authorization errors are not retried automatically.
- Rate limits expose `retryAfterSeconds` but the UI does not auto-loop.
- Every error maps through a dictionary key (`errors.<code>`), never the raw
  server message.

## Consequences

- Predictable freshness and no cache-invalidation bugs in the first release.
- More network calls than a cached client; acceptable for the screen sizes and
  the 900s access-token window.
- Adding a cache later is additive because screens use hooks, not `fetch`.

## Alternatives considered

| Option | Why not now |
| --- | --- |
| TanStack Query immediately | Extra dependency and invalidation design before the domain is stable |
| Persist last responses to AsyncStorage | Sensitive booking/location data at rest without a retention policy |
| Web-style cookie client | Native cookie handling is unreliable and CSRF is irrelevant |
