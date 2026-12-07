# ADR-0002 — Native maps provider

- **Status:** Accepted (implemented in the Customer booking milestone)
- **Date:** 2026-12-05
- **Deciders:** ClutchD engineering

## Context

Customers need to pick a service address, see a provider's approach and follow
job progress. Providers need to see job distance and their service base. The
current web app uses Leaflet with public OpenStreetMap tiles.

That web approach is **not acceptable for production native apps**:

- Leaflet in a WebView is a performance, accessibility and lifecycle liability.
- Public `tile.openstreetmap.org` tiles are not licensed for production traffic;
  the OSM tile usage policy forbids heavy or commercial use without a provider.
- Store reviewers expect a native map experience and contextual permission copy.

## Decision

Use **`react-native-maps`** for the Customer milestone 2:

| Platform | Map engine | Notes |
| --- | --- | --- |
| Android | Google Maps SDK | Requires a restricted API key and Play Console setup |
| iOS | Apple Maps (`PROVIDER_DEFAULT`) | No key; respects system privacy settings |

- No maps are added in PR #6; this ADR locks the choice before work starts.

### Implementation (customer booking milestone)

- `react-native-maps@1.29.11` is wired through its Expo config plugin in
  `apps/mobile-customer/app.config.ts`.
- Android receives `androidGoogleMapsApiKey` from
  `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` **only when the value is non-empty**. With
  no key the native map is not mounted at runtime
  (`nativeMapAvailable("android", "") === false`) and the wizard presents the
  address search, current location and manual confirmation paths instead — the
  app never mounts a blank map and never ships a placeholder key.
- iOS deliberately receives no Google key, so `react-native-maps` uses Apple
  Maps and the Google pod is not added.
- The pin is draggable and map taps move it; every pick is checked against the
  shared service-area bbox (`10.7,11.4,76.5,77.4` by default) before the
  customer can confirm.
- Address search uses the API's explicit `/api/v1/geocode` endpoint on submit
  only. There is no type-ahead, no reverse-engineering of OSM tiles and no
  fabricated address: if reverse geocoding is unavailable the pin coordinates
  are used and the address is left blank.
- Permission is still requested contextually from "use my location", with a
  manual fallback on denial. No background/always location is added.
- Location permission is requested **only when the user chooses "use my
  location"** for an address or base, never at launch.
- Background location is **not** requested. If live provider tracking is later
  approved, it becomes a separate ADR with a foreground-service disclosure and
  store justification.
- The API keeps returning `location_lat` / `location_lon`; the client renders
  markers. No client-side geocoding or distance pricing is introduced.
- Google Maps Android requires:
  - a billing-enabled Google Cloud project,
  - an Android-restricted key for each package name and signing SHA-1,
  - the key injected at build time (never committed),
  - a documented fallback if the key is absent (static address card, no crash).

## Consequences

- Two map engines to test; shared screen components must isolate provider
  differences.
- Google Maps adds binary size and a Play Services dependency on Android.
- Apple Maps needs no key but has fewer styling options.
- The web Leaflet map stays as-is for the Admin console until a separate
  decision replaces it with a licensed tile provider.

## Alternatives considered

| Option | Why rejected |
| --- | --- |
| `react-native-maps` with OSM tiles | OSM public tiles are not production-licensed; self-hosting tiles is an operations project |
| MapLibre + self-hosted tiles | Strong long-term option, but requires tile infrastructure and a style/licensing budget now |
| Leaflet in WebView | Reintroduces the shell we are removing; poor native UX and review risk |
| No map, address only | Insufficient for tracking and provider distance in later milestones |

## References

- OSM Foundation tile usage policy
- Google Maps Platform terms and Android key restriction guidance
- Apple MapKit privacy requirements
