# ADR-0005 — Push notifications and background execution

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering
- **Implementation:** `packages/mobile-core/src/push/`,
  `apps/mobile-*/src/lib/push.ts`

## Context

Customers need booking-status updates; providers need new-offer and job
notifications. The API already stores device tokens
(`POST /api/v1/me/device-tokens`) but has no delivery worker.

Push permission is a store-review and privacy-sensitive surface. Asking at
launch, or pretending delivery works without configuration, is not acceptable.

## Decision

### Client

- Use `expo-notifications` + `expo-device`.
- **Contextual permission only**: the user taps "Enable notifications" on the
  Account screen. No launch-time prompt.
- A denied permission is reported honestly and is not re-prompted in a loop.
- An Expo push token requires an EAS `projectId`. If it is missing, the app
  returns `unavailable: project_id_missing` and the UI says push is not
  configured for this build. It does not claim success.
- Simulators return `unavailable: simulator`.
- Android uses a named channel (`clutchd-service` for Customer,
  `clutchd-jobs` for Provider); Provider uses higher importance.
- Tokens are registered through the authenticated API; logout does not currently
  unregister the device (roadmap item).

### Background

- **No background location** and no background fetch in PR #6.
- Notifications are data/alert messages handled by the OS; opening one routes
  into the app. Deep-link routing is wired through the Expo scheme
  (`clutchd-customer://`, `clutchd-provider://`).
- If live provider tracking is later required, it needs:
  - a foreground-service notification on Android,
  - `NSLocationAlwaysAndWhenInUseUsageDescription` plus a review justification
    on iOS,
  - a battery/privacy impact statement,
  - a separate ADR.

### Server (roadmap)

- The existing outbox/notifications tables are the delivery boundary.
- A worker will read the outbox, call the Expo Push API, and prune invalid
  tokens. This is a Phase 1.1 roadmap item, not part of PR #6.

## Consequences

- No surprise permission prompt; better store review and user trust.
- Push is visibly "not configured" until an EAS project id and delivery worker
  exist, which is accurate.
- Deep links exist but only resolve to in-app routes; no universal links yet.

## Verification

`packages/mobile-core/tests/push.test.ts` covers granted, denied, missing
project id, registration failure and unsupported platform. Device-level delivery
requires a real build and an EAS project, and is listed as an open item.
