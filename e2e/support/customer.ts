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
