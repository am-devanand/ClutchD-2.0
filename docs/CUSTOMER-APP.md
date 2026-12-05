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
- **One location, for the whole session.** The confirmed point is owned by
  `apps/web/src/lib/service-location.tsx`, mounted **above** the router in
  `app/layout.tsx`. Every customer screen — Home, Service, Schedule, Vehicles,
  History, Account, Providers — reads the same value, so navigating never resets
  it, and the header, the map, the wizard and the posted booking all describe
  one place. A direct deep link has no prior selection, so the provider starts
  from the configured city and the page renders normally. The point is also
  written to `sessionStorage` (`clutchd_service_location`, codec in
  `service-location-storage.ts`) so a phone reload mid-booking does not lose it;
  a malformed or unknown entry is ignored rather than trusted.
- **Address and coordinates always describe the same point.** Moving the pin
  drops the previous label and marks the point `resolving`; a search result is
  applied with its own label in one step; a typed landmark is `manual` and
  belongs to the coordinates it was typed for. Every reverse lookup carries a
  request id, so two lookups that answer out of order can never leave an older
  answer on a newer pin. The wizard refuses to submit while the pair is
  inconsistent (button disabled, label is the localised reason) and posts the
  exact snapshot it validated — never "Finding your address…", never old
  coordinates with a new address. A failed lookup is submittable only under the
  honest `map.approxAddress` label, with a retry beside it.
- **Current location.** A GPS control recentres on the device and drops a
  pulsing "you are here" dot. Permission-denied, timeout and unsupported states
  each render an honest message plus a retry, and the map falls back to the
  customer's saved city.
- **Search and reverse geocoding.** Both go through one same-origin route,
  `apps/web/src/app/api/geocode/route.ts` — a thin shim over
  `apps/web/src/lib/geocoder.ts`, which holds the whole policy. The API exposes
  the identical behaviour at `GET /api/v1/geocode`
  (`apps/api/app/api/v1/geocode.py` → `apps/api/app/core/geocoding.py`) for a
  deployment that routes `/api/*` to FastAPI instead:
  - `GET /api/geocode?q=` → `GEOCODER_UPSTREAM` (default Nominatim `/search`)
  - `GET /api/geocode?lat=&lon=` → `GEOCODER_REVERSE_UPSTREAM` (default
    Nominatim `/reverse`), used to turn a GPS fix into a street address.

  **Typing is not search.** Nominatim's policy forbids autocomplete outright, so
  the map has an explicit Search button (Enter submits the form) and a keystroke
  only filters providers ClutchD already holds in memory. This is enforced in
  three places, not one:

  1. `apps/web/src/lib/place-search.ts` — pure client logic: `matchLocalProviders`
     (device-side matching only, for queries at least `MIN_REMOTE_QUERY = 2`
     characters long) and
     `shouldQueryRemote`, which refuses a short query, an identical repeat, and
     anything inside an active rate-limit window.
  2. `apps/web/src/lib/geocoder.ts` — the server refuses a `q` shorter than two
     characters (`tooShort`) before it can become a request, so the route cannot
     be used as an autocomplete backend even by a script.
  3. `e2e/customer-geocoder.spec.ts` — a real browser types a query one
     character at a time and asserts **zero** requests reached `/api/geocode`,
     then asserts exactly one request with the right `q` after Search.

  **One request per second, application-wide.** The cache is checked first (60 s,
  200 entries per direction), so a repeated query costs the provider nothing.
  Anything that does reach the gate shares a single bucket: the provider meters
  the *application*, not the endpoint, so search and reverse are one budget, not
  two. The reservation is **atomic** and lives in the Redis instance the stack
  already runs for caching — one Lua script, executed with `EVAL`, in
  `scripts/geocoder-budget.lua`, which
  `apps/web/src/lib/geocoder-budget.ts` and
  `apps/api/app/core/geocoder_budget.py` both drive. The script compares the
  stored timestamp and writes the new one in the same round trip, so two web
  workers, or the web tier and the API, cannot each spend a separate second, and
  no process can read a stale value and then overwrite a newer reservation.

  There is deliberately no local-timer or lock-file fallback. If
  `GEOCODER_REDIS_URL` is unset, the Redis call fails, or the stored value is
  unreadable, the result is a refusal carrying `degraded: true` — a limiter that
  cannot see the shared budget must not invent one. The transport now keeps the
  two refusals distinct:

  - a **genuine rate limit** is `429` with `retry-after` and a
    `{ limited: true, retryAfterMs }` body;
  - an **unavailable or corrupt budget** is `503` with a
    `{ unavailable: true, degraded: true }` body and no `retry-after`, because a
    Redis outage is not a one-second wait. The customer sees the localised
    `map.searchUnavailable` message while local provider matches and the map
    keep working.

  Neither is ever queued or silently allowed. The stored stamp is Redis's own
  clock. A stamp more than one configured interval in the future is rejected as
  `CORRUPT` instead of becoming an enormous retry, and both tiers clamp any
  returned wait to two intervals as defence in depth. `GEOCODER_MIN_INTERVAL_MS`
  is floored at 1000 in both tiers, so no deployment can configure its way under
  the policy. The operator runbook is
  [GEOCODER-OPERATIONS.md](GEOCODER-OPERATIONS.md).

  The cross-language guarantee is tested under real contention, not with mocks:
  `apps/api/tests/test_geocoder_budget_cross_language.py` starts genuine
  Node and Python workers against one Redis. It asserts that a simultaneous
  burst yields exactly one grant, and that a sequential claim from the other
  runtime is refused until the first window has expired — so neither tier can
  spend a second budget, and two grants are never closer than the interval. If
  you need a hard guarantee that survives Redis itself being replaced, run a
  self-hosted geocoder (below) rather than stretching this one.

  **The contact value is not invented.** Nominatim requires a User-Agent that
  identifies the application and a way to contact its operator. There is no
  default: `GEOCODER_CONTACT_URL` (or `GEOCODER_USER_AGENT`) must be set to
  something the deployment actually owns, and until it is, the proxy refuses to
  call out (`{ notConfigured: true, degraded: true }`) instead of pretending to
  be compliant. A placeholder address would be worse than none.

  **What proxying does and does not change.** It removes the third party from
  the *browser* — no visitor IP, referrer or client identifiers reach Nominatim,
  and the request carries a ClutchD User-Agent as their policy requires. It does
  **not** remove external processing: the query text, and the coordinates of a
  reverse lookup, are still sent to the configured provider. ClutchD's own
  server becomes the apparent client; nothing is anonymised. That is why the
  customer is told so, in plain words, in two places: next to the search field
  (`map.privacyNote`) and in **Account → Location and privacy**
  (`account.privacy.*`, `data-testid="account-privacy"`). Both say the provider
  receives the query and that proxying does not anonymise it; neither claims
  that location data never reaches a third party. A production deployment that
  must keep location data in-house needs a self-hosted or commercially licensed
  geocoder behind `GEOCODER_UPSTREAM` / `GEOCODER_REVERSE_UPSTREAM` — and, if it
  sets the public Nominatim URLs, should treat that as development-only.

  **No location data in logs.** Neither proxy logs a query or a coordinate; only
  counts and decisions are ever emitted (`logger.warning("geocoder search
  degraded")` carries no payload). The map sheet and shell print no query text,
  and the only `console` call in the customer app is the panel error boundary
  reporting a component failure.
