# ClutchD Customer App — design system, navigation and screens

This document covers the customer-facing application shipped in this pull
request: the visual language, the floating navigation, the full-screen map and
the eight customer screens. It also records how each piece was verified and what
was deliberately left out of scope.

Nothing in this change adds a backend endpoint, a database migration, a payment
path or a service worker. The customer app talks to the same `/api/v1` contract
the rest of the product already uses, and the server remains the only authority
for prices, availability and booking state.

---

## 1. Design language

**One palette.** Deep royal blue, electric blue, white and ice-blue gradients,
defined once as CSS custom properties in `apps/web/src/app/globals.css` under
`@theme` (Tailwind v4) and consumed as Tailwind utilities (`bg-royal`,
`text-ink`, `border-line`, `text-electric`, …).

| Token group | Tokens | Use |
| --- | --- | --- |
| Ink | `ink`, `ink-soft`, `ink-faint` | Text hierarchy |
| Royal | `royal`, `royal-deep` | Dark panels, headers |
| Electric | `electric`, `electric-soft` | Primary actions, active state |
| Ice / surface | `paper`, `paper-deep`, `ice`, `surface`, `line` | Page and card surfaces |
| State | `ok`, `warn`, `danger` (+ `-soft`) | Status, never raw hex in a page |
| Glass | `glass`, `glass-strong`, `glass-dark` | Floating nav, sheet, map chrome |
| Radii | `radius-card`, `radius-sheet`, `radius-pill` | 24 / 28 / full |
| Elevation | `shadow-card`, `shadow-float`, `shadow-glass`, `shadow-nav` | Layered surfaces |
| Motion | `ease-app` | Every transition |

**Reusable surface classes**, not per-screen styling:

- `.glass` / `.glass-strong` — translucent surfaces for the nav pill, the map
  sheet and the header. Used sparingly: long text and forms sit on `.surface`
  so contrast never depends on a blur.
- `.surface`, `.surface-soft`, `.royal-panel`, `.electric-panel` — the four
  card treatments the whole app composes from.
- `.app-width` (780 px, 880 px from `md`), `.app-bottom-space`, `.safe-bottom`,
  `.snap-row`, `.animate-rise`, `.animate-sheet`, `.shimmer`, `.pressable`.

**Shared components** in `apps/web/src/components/ui.tsx` — `Button`, `Card`,
`Input`, `Field`, `Badge`, `Chip`, `Sheet`, `Skeleton`, `ErrorNotice`,
`EmptyState`, `Stat`, `Segmented` — plus `apps/web/src/components/app/cards.tsx`
for the app-specific cards (vehicle, reminder, provider, booking) that two or
more screens share. A screen never re-implements a card.

**Quality icons.** `apps/web/src/components/icons.tsx` holds a single stroke
icon set (24 px grid, 1.75 px stroke, round joins). No emoji, no mixed icon
libraries, no text-as-icon.

**Micro-interactions.** `.pressable` gives a 2.5 % press scale plus colour
transitions; the nav indicator animates with `ease-app`; the map sheet uses
`.animate-sheet`. Everything is wrapped in a
`@media (prefers-reduced-motion: reduce)` block that collapses animation and
transition durations to near zero, so motion is a garnish, never the only signal.

**Deliberately avoided:** giant marketing heroes, decorative blur stacks,
per-screen bespoke gradients, dead `href="#"` controls and placeholder prices.

---

## 2. Navigation

A single floating `<nav>` pill, fixed to the bottom, glass, width-capped and
centred, with exactly five destinations in this order:

| # | Tab | Route | Extra active routes |
| --- | --- | --- | --- |
| 1 | Home | `/dashboard` | — |
| 2 | Service | `/service` | `/book`, `/providers` |
| 3 | Schedule | `/schedule` | `/bookings` |
| 4 | Vehicles | `/vehicles` | `/garage` |
| 5 | History | `/history` | — |

The **PRO** membership is a *separate circular button outside the pill* on the
right, at `/pro`. It is not a sixth tab. The **Parts Store** lives inside PRO
and is labelled **COMING SOON**; there is no catalogue, no cart and no checkout
anywhere in the app.

- Active state: `aria-current="page"`, electric fill, weight shift and a lifted
  indicator; the icon-only label under each tab keeps 44 × 44 px minimum
  targets (`min-h-12`).
- Keyboard: the pill is a landmark region, each tab is a real link, focus ring
  is `:focus-visible` with a 2 px electric outline and 2 px offset.
- Narrow widths: labels truncate to icons below ~360 px and the pill keeps an
  8 px inset on both sides, so nothing is clipped at 320 px.
- Hidden entirely while the full-screen map is open.

