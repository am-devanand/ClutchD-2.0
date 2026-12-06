# ADR-0001 — Native mobile platform for Customer and Provider

- **Status:** Accepted
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering
- **Supersedes:** the "Capacitor shell" placeholder in `apps/mobile/README.md`

## Context

ClutchD 2.0 needs production Android and iOS apps for two distinct audiences:

1. **Customers** book vehicle care, track a job and pay.
2. **Providers** (mechanics, Virtual Garages, physical garages) receive offers,
   advance job state, submit KYC identifiers and manage availability.

The existing Next.js app remains the **Admin** console. The backend is a single
FastAPI service; pricing, dispatch and authorization are server-owned.

The previous plan reserved `apps/mobile` for a Capacitor wrapper around the web
app. That approach cannot deliver the required native capabilities honestly:
background push, secure Keychain/Keystore storage, native camera/document
access, contextual location permission and store-compliant build identities.

## Decision

Build **two separate native applications** with **Expo SDK 58** and the
**React Native New Architecture**:

| App | Path | Identity |
| --- | --- | --- |
| Customer | `apps/mobile-customer` | `com.clutchd.customer.*` |
| Provider | `apps/mobile-provider` | `com.clutchd.provider.*` |

Shared, framework-light code lives in `packages/mobile-core`; wire types come
from `packages/contracts`; taxonomy and pure helpers come from
`packages/domain`. There is no third "mobile" product and no WebView shell.

### Stack (locked)

| Concern | Choice |
| --- | --- |
| Runtime | Expo SDK 58 (`expo@58.1.1`), React Native `0.88.1` |
| UI runtime | React `19.3.0` |
| Navigation | Expo Router `58.0.34` (file-based, typed routes) |
| Language | TypeScript strict |
| New Architecture | On by default in SDK 58; no opt-out flag is set |
| Native projects | Continuous Native Generation (`expo prebuild`); `android/` and `ios/` are **not** committed |
| Builds | EAS Build/Submit with `development`, `preview`, `production` profiles |
| Client | Expo development builds + `expo-dev-client` (no Expo Go dependency) |

### Repository layout

```
apps/mobile-customer/   Expo Router app, customer routes and copy
apps/mobile-provider/   Expo Router app, provider routes and copy
packages/mobile-core/   API client, session, i18n, theme, hooks, UI primitives
packages/contracts/     shared wire types (unchanged)
packages/domain/        taxonomy, money, plate helpers (unchanged)
apps/web/               Next.js Admin console (unchanged)
apps/api/               FastAPI backend (unchanged)
```

### Why two apps instead of one

- Separate store listings, review narratives and privacy disclosures.
- Separate identities so a device can install both without collision.
- Different navigation and permission stories: providers need job offers and
  availability; customers need booking and payment.
- Independent release cadence and crash blast radius.
- One account system and one backend, so a user can still act in both roles.

## Consequences

### Positive

- Real native modules (SecureStore, notifications, camera, document picker,
  location) with no WebView bridge.
- Typed, testable shared foundation; business rules stay server-side.
- CNG keeps native projects reproducible and reviewable through config.

### Negative / costs

- Two apps to build, sign, submit and support.
- Expo SDK upgrades must be coordinated across both apps and `mobile-core`.
- Native builds require macOS for iOS and an Android SDK/NDK for Android; the
  current Linux review host has neither, so CI or a provisioned builder is the
  source of native artifacts.
- A monorepo Metro config and hoisted dependencies must be kept deduplicated
  (`expo-doctor` enforces this).

### Explicitly not decided here

- Native maps provider (ADR-0002).
- Session token strategy (ADR-0003).
- API caching (ADR-0004).
- Push/background execution (ADR-0005).
- Payment SDK (ADR-0006).

## Verification

- `npx expo install --check` → dependencies up to date in both apps.
- `npx expo-doctor` → 20/20 checks pass in both apps.
- `npx expo prebuild --platform android --no-install` generates
  `targetSdkVersion 36` and `applicationId com.clutchd.customer.dev` /
  `com.clutchd.provider.dev`.
- `npx expo export --platform android` produces an Android bundle for both apps.