- **Bounded input, soft failure.** Input is clamped (2–120 chars for search;
  coordinates range-checked and restricted to the Coimbatore service box, with
  `outOfArea` for anything else), a 6 s `AbortSignal.timeout` bounds every
  upstream call, and failures are ordinary answers: `{ results: [], degraded:
  true }` / `{ address: null, degraded: true }`. The UI has four distinct states
  — results, "nothing found" (`map.searchNoResults`), rate-limited with a wait
  (`map.searchLimited`), and unavailable (`map.searchUnavailable`) — because
  "nowhere near you exists" and "nobody was asked" must not look the same.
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

**Screenshots.** Twelve checkpoints — eight screens, the expanded map, the
permission-denied state, and home at 430 / 820 px — are captured by
`e2e/customer-visual.spec.ts` and committed under
`e2e/customer-visual.spec.ts-snapshots/`. They are real browser captures with
fixture data. Tiles in a capture are a neutral grey placeholder (the network is
stubbed in CI), so the image shows the map *chrome* faithfully but not the
street rendering — the real tile request is asserted by origin, not by pixels.

**Tiles and licensing.** Tiles are requested from this origin through the
`/api/map-tiles/:z/:x/:y.png` rewrite in `apps/web/next.config.ts`, which proxies
`MAP_TILE_UPSTREAM` (default `https://tile.openstreetmap.org`). The proxy keeps
the app single-origin and lets Playwright stub tiles deterministically.