The nav model (`APP_NAV_ITEMS`, `isAppNavActive`, `greetingKey`) lives in
`apps/web/src/lib/app-nav.ts` as pure data so it can be unit tested without a
DOM; `components/app/app-nav.tsx` only renders it.

---

## 3. The map

Home shows a **live Leaflet preview**; it is never a static image. Expanding and
collapsing are real gesture and keyboard interactions:

| Action | Inputs |
| --- | --- |
| Expand | the *Expand map* button, or an upward swipe on the preview |
| Collapse | the back control, a downward swipe on the sheet grabber, or `Escape` |

Details:

- **Real map, real engine.** Leaflet 1.9.4 is loaded dynamically in
  `components/map/map-engine.tsx`. Pan, zoom, pinch, keyboard and scroll-wheel
  are enabled while expanded and disabled while the preview is a small card.
  Exactly one Leaflet instance is ever alive: the preview *unmounts* its map
  while the overlay owns the surface (the card keeps its gradient behind it), so
  there is no double-initialised map and no leaked tile requests.
- **Swipe detection** uses Pointer Events with `touch-action: none` on the drag
  surfaces, an 8 px movement threshold before the gesture is claimed, a 56 px
  commit distance and a velocity escape hatch. A short drag does not navigate.
- **Current location.** A GPS control recentres on the device and drops a
  pulsing "you are here" dot. Permission-denied, timeout and unsupported states
  each render an honest message plus a retry, and the map falls back to the
  customer's saved city.
- **Search.** Place search goes through the same-origin `GET /api/geocode?q=`
  route (`apps/web/src/app/api/geocode/route.ts`), which proxies Nominatim with
  the required `User-Agent`, a 6 s timeout, a bounded query, a 60 s in-memory
  cache and a soft `{ results: [], degraded: true }` failure. The browser never
  contacts the geocoder directly — the customer's query is their location and
  must not leak to a third party. Provider-name matching stays local and
  instant; a failed proxy keeps those local hits and shows a calm notice instead
  of throwing. Search results move the map, not the booking.
- **A geocoder being down is not a broken map**: the local matches survive, the
  error is announced in text, and the map still pans, zooms and books.
- **Markers.** A service pin for the chosen job location, a distinct pin per
  provider kind, and **only** providers returned by
  `GET /api/v1/providers/search` for the current centre. Nothing is invented: if
  the endpoint returns no rows the sheet says so.
- **Bottom sheet.** A draggable glass sheet with three detents (peek, half,
  full), finger-following and snap-to-nearest on release, keyboard-resizable
  with `ArrowUp`/`ArrowDown`/`Home`/`End`, listing real providers with distance,
  rating and verification.
- **Address confirmation.** The resolved address is editable before it is used
  by the service wizard.
- **States.** Loading skeletons on the sheet, a permission-denied panel, an
  empty-area panel, and an error panel with retry. No silent failure.

