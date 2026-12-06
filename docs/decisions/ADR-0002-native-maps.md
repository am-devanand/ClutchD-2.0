# ADR-0002 — Native maps provider

- **Status:** Accepted (implementation deferred to the Customer milestone 2)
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