**A production deployment must point `MAP_TILE_UPSTREAM` at a tile plan it is
licensed for.** The public OSM tile server is acceptable for development and
light internal use only, under the
[OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/) —
proxying does not exempt a deployment from that policy, it only changes who
appears to be requesting. Attribution is rendered by Leaflet's own control and
must stay visible; it is part of the licence, not decoration. The same applies to
the geocoder via
[OSM's Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/).

**Secrets.** Both upstreams are plain public URLs configured through environment
variables; no key, token or credential is read, logged or exposed, and the proxy
routes return only the derived `{ results }` / `{ address }` shapes — never the
upstream response verbatim, and never anything from the product API.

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

Everything below was executed in this environment against a **real Chromium**
(`158.0.8127.0`, launched through Playwright), not simulated.

| Check | Command | Result |
| --- | --- | --- |
| Web typecheck | `npx tsc --noEmit -p apps/web/tsconfig.json` | **0 errors** |
| E2E typecheck | `npx tsc --noEmit -p e2e/tsconfig.json` | **0 errors** |
| Domain tests | `npm --workspace @clutchd/domain run test` | **32 / 32 pass** |
| Web tests | `npm --workspace @clutchd/web run test` | **130 / 130 pass** (was 104) |
| Production build | `npm --workspace @clutchd/web run build` | **success, 22 routes** |
| Browser suite | `npx playwright test` | **73 / 73 pass**, repeated runs |
| Route sweep | dev server | every customer route returns **200** |

### Running the browser suite here

The Playwright CDN is blocked in this sandbox, but a Chromium build is
available another way: `@sparticuz/chromium` ships the binary inside its npm
tarball, along with the NSS/NSPR shared objects it needs. The configuration
therefore accepts an override:

```bash
# Point Playwright at an already-present Chromium instead of downloading one.
PLAYWRIGHT_CHROMIUM_PATH=/path/to/chromium npx playwright test
```

`playwright.config.ts` reads `PLAYWRIGHT_CHROMIUM_PATH` and only then sets
`launchOptions.executablePath`, so GitHub Actions (which installs its own
browser) needs no override at all.

### What the browser suite covers

`e2e/customer-map.spec.ts` — 8 tests:

- expands from the control, hides the nav and collapses back
- **expands by a real upward touch swipe** and collapses by a downward swipe
  (CDP `Input.dispatchTouchEvent`, so `touch-action`, pointer capture and the
  handler all run as on a phone)
- a short drag does *not* open the map
- `Escape` collapses the expanded map
- GPS recenter, place search through `/api/geocode`, and editing the confirmed address
- the permission-denied state renders an honest message instead of failing silently
- provider markers come from the API list, and an empty area says so

`e2e/customer-navigation.spec.ts` — 12 tests at 360/375/390/430 px: five exact
tabs in order, PRO outside the pill, 44 px targets, every tab routes and marks
itself active, nothing overflows, **the last real content on the page clears the
floating pill after scrolling**, keyboard focus, no duplicated marketing header,
the Tamil switch, and **the map overlay trapping focus while open and handing it
back to the control that opened it** on close.

`e2e/customer-screens.spec.ts` — 18 tests: home with data and empty, the service
wizard asserting the exact POST body *and the absence of any price field*,
schedule grouping, vehicles (including a rejected plate), vehicle detail,
history, a completed job with no review, PRO COMING SOON with no commerce
affordance, account, the overflow sweep at four widths, and Tamil coverage.

`e2e/customer-visual.spec.ts` — 12 screenshot checkpoints, committed under
`e2e/customer-visual.spec.ts-snapshots/` (linux baselines, 3.6 MB): all eight
screens at 390 px, home at 430 and 820 px, the expanded map, and the
permission-denied map. The images in this repository **are** those captures —
generated by a real browser run, not mock-ups. They contain fixture data only.

### Bugs the browser run found (all fixed)

Running against a real engine was worth it. These were invisible to typecheck,
to the unit tests and to the jsdom harness:

1. **Swipe-to-expand did nothing on touch.** The gesture read `clientY` from
   `pointerup`, which reports no usable coordinates for a touch sequence. It now
   commits on the tracked `pointermove` position.
2. **A `NEXT_PUBLIC_API_URL` misconfiguration crashed the home feed** —
   `(shell.providers ?? []).slice is not a function`. A JSON payload that is not
   an array is now treated as "no rows" via `asList()` in `lib/api.ts`, applied to
   every list endpoint the customer app reads.
3. **The app stored "GPS connected" as the booking address.** A status string was
   being written into a field a mechanic reads. GPS fixes are now reverse
   geocoded through the same proxy, with an honest "approximate pin in
   Coimbatore" fallback.
4. **The Next.js dev indicator swallowed taps on the Home tab.** It is a floating
   badge in the bottom-left corner — exactly where the nav pill sits.
5. **The dashboard route threw `Cannot read properties of undefined
   (_leaflet_pos)` on navigation** when Leaflet's async chunk resolved after
   teardown. The instance is now disposed defensively and the timer is cleared.
6. **The map preview was duplicated** — two Leaflet instances, two gesture
   layers, two "Expand map" controls. The shell owns the single preview now.
7. **The PRO hero rendered as washed-out slate**, because its radial highlight was
   sized in percentages and therefore filled the whole tall card. It is a
   fixed-size corner accent now.
8. **"1 vehicles."** Singular/plural keys added in both locales.
9. **The map preview showed a red placeholder in tests** — the stub PNG was
   literally red. It is a neutral grey-blue tile now, so an image never claims a
   colour the product does not use.

None of these are visible in a screenshot unless you look, which is the argument
for running the browser.

### CI

`.github/workflows/ci.yml` runs `npm run test:e2e` (every spec in `e2e/`,
including all four customer specs and the visual checkpoints) after
`playwright install --with-deps chromium`, and uploads
`e2e/customer-visual.spec.ts-snapshots/` plus `test-results/` as the
`customer-app-screenshots` artifact on every run, so the "after" images are
reproducible from the pipeline.

Baselines are Linux. Playwright embeds the project and platform in the snapshot
name, so a macOS run writes its own files rather than failing on a mismatch.
Refresh intentionally with `npm run test:e2e:update`.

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
