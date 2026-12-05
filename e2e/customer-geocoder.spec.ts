import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import { providerMatch, user, vehicle } from "./support/data";
import { grantLocation, stubTiles } from "./support/customer";
import { en } from "../apps/web/src/locales/en";

/**
 * Geocoder usage policy, in a real browser.
 *
 * The public Nominatim instance forbids autocomplete and allows one request per
 * second per application. The rule is only real if typing is proven to produce
 * no request at all, so every assertion here counts actual HTTP requests made
 * by the page to `/api/geocode`.
 *
 * The geocoder is intercepted (never called for real): the point is what the
 * app *asks for* and when, not what an upstream would answer.
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

interface Recorder {
  calls: string[];
}

/** Intercept `/api/geocode`, recording every request URL that reached it. */
async function recordGeocoder(
  page: import("@playwright/test").Page,
  results: Array<{ display_name: string; lat: string; lon: string }> = [
    { display_name: "RS Puram, Coimbatore, Tamil Nadu, India", lat: "11.008", lon: "76.949" },
  ],
): Promise<Recorder> {
  const recorder: Recorder = { calls: [] };
  await page.route("**/api/geocode**", (route) => {
    recorder.calls.push(route.request().url());
    void route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ results }),
    });
  });
  return recorder;
}

async function openMap(page: import("@playwright/test").Page): Promise<void> {
  await stubTiles(page);
  await grantLocation(page);
  await mockApi(page, {
    user: user(),
    vehicles: [vehicle()],
    bookings: [],
    providerMatches: [
      providerMatch({ display_name: "Kovai Motor Works" }),
      providerMatch({
        id: "33333333-3333-4333-8333-555555555555",
        display_name: "Gandhipuram Tyre Point",
        distance_m: 900,
      }),
    ],
  });
  await page.goto("/dashboard");
  // Reverse geocoding for the GPS fix is a legitimate, explicit-at-load lookup;
  // let the page settle before counting search traffic.
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: en["map.expand"] }).first().click();
  await expect(page.getByTestId("map-overlay")).toBeVisible();
}

test.describe("geocoder policy", () => {
  test.use({ ...MOBILE });

  test("typing alone makes zero upstream requests; Search makes exactly one", async ({
    page,
  }) => {
    const recorder = await recordGeocoder(page);
    await openMap(page);

    const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
    const before = recorder.calls.length;

    // Every keystroke of a real query, one at a time.
    for (const value of ["R", "RS", "RS ", "RS P", "RS Pu", "RS Pur", "RS Puram"]) {
      await search.fill(value);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(600);

    expect(recorder.calls.length, "keystrokes must not reach the geocoder").toBe(before);

    // Local providers are filtered on device while typing — no request needed.
    await search.fill("Kovai");
    await expect(page.getByTestId("map-search-results")).toContainText("Kovai Motor Works");
    expect(recorder.calls.length).toBe(before);

    await search.fill("RS Puram");
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();
    await expect(page.getByRole("button", { name: /RS Puram, Coimbatore/ })).toBeVisible();

    expect(recorder.calls.length).toBe(before + 1);
    expect(recorder.calls[before]).toContain("q=RS%20Puram");
  });

  test("Enter submits the query; a second identical submit is served locally", async ({
    page,
  }) => {
    const recorder = await recordGeocoder(page);
    await openMap(page);

    const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
    const before = recorder.calls.length;

    await search.fill("Gandhipuram");
    await search.press("Enter");
    await expect(page.getByTestId("map-search-results")).toContainText("RS Puram, Coimbatore");
    expect(recorder.calls.length).toBe(before + 1);

    // Same text again: the answer is already on screen, so no new request.
    await search.fill("Gandhipuram");
    await search.press("Enter");
    await page.waitForTimeout(400);
    expect(recorder.calls.length).toBe(before + 1);
  });

  test("a rate-limited answer is explained and does not retry immediately", async ({
    page,
    consoleGuard,
  }) => {
    // The 429 is the behaviour under test, not an accident: Chromium logs every
    // non-2xx response as a console error.
    consoleGuard.allow(/status of 429/);
    const hits: string[] = [];
    await page.route("**/api/geocode?q=**", (route) => {
      hits.push(route.request().url());
      void route.fulfill({
        status: 429,
        contentType: "application/json",
        headers: { "retry-after": "2" },
        body: JSON.stringify({ results: [], limited: true, retryAfterMs: 1_800 }),
      });
    });
    await openMap(page);

    const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
    await search.fill("Saibaba Colony");
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();

    const notice = page.getByTestId("map-search-error");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("2");
    expect(hits.length).toBe(1);

    // Pressing Search again inside the window must not fire another request.
    await search.press("Enter");
    await page.waitForTimeout(300);
    expect(hits.length).toBe(1);
  });

  test("an unavailable geocoder leaves the map usable, keeps local matches and retries", async ({
    page,
    consoleGuard,
  }) => {
    // A 503 is the infrastructure state under test, not an accident: Chromium
    // logs every non-2xx response as a console error.
    consoleGuard.allow(/status of 503/);
    const hits: string[] = [];
    await page.route("**/api/geocode?q=**", (route) => {
      hits.push(route.request().url());
      void route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ results: [], unavailable: true, degraded: true }),
      });
    });
    await openMap(page);

    const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
    await search.fill("Kovai");
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();

    await expect(page.getByTestId("map-search-error")).toContainText(
      en["map.searchUnavailable"],
    );
    // The device-side match is still selectable, so the map still works.
    await page.getByTestId("map-search-results").getByRole("button", { name: /Kovai/ }).click();
    await expect(page.getByTestId("map-sheet")).toContainText("Kovai");
    await expect(page.getByTestId("map-canvas")).toBeVisible();

    // An outage is not cached as a completed search: the next explicit submit
    // must try again rather than silently doing nothing.
    await search.fill("Kovai Motor Works");
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();
    await expect.poll(() => hits.length).toBe(2);
  });

  test("the location notice is shown next to search and makes no false promise", async ({
    page,
  }) => {
    await recordGeocoder(page);
    await openMap(page);

    const hint = page.locator("#map-search-hint");
    await expect(hint).toContainText(en["map.privacyNote"]);

    const privacy = en["map.privacyNote"].toLowerCase();
    // Honest disclosure: it names the third-party provider rather than
    // claiming that nothing leaves ClutchD.
    expect(privacy).toContain("map data provider");
    for (const claim of ["never leaves", "stays on your device", "anonymous"]) {
      expect(privacy).not.toContain(claim);
    }

    // And it is also reachable in the account area.
    await page.getByTestId("map-overlay").press("Escape");
    await page.goto("/account");
    const card = page.getByTestId("account-privacy");
    await expect(card).toBeVisible();
    await expect(card).toContainText(en["account.privacy.title"]);
    await expect(card).toContainText(en["account.privacy.limits"]);
  });
});
