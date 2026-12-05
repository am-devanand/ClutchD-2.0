/**
 * Pure-logic guards for the customer app.
 *
 * The map gestures, navigation active state, maintenance reminders and greeting
 * buckets are the pieces that cannot be proved by a type-check alone and are
 * cheap to pin down here without a DOM.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCATION,
  coordLabel,
  roundCoord,
  sameCoord,
} from "../src/lib/location.ts";
import { DEFAULT_ADDRESS } from "../src/lib/config.ts";
import { DEFAULT_CITY, DEFAULT_LAT, DEFAULT_LON } from "../src/lib/config.ts";
import {
  SOON_THRESHOLD_KM,
  nextReminder,
  remindersFor,
  servicesForVehicle,
} from "../src/lib/maintenance.ts";
import { APP_NAV_ITEMS, greetingKey, isAppNavActive } from "../src/lib/app-nav.ts";
import { isCustomerAppRoute } from "../src/lib/navigation.ts";

const webRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (relative: string) => readFileSync(join(webRoot, relative), "utf8");

// ── Navigation ────────────────────────────────────────────────────────────

test("the floating navigation has exactly five primary tabs in order", () => {
  assert.deepEqual(
    APP_NAV_ITEMS.map((item) => item.key),
    ["home", "service", "schedule", "vehicles", "history"],
  );
  assert.deepEqual(
    APP_NAV_ITEMS.map((item) => item.href),
    ["/dashboard", "/service", "/schedule", "/vehicles", "/history"],
  );
});

test("the Parts Store is never a primary tab", () => {
  for (const item of APP_NAV_ITEMS) {
    assert.doesNotMatch(item.href, /store|shop|parts/i);
    assert.doesNotMatch(item.labelKey, /store|parts/i);
  }
  const source = read("src/components/app/app-nav.tsx");
  assert.doesNotMatch(source, /APP_NAV_ITEMS[\s\S]*?\/store/);
  assert.match(source, /href="\/pro"/);
});

test("a tab stays active for its own nested routes but not a sibling", () => {
  const service = APP_NAV_ITEMS.find((item) => item.key === "service")!;
  const vehicles = APP_NAV_ITEMS.find((item) => item.key === "vehicles")!;
  const history = APP_NAV_ITEMS.find((item) => item.key === "history")!;

  assert.equal(isAppNavActive("/service", service), true);
  assert.equal(isAppNavActive("/book", service), true);
  assert.equal(isAppNavActive("/providers", service), true);
  assert.equal(isAppNavActive("/vehicles", service), false);

  assert.equal(isAppNavActive("/vehicles/abc", vehicles), true);
  assert.equal(isAppNavActive("/garage", vehicles), true);
  assert.equal(isAppNavActive("/history", vehicles), false);

  assert.equal(isAppNavActive("/history", history), true);
  assert.equal(isAppNavActive("/vehicles", history), false);
});

test("the app nav marks the current page and exposes a localised label", () => {
  const source = read("src/components/app/app-nav.tsx");
  assert.match(source, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(source, /aria-label=\{t\("app\.nav\.primaryLabel"\)\}/);
  assert.match(source, /min-h-12/);
  assert.match(source, /focus-visible:outline-2/);
  // A separate circular PRO control, not a sixth item in the pill.
  assert.match(source, /data-testid="nav-pro"/);
  assert.match(source, /rounded-full/);
});

test("customer app routes are excluded from the marketing chrome", () => {
  for (const path of [
    "/dashboard",
    "/service",
    "/service?issue=flat_tire",
    "/schedule",
    "/vehicles",
    "/vehicles/abc",
    "/history",
    "/pro",
    "/account",
    "/providers",
  ]) {
    assert.equal(isCustomerAppRoute(path), true, `${path} should use the app shell`);
  }
  for (const path of ["/", "/garages", "/garage", "/book", "/admin", "/provider", "/login"]) {
    assert.equal(isCustomerAppRoute(path), false, `${path} should keep the site chrome`);
  }
});

// ── Location ──────────────────────────────────────────────────────────────

test("coordinates are rounded to six decimals and compared to one metre", () => {
  assert.equal(roundCoord(11.0168001234), 11.0168);
  assert.equal(coordLabel({ lat: 11.016812, lon: 76.955811 }), "11.0168, 76.9558");
  assert.equal(sameCoord({ lat: 11.0168, lon: 76.9558 }, { lat: 11.0168001, lon: 76.9558 }), true);
  assert.equal(sameCoord({ lat: 11.0168, lon: 76.9558 }, { lat: 11.02, lon: 76.9558 }), false);
  assert.equal(sameCoord(null, DEFAULT_LOCATION), false);
  // The default is the configured city centre; the *confirmed* location (with
  // its address and resolution state) lives above the router in
  // lib/service-location.tsx, so it survives navigation.
  assert.deepEqual(DEFAULT_LOCATION, { lat: DEFAULT_LAT, lon: DEFAULT_LON });
  assert.equal(DEFAULT_ADDRESS, DEFAULT_CITY);
});

// ── Maintenance ───────────────────────────────────────────────────────────

test("reminders use the next interval after the entered odometer", () => {
  const list = remindersFor(41_250);
  const oil = list.find((item) => item.id === "oil")!;
  assert.equal(oil.dueAtKm, 50_000);
  assert.equal(oil.remainingKm, 8_750);
  assert.equal(oil.status, "ok");
});

test("a reading exactly on an interval is due now, not already passed", () => {
  const list = remindersFor(50_000);
  const oil = list.find((item) => item.id === "oil")!;
  assert.equal(oil.dueAtKm, 60_000);
  assert.equal(oil.status, "ok");

  const onBoundary = remindersFor(49_999);
  assert.equal(onBoundary.find((item) => item.id === "oil")!.dueAtKm, 50_000);
});

test("due-soon uses a fixed threshold and never guesses without an odometer", () => {
  const list = remindersFor(49_000);
  const oil = list.find((item) => item.id === "oil")!;
  assert.equal(oil.remainingKm, 1_000);
  assert.equal(oil.status, "soon");
  assert.ok(oil.remainingKm! <= SOON_THRESHOLD_KM);

  for (const empty of [null, undefined, Number.NaN]) {
    const unknown = remindersFor(empty as number | null | undefined);
    assert.ok(unknown.every((item) => item.status === "unknown"));
    assert.ok(unknown.every((item) => item.remainingKm === null));
  }
  assert.equal(nextReminder(null), null);
  assert.equal(nextReminder(0)?.id, "oil");
});

test("nextReminder picks the most urgent interval", () => {
  const reminder = nextReminder(29_500);
  assert.ok(reminder);
  assert.equal(reminder!.id, "oil");
  assert.equal(reminder!.remainingKm, 500);
});

test("service history only counts closed bookings for that vehicle", () => {
  const bookings = [
    { id: "a", vehicle_id: "v1", status: "completed" },
    { id: "b", vehicle_id: "v1", status: "searching" },
    { id: "c", vehicle_id: "v1", status: "cancelled" },
    { id: "d", vehicle_id: "v2", status: "completed" },
  ];
  assert.deepEqual(
    servicesForVehicle(bookings, "v1").map((item) => item.id),
    ["a", "c"],
  );
  assert.equal(servicesForVehicle(null, "v1").length, 0);
});

// ── Greeting ──────────────────────────────────────────────────────────────

test("the greeting bucket has no gaps across a day", () => {
  const seen = new Set<string>();
  for (let hour = 0; hour < 24; hour += 1) {
    const key = greetingKey(hour);
    assert.ok(key.startsWith("home.app.greeting."), `${hour} produced ${key}`);
    seen.add(key);
  }
  assert.deepEqual([...seen].sort(), [
    "home.app.greeting.afternoon",
    "home.app.greeting.evening",
    "home.app.greeting.morning",
    "home.app.greeting.night",
  ]);
  assert.equal(greetingKey(9), "home.app.greeting.morning");
  assert.equal(greetingKey(14), "home.app.greeting.afternoon");
  assert.equal(greetingKey(19), "home.app.greeting.evening");
  assert.equal(greetingKey(2), "home.app.greeting.night");
});

// ── Honesty guards ────────────────────────────────────────────────────────

test("the map is a real Leaflet map, not a static image", () => {
  const engine = read("src/components/map/map-engine.tsx");
  assert.match(engine, /await import\("leaflet"\)/);
  assert.match(engine, /L\.tileLayer\(/);
  assert.match(engine, /L\.marker\(/);
  // Tiles are proxied through this origin, not referenced cross-origin.
  assert.match(engine, /TILE_URL = "\/api\/map-tiles\//);

  const sheet = read("src/components/map/map-sheet.tsx");
  assert.match(sheet, /role="dialog"/);
  assert.match(sheet, /aria-modal="true"/);
  assert.doesNotMatch(sheet, /<img[^>]+src="[^"]*staticmap/);
});

test("the map supports expand by control and by swipe, and collapse by three routes", () => {
  const sheet = read("src/components/map/map-sheet.tsx");
  // The gesture commits on the tracked move position, not on the release point:
  // a touch `pointerup` reports no usable coordinates, so reading them there
  // silently disabled swipe-to-expand in real browsers.
  assert.match(sheet, /const dy = end - start\.y/);
  assert.match(sheet, /onPointerMove=\{onGestureMove\}/);
  assert.match(sheet, /if \(dy <= -SWIPE_COMMIT_PX && !expanded\) onExpand\(\)/);
  assert.match(sheet, /if \(dy >= SWIPE_COMMIT_PX && expanded\) onCollapse\(\)/);
  assert.doesNotMatch(
    sheet,
    /const dy = event\.clientY - start\.y/,
    "release-point coordinates are unreliable for touch",
  );
  assert.match(sheet, /event\.key === "Escape"/);
  assert.match(sheet, /onClick=\{onCollapse\}/);
  // The navigation hides while the map is expanded.
  const shell = read("src/components/app/app-shell.tsx");
  assert.match(shell, /\{mapMode === "expanded" \? null : <AppNav \/>\}/);
  // Only one Leaflet instance may ever be alive: the preview suspends itself
  // while the overlay owns the surface.
  assert.match(sheet, /suspended \? /);
  assert.match(shell, /suspended=\{shell\.mapMode === "expanded"\}/);
});

test("a GPS fix is turned into an address, never a status string", () => {
  // The reverse lookup and its label live in the session-wide location store;
  // the shell consumes that store rather than keeping its own copy.
  const store = read("src/lib/service-location.tsx");
  // "GPS connected" is a status, not a place. Storing it would print a
  // meaningless string on a real booking.
  assert.doesNotMatch(store, /address: t\("map\.gpsActive"\)/);
  assert.match(store, /`\/api\/geocode\?lat=\$\{coords\.lat\}&lon=\$\{coords\.lon\}`/);
  assert.match(store, /t\("map\.approxAddress"/);

  const shell = read("src/components/app/app-shell.tsx");
  assert.match(shell, /useServiceLocation/);
});

test("the geocoder proxy bounds input, times out and stays same-origin", () => {
  // The policy moved to `src/lib/geocoder.ts` so it can be tested without a
  // request object; the route is a shim over it. The assertions are unchanged.
  const route = read("src/lib/geocoder.ts");
  // Both search and reverse are served from this origin.
  assert.match(route, /SEARCH_UPSTREAM/);
  assert.match(route, /REVERSE_UPSTREAM/);
  assert.match(route, /SERVICE_AREA/);
  assert.match(route, /AbortSignal\.timeout\(6_000\)/);
  assert.match(route, /User-Agent/);
  // A degraded upstream is an answer, not an error page.
  assert.match(route, /degraded: true/);
});

test("pluralised counts are grammatical", () => {
  const home = read("src/app/dashboard/page.tsx");
  assert.match(home, /garage\.vehicleCountOne/);
  assert.match(read("src/locales/en.ts"), /"garage\.vehicleCountOne": "vehicle"/);
  assert.match(read("src/locales/ta.ts"), /"garage\.vehicleCountOne": "வாகனம்"/);
});

test("the PRO store is labelled COMING SOON and has no commerce code", () => {
  const source = read("src/app/pro/page.tsx");
  assert.match(source, /pro\.parts\.status/);
  assert.match(source, /pro\.parts\.noCatalogue/);
  assert.doesNotMatch(source, /addToCart|createOrder|razorpay\.open|razorpay\.checkout/);
  assert.match(source, /window\.localStorage/);
  assert.match(source, /pro\.waitlist\.localOnly/);
});

test("the customer booking flow sends no money fields and uses the shared API client", () => {
  const source = read("src/app/service/page.tsx");
  assert.match(source, /api\.post<Booking>\("\/api\/v1\/bookings"/);
  assert.doesNotMatch(source, /total_paise|service_paise|amount_paise/);
  assert.match(source, /issue_tag/);
  assert.match(source, /vehicle_id/);
  assert.match(source, /scheduled_at/);
});

test("reminders and nearby providers are derived, never hardcoded lists", () => {
  const home = read("src/app/dashboard/page.tsx");
  // Home renders whatever the shell fetched; it never embeds a provider list.
  assert.match(home, /shell\.providers/);
  assert.match(read("src/lib/providers.ts"), /\/api\/v1\/providers\/search/);
  assert.doesNotMatch(home, /"Kovai Motor Works"|"RS Puram Auto Care"/);
  assert.match(home, /useAppShell\(\)/);

  const providers = read("src/app/providers/page.tsx");
  assert.match(providers, /api\/v1\/providers\/search/);
  assert.doesNotMatch(providers, /display_name: "[A-Z]/);
});

test("the floating navigation and map respect reduced motion", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /animation-duration: 0\.001ms !important/);
  assert.match(css, /transition-duration: 0\.001ms !important/);
});

test("customer screens reuse the shared design-system components", () => {
  for (const page of [
    "src/app/dashboard/page.tsx",
    "src/app/service/page.tsx",
    "src/app/schedule/page.tsx",
    "src/app/vehicles/page.tsx",
    "src/app/history/page.tsx",
    "src/app/pro/page.tsx",
  ]) {
    const source = read(page);
    assert.match(source, /from "@\/components\/ui"/, `${page} should use shared UI`);
    assert.match(source, /CustomerScreen/, `${page} should render inside the app shell`);
  }
});

// ── Geocoder proxy ──────────────────────────────────────────────────────────

test("place search goes through a same-origin proxy, never a third party", () => {
  const sheet = read("src/components/map/map-sheet.tsx");
  // The browser must not call the geocoder directly: the query is customer
  // input and the public service forbids browser-side autocomplete.
  assert.ok(!/https?:\/\/nominatim/.test(sheet), "map-sheet must not call a third party");
  assert.match(sheet, /`\/api\/geocode\?q=\$\{encodeURIComponent\(q\)\}`/);

  const route = read("src/lib/geocoder.ts");
  assert.match(route, /User-Agent/);
  assert.match(route, /AbortSignal\.timeout/);
  // Failure is soft: a missing geocoder must not break the map.
  assert.match(route, /degraded: true/);
  assert.match(route, /status: 200/);
  // The proxy must not touch the product API.
  assert.ok(!route.includes("/api/v1"), "geocoder proxy must not call the product API");

  // The route itself stays a shim: no policy, no upstream URL, no fetch.
  const shim = read("src/app/api/geocode/route.ts");
  assert.match(shim, /from "@\/lib\/geocoder"/);
  assert.ok(!shim.includes("fetch("), "the route must not fetch upstream itself");
  assert.ok(!/nominatim/.test(shim), "the route must not embed an upstream URL");
});

test("the map tile upstream is configurable and not hard-coded into the browser", () => {
  const config = read("next.config.ts");
  assert.match(config, /MAP_TILE_UPSTREAM/);

  const engine = read("src/components/map/map-engine.tsx");
  assert.ok(!/https?:\/\/tile\./.test(engine));
});

test("glass surfaces give way to opaque, high-contrast panels on request", () => {
  const css = read("src/app/globals.css");
  const block = css.slice(css.indexOf("@media (prefers-contrast: more)"));
  assert.ok(block.length > 0, "a prefers-contrast rule must exist");
  assert.match(block, /\.glass[\s\S]*?background: #ffffff/);
  assert.match(block, /backdrop-filter: none/);
  assert.match(block, /--color-ink-faint: #33456b/);
});

test("an unknown provider kind never prints a raw enum", () => {
  const sheet = read("src/components/map/map-sheet.tsx");
  assert.ok(
    !/return humanise\(kind\)/.test(sheet),
    "falling back to humanise() would show physical_garage on a Tamil screen",
  );
});

// ── Geocoder deployment contract ────────────────────────────────────────────

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const readRepo = (relative: string) => readFileSync(join(repoRoot, relative), "utf8");

test("every geocoder request goes through the one shared budget", () => {
  const lib = read("src/lib/geocoder.ts");
  const budget = read("src/lib/geocoder-budget.ts");
  // Search and reverse claim the same bucket: the provider meters the whole
  // application, so two buckets would let the pair double the rate.
  assert.match(budget, /UPSTREAM_BUCKET = "upstream"/);
  assert.equal((lib.match(/bucket: UPSTREAM_BUCKET/g) ?? []).length, 2);
  // The budget is claimed before the upstream call and a refusal is either a
  // genuine 429 or an infrastructure 503 — never a silent bypass, and never an
  // outage disguised as a short wait.
  assert.match(lib, /budgetRefusal\(slot\)/);
  assert.match(lib, /status: 429/);
  assert.match(lib, /status: 503/);
  assert.match(lib, /retry-after/);
  // The claim is one atomic Redis script, not a lock file: no filesystem
  // lease, no stale-lock reclaim, nothing to release.
  assert.match(budget, /eval\(BUDGET_SCRIPT/);
  assert.doesNotMatch(budget, /unlink|rename|O_EXCL/);
  // Configuration cannot go below the policy floor.
  assert.match(budget, /DEFAULT_MIN_INTERVAL_MS = 1_000/);
  assert.match(budget, /value < DEFAULT_MIN_INTERVAL_MS/);
  // No query or coordinate is logged.
  assert.doesNotMatch(lib, /console\.(log|info|warn|error)/);
});

test("the API tier claims the same key with byte-identical script text", () => {
  const api = readRepo("apps/api/app/core/geocoding.py");
  const apiBudget = readRepo("apps/api/app/core/geocoder_budget.py");
  assert.match(apiBudget, /UPSTREAM_BUCKET = "upstream"/);
  assert.match(apiBudget, /KEY_PREFIX = "clutchd:geocoder:budget:"/);
  assert.match(apiBudget, /eval\(BUDGET_SCRIPT, 1, key/);
  // A corrupt value is refused, never read as first use.
  assert.match(apiBudget, /CORRUPT/);
  // No filesystem lease remains: the only mention of one is the docstring that
  // explains what was replaced and why.
  const code = apiBudget
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("``") && !line.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(code, /os\.open|os\.unlink|st_mtime|LOCK_STALE/);
  // The configured interval is floored at the policy value in both tiers.
  assert.match(
    readRepo("apps/api/app/core/config.py"),
    /geocoder_min_interval_ms: int = Field\(default=1_000, ge=1_000\)/,
  );
  assert.doesNotMatch(api, /logger\.(info|warning|error)\([^)]*query/);
  // The claim is never made through a lock file in the service either.
  assert.doesNotMatch(api, /reserve_upstream_slot|geocoder_gate_dir/);
});

test("production routing and compose give both tiers the same Redis budget", () => {
  const caddy = readRepo("infra/Caddyfile");
  const geocodeAt = caddy.indexOf("@geocode path /api/geocode");
  const apiAt = caddy.indexOf("@api path /api/*");
  assert.ok(geocodeAt >= 0, "Caddy must route /api/geocode explicitly");
  assert.ok(geocodeAt < apiAt, "the /api/geocode matcher must precede /api/*");

  const compose = readRepo("infra/docker-compose.yml");
  // One Redis instance, reachable by both tiers: this is what makes the limit
  // application-wide instead of per process. The old shared volume is gone.
  assert.equal((compose.match(/GEOCODER_REDIS_URL: redis:\/\/redis:6379\/0/g) ?? []).length, 2);
  assert.doesNotMatch(compose, /geocoder-gate|GEOCODER_GATE_DIR/);
});

test("no deployment default invents a contact address", () => {
  for (const file of [".env.example", "infra/docker-compose.yml"]) {
    const source = readRepo(file);
    assert.doesNotMatch(
      source,
      /GEOCODER_CONTACT_URL=\S+@/,
      `${file} must not contain an invented email`,
    );
  }
  const example = readRepo(".env.example");
  assert.match(example, /^GEOCODER_CONTACT_URL=\s*$/m);
});
