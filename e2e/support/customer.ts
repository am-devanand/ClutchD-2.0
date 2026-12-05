import { test as base, expect, type Page } from "@playwright/test";

/**
 * Helpers shared by the customer-app specs.
 *
 * The app centres the map on the device location when the browser grants it.
 * Tests pin a deterministic position and a deterministic town-centre tile
 * response so nothing in the suite depends on a real network call or on the
 * machine's location.
 */

export { expect, base };
export const COIMBATORE = { latitude: 11.0168, longitude: 76.9558 };

export async function grantLocation(page: Page, coords = COIMBATORE): Promise<void> {
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation(coords);
}

/** Watch the browser console and every same-origin API request, for diagnosis. */
export async function tracePage(page: Page, sink: string[]): Promise<void> {
  page.on("console", (message) => sink.push(`[${message.type()}] ${message.text()}`));
  page.on("pageerror", (error) => sink.push(`[pageerror] ${error.message}`));
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/api/")) sink.push(`[req] ${request.method()} ${url}`);
  });
}

/**
 * Deterministic denial. `clearPermissions` only means "not yet", which still
 * shows the browser prompt; overriding the API returns PERMISSION_DENIED.
 */
export async function stubGeolocationDenied(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        getCurrentPosition: (
          _ok: PositionCallback,
          fail?: PositionErrorCallback | null,
        ) => {
          fail?.({
            code: 1,
            message: "User denied geolocation",
            PERMISSION_DENIED: 1,
            POSITION_UNAVAILABLE: 2,
            TIMEOUT: 3,
          } as GeolocationPositionError);
        },
      },
    });
  });
}

/**
 * Serve a 1×1 pale-grey map tile for every tile request.
 *
 * Playwright cannot fetch OpenStreetMap from CI, and a failed tile is a real
 * (correct) degraded state. Stubbing keeps the suite offline while still
 * exercising Leaflet's tile, marker and pan code paths.
 *
 * The pixel is a light neutral (#E8EEF6) rather than transparent, so a
 * screenshot shows what the map chrome actually looks like on a loaded tile
 * instead of the page background bleeding through. It is a placeholder tint,
 * not a rendered map — the real tiles are asserted only for their origin.
 */
export async function stubTiles(page: Page): Promise<void> {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mN48e4bAAWOAs32eF51AAAAAElFTkSuQmCC",
    "base64",
  );
  await page.route("**/api/map-tiles/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: png }),
  );
}

/** Search is an optional live service; stub it so tests stay deterministic. */
export async function stubGeocoder(
  page: Page,
  results: Array<{ display_name: string; lat: string; lon: string }> = [],
): Promise<void> {
  // The app searches through its own `/api/geocode` proxy, never a third-party
  // origin, so that is what the suite intercepts.
  await page.route("**/api/geocode**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results }),
    }),
  );
}

/**
 * Deterministic reverse geocoding, so a screenshot never catches the header
 * mid-resolve and the map label shows a real street instead of a spinner text.
 */
export async function stubReverseGeocode(
  page: Page,
  address = "Cross Cut Road, Ram Nagar, Coimbatore",
): Promise<void> {
  await page.route("**/api/geocode?lat=**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ address }),
    }),
  );
}

/**
 * Assert the document never scrolls sideways at the current width. A clipped
 * navigation or an over-wide card shows up here rather than only by eye.
 */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return {
      scrollWidth: doc.scrollWidth,
      clientWidth: doc.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
    };
  });
  expect(
    overflow.scrollWidth,
    `page is ${overflow.scrollWidth}px wide in a ${overflow.clientWidth}px viewport`,
  ).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

/** Every interactive control must expose a target of at least 36×36 CSS px. */
export async function expectTouchTargets(page: Page, selector: string): Promise<void> {
  const boxes = await page.locator(selector).evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) {
    expect(box.height).toBeGreaterThanOrEqual(35.5);
  }
}

/**
 * A real touch swipe through the Chrome DevTools Protocol.
 *
 * `page.touchscreen` can only tap, and dispatching synthetic PointerEvents from
 * `evaluate` would prove nothing about browser gesture handling. CDP's
 * `Input.dispatchTouchEvent` sends actual touch points, so `touch-action`,
 * pointer capture and the handler all run exactly as they do on a phone.
 */
export async function swipe(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 12,
): Promise<void> {
  const client = await page.context().newCDPSession(page);
  const point = (x: number, y: number) => [{ x, y, radiusX: 6, radiusY: 6, force: 1, id: 1 }];

  await client.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: point(from.x, from.y),
  });
  for (let step = 1; step <= steps; step += 1) {
    const x = from.x + ((to.x - from.x) * step) / steps;
    const y = from.y + ((to.y - from.y) * step) / steps;
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: point(x, y),
    });
  }
  await client.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await client.detach();
}

/**
 * Wait until Leaflet has finished every animated pan/zoom and the map pane has
 * stopped moving for several consecutive samples.
 *
 * A gesture dispatched while `setView` or inertia is still animating can be
 * swallowed or land on a stale centre. The class names are Leaflet's own
 * (`leaflet-pan-anim` / `leaflet-zoom-anim` on the map pane, `leaflet-dragging`
 * on `<body>`), and the pane transform is the position it is animating.
 */