**Tiles and licensing.** Tiles are requested from this origin through the
`/api/map-tiles/:z/:x/:y.png` rewrite in `apps/web/next.config.ts`, which proxies
`MAP_TILE_UPSTREAM` (default `https://tile.openstreetmap.org`). The proxy keeps
the app single-origin (no third-party CORS or tracker surface in the browser)
and lets the Playwright suite stub tiles deterministically. **A production
deployment must point `MAP_TILE_UPSTREAM` at a tile plan it is licensed for**;
the public OSM tile server is acceptable for development and light internal use
only, under the
[OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
Attribution is rendered by Leaflet's own control and must stay visible.

---

## 4. Screens

All eight screens are mobile-first at 360/375/390/430 px and reflow to tablet
and desktop through `.app-width` and a two-column grid above `md`.

| Screen | Route | Contents |
| --- | --- | --- |
| Home | `/dashboard` | Personalised greeting, location selector, map preview, active-job card, service entry, quick categories (taxonomy estimates as a *band*), vehicle summary, maintenance reminders, next appointment, nearby providers from the API, "why ClutchD" trust panel |
| Service | `/service` | Four-step wizard — category → issue → vehicle → review — with the description field, the confirmed map location, honest estimate band, and confirmation that links to the created booking and polls its status. Sends `vehicle_id`, `issue_tag`, `description`, `lat`, `lon`, `address`, `scheduled_at` and **no price**. |
| Schedule | `/schedule` | Upcoming and past appointments, grouped, with status, provider, time and a detail link; reschedule is offered only where the API supports it, otherwise the screen says so |
| Vehicles | `/vehicles` | Cards with make/model/plate/fuel/transmission/odometer, add and edit forms, per-vehicle detail with reminders and service history, server-side plate validation surfaced inline |
| History | `/history` | Past bookings, status, invoice/payment state, review entry points, detail links, derived summary stats (count, spend where known) and rebooking |
| PRO | `/pro` | Membership benefits, the Parts Store marked **COMING SOON**, an explicitly local-only interest form, and a clear statement that nothing is purchasable yet |
| Account | `/account` | Profile, current session, notifications with mark-all-read, language switch |
| Providers | `/providers` | Nearby provider list with filter chips, distance, rating, verification and a per-provider book/call action |

**Honesty rules enforced in the UI:** no fabricated booking, no optimistic
success, no invented provider, no placeholder price, no raw enum leaking into
copy (`physical_garage` renders as "Garage"), no "empty" state standing in for a
failed fetch — a failed vehicle fetch shows an error with retry, not "0
vehicles".

---

## 5. Localisation and accessibility

- Every new string exists in `apps/web/src/locales/en.ts` **and**
  `ta.ts`; the unit suite fails if a key is missing from either, and a browser
  test runs the app in Tamil and asserts Tamil script is actually rendered.
- Language is switchable from the header and from Account.
- Focus order follows the visual order; the map overlay is a labelled modal
  with `aria-modal`, initial focus, a focus trap and `Escape` to close.
- Decorative gradients and map canvases are `aria-hidden`; loading regions use
  `role="status"`; icon-only controls carry `aria-label`.
- `prefers-reduced-motion` collapses every animation and transition to ~0 ms and
  removes the press scale.
- `prefers-contrast: more` removes the blur entirely: `.glass` and
  `.glass-strong` become opaque white with an ink border, secondary ink text is
  darkened, shadows are dropped and the focus ring thickens to 3 px. Contrast is
  never dependent on a translucent backdrop.

---

## 6. Verification

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit -p apps/web/tsconfig.json` | 0 errors |
| E2E typecheck | `npx tsc --noEmit -p e2e/tsconfig.json` | 0 errors |
| Domain tests | `npm --workspace @clutchd/domain run test` | 32 / 32 pass |
| Web tests | `npm --workspace @clutchd/web run test` | 126 / 126 pass |
| Build | `npm --workspace @clutchd/web run build` | success, 22 routes |
| Playwright | `npm run test:e2e` | runs in CI — see note below |

**Playwright in this environment.** Chromium cannot be downloaded in the
authoring sandbox (the browser CDN is blocked), so the browser suite could not
be executed here. Instead:

1. The interaction suite was executed against the real components in jsdom
   (99 assertions across navigation, map expand/collapse by button *and* swipe,
   sheet drag, marker plotting, the service wizard's POST body, schedule,
   vehicles, history, PRO, account, providers, Tamil and failure states) — all
   pass.
2. The specs were typechecked against the Playwright typings via
   `e2e/tsconfig.json` (a check CI does not otherwise perform).
3. The Next.js dev server was started and every route returned 200, including
   the `/api/map-tiles` rewrite (which reaches the upstream and returns 500 only
   because this sandbox has no outbound network).

CI (`.github/workflows/ci.yml`, `e2e` job) installs Chromium and runs the suite,
including the new `customer-map`, `customer-screens`, `customer-navigation` and
`customer-visual` specs. The touch swipe in `customer-map.spec.ts` uses
`Input.dispatchTouchEvent` over CDP — real touch points, not synthetic events.

**Screenshots.** `e2e/customer-visual.spec.ts` captures the "after" images at
390, 430 and 820 px plus the expanded map and the permission-denied state, using
fixture data only. Run `npm run test:e2e` and take them from
`test-results/` / `playwright-report/`, or refresh baselines with
`npx playwright test customer-visual --update-snapshots`. They could not be
generated in this sandbox for the browser-download reason above; the PR
description says so rather than attaching images that were never rendered.

Widths verified for horizontal overflow: **360, 375, 390, 430**, 768, 820 and
1280 px (`expectNoHorizontalOverflow` in `e2e/support/customer.ts` sweeps nine
routes and three viewports). Nav is checked for clipping at 320, 360 and 430.

---

## 7. Out of scope for this PR

- Provider console, Virtual Garage, Physical Garage and Admin visual redesigns.
  They still import the shared primitives, so they inherit the palette and
  radius changes and keep working, but their layouts are unchanged.
- Any backend change: no new endpoint, no migration, no payment or security
  logic touched.
- A real Parts Store: no catalogue, cart, checkout or payments. The tile is
  labelled COMING SOON and the interest form stores a local preference only.
- Native packaging. This is the Next.js web app; it is mobile-first and
  installable-friendly, but this PR does not produce an Android APK.