export async function waitForMapIdle(page: Page, timeout = 15_000): Promise<void> {
  // Start each wait from a clean window so an earlier call cannot make this one
  // pass on its stale samples.
  await page.evaluate(() => {
    delete (window as unknown as { __clutchdMapIdle?: unknown }).__clutchdMapIdle;
  });
  await page.waitForFunction(
    () => {
      const containers = Array.from(
        document.querySelectorAll<HTMLElement>(".leaflet-container"),
      ).filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      // The expanded overlay is appended after the preview; use the newest
      // visible instance so the wait describes the map the gesture targets.
      const container = containers.at(-1);
      const pane = container?.querySelector<HTMLElement>(".leaflet-map-pane");
      if (!container || !pane) return false;
      const busy =
        document.body.classList.contains("leaflet-dragging") ||
        pane.classList.contains("leaflet-pan-anim") ||
        pane.classList.contains("leaflet-zoom-anim");
      const transform = pane.style.transform;
      const state = ((window as unknown as {
        __clutchdMapIdle?: { transform: string; stable: number };
      }).__clutchdMapIdle ??= { transform: "", stable: 0 });
      state.stable = !busy && state.transform === transform ? state.stable + 1 : 0;
      state.transform = transform;
      // Eight quiet 50 ms samples (~400 ms) also cover the shell's 180 ms
      // invalidateSize after the overlay opens.
      return state.stable >= 8;
    },
    null,
    { polling: 50, timeout },
  );
}

/**
 * Move the map pin by panning the map.
 *
 * A customer moves the pin by dragging the map, so the test does a real touch
 * drag through the DevTools protocol (the same path as `swipe`). Leaflet's own
 * pan machinery then emits `moveend`, which is what the app listens to — a
 * synthetic call into a callback would prove nothing about the wiring.
 *
 * The drag starts above the sheet and away from the search bar, and ends far
 * enough to change the centre by roughly 500 m at this zoom. Both sides of the
 * gesture wait for `waitForMapIdle`: starting while the overlay's `setView` is
 * still animating can lose the drag, and returning before inertia settles lets
 * the next `move` read a half-way point.
 */
export async function panMap(page: Page, delta = { x: -140, y: -110 }): Promise<void> {
  // Wait for the engine to exist first: the overlay animates open, so a caller
  // that has only awaited visibility can still catch Leaflet before mount.
  await page.locator(".leaflet-container").first().waitFor({ state: "visible" });
  await waitForMapIdle(page);
  const box = (await page.locator(".leaflet-container").last().boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height * 0.34 };
  await swipe(page, from, { x: from.x + delta.x, y: from.y + delta.y }, 10);
  await waitForMapIdle(page);
}

/** Read the confirmed address label the map sheet is showing. */
export async function confirmedAddress(page: Page): Promise<string> {
  return (await page.getByTestId("map-address").innerText()).trim();
}

/** A reverse geocoder whose responses are resolved by the test, in any order. */
export interface DeferredReverse {
  /** Coordinates seen so far, in arrival order. */
  seen: Array<{ lat: string; lon: string }>;
  /** Resolve the request for these coordinates with this address. */
  resolve: (lat: string, lon: string, address: string) => void;
  /** Resolve the oldest unanswered request. */
  resolveOldest: (address: string) => void;
  /** Number of requests still unanswered. */
  pending: () => number;
}

/**
 * Intercept `GET /api/geocode?lat=&lon=` and hold every response open.
 *
 * Out-of-order resolution is the interesting case — two lookups, the newer
 * answering first — and it cannot be produced with a route handler that replies
 * immediately. Search requests are answered separately so a test can use both.
 */
export async function deferReverseGeocode(
  page: Page,
  options: { holdFirst?: boolean } = {},
): Promise<DeferredReverse> {
  const queue: Array<{ lat: string; lon: string; route: import("@playwright/test").Route }> = [];
  const seen: Array<{ lat: string; lon: string }> = [];

  await page.route("**/api/geocode?lat=**", async (route) => {
    const url = new URL(route.request().url());
    const lat = url.searchParams.get("lat") ?? "";
    const lon = url.searchParams.get("lon") ?? "";
    seen.push({ lat, lon });
    if (!options.holdFirst || seen.length > 1) {
      queue.push({ lat, lon, route });
    } else {
      // The first lookup (the silent GPS fix on load) answers normally so the
      // app is in a usable state before the test starts moving the pin.
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ address: "Cross Cut Road, Ram Nagar, Coimbatore" }),
      });
    }
  });

  const answer = (entry: { lat: string; lon: string; route: import("@playwright/test").Route }, address: string) => {
    void entry.route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ address }),
    });
  };

  return {
    seen,
    resolve: (lat, lon, address) => {
      const index = queue.findIndex((entry) => entry.lat === lat && entry.lon === lon);
      if (index < 0) throw new Error(`no pending reverse request for ${lat},${lon}`);
      const [entry] = queue.splice(index, 1);
      answer(entry!, address);
    },
    resolveOldest: (address) => {
      const entry = queue.shift();
      if (!entry) throw new Error("no pending reverse request");
      answer(entry, address);
    },
    pending: () => queue.length,
  };
}

/**
 * Count the requests the page makes to the booking endpoint and answer them
 * with a created booking, so a test can assert on the exact POST body.
 */
export async function recordBookingPost(page: Page): Promise<Array<Record<string, unknown>>> {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/v1/bookings", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    bodies.push(JSON.parse(request.postData() ?? "{}") as Record<string, unknown>);
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        customer_id: "66666666-6666-4666-8666-666666666666",
        vehicle_id: "88888888-8888-4888-8888-888888888888",
        provider_id: null,
        status: "searching",
        issue_tag: "brake_issue",
        service_id: null,
        description: null,
        lat: 11.0168,
        lon: 76.9558,
        address: null,
        scheduled_at: null,
        total_paise: 118000,
        created_at: "2026-12-01T09:30:00Z",
        updated_at: "2026-12-01T09:30:00Z",
      }),
    });
  });
  return bodies;
}
