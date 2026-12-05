import { test, expect } from "./support/fixtures";
import type { Page } from "@playwright/test";
import { mockApi, type MockApi } from "./support/api";
import { BOOKING_ID, user, vehicle } from "./support/data";
import {
  deferReverseGeocode,
  grantLocation,
  panMap,
  stubReverseGeocode,
  stubTiles,
} from "./support/customer";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

/**
 * The address and the coordinates must always describe one confirmed point.
 *
 * Each test walks the real booking wizard to the review step and then breaks the
 * location in a different way — a lookup still running, a pin moved after a
 * label was chosen, two reverse lookups answering out of order, a failed lookup
 * — and asserts two things: the wizard refuses to submit while the pair is not
 * honest, and whatever it finally posts carries exactly the point the customer
 * confirmed.
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

const GPS = { lat: 11.0168, lon: 76.9558 };

/** Walk steps 1–3 and land on the review step. */
async function walkToReview(page: Page): Promise<void> {
  await page.goto("/service");
  await page.getByRole("button", { name: /Repairs/i }).first().click();
  await page.getByRole("button", { name: /Brake issue/i }).first().click();
  await page.getByRole("button", { name: en["service.next"] }).click();
  await expect(page.getByText(en["service.vehicle.title"])).toBeVisible();
  await page.getByRole("button", { name: en["service.next"] }).click();
  await expect(page.getByText(en["service.review.title"])).toBeVisible();
  await page.getByLabel(en["book.description"]).fill("Squealing from the front left wheel.");
}

async function boot(page: Page): Promise<MockApi> {
  await stubTiles(page);
  await grantLocation(page);
  return mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
}

/** The submit button, whatever state it is in. */
function submitButton(page: Page) {
  return page.getByTestId("service-submit");
}

/** The exact point the sheet is describing, read from the map itself. */
async function sheetPoint(page: Page): Promise<{ lat: number; lon: number; label: string }> {
  const [lat, lon] = (await page.getByTestId("map-sheet").locator(".metric").first().innerText())
    .split(",")
    .map((part: string) => Number(part.trim()));
  return { lat: lat!, lon: lon!, label: (await page.getByTestId("map-address").innerText()).trim() };
}

test.describe("booking location consistency", () => {
  test.use({ ...MOBILE });

  test("refuses to book while the address lookup is still running", async ({ page }) => {
    const api = await boot(page);
    const reverse = await deferReverseGeocode(page, { holdFirst: true });
    await walkToReview(page);

    // Move the pin so a lookup is genuinely in flight.
    await page.getByTestId("header-location").click();
    await panMap(page);
    await expect.poll(() => reverse.pending()).toBeGreaterThan(0);

    // The label now describes the *old* pin, so the wizard must not post it.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("header-location")).toContainText(en["map.locatingAddress"]);
    await expect(submitButton(page)).toBeDisabled();
    await expect(submitButton(page)).toContainText(en["map.locationResolving"]);
    expect(api.count("POST", "/api/v1/bookings")).toBe(0);

    // Once the lookup answers, the same button books the resolved point.
    reverse.resolveOldest("Sungam Bypass, Coimbatore");
    await expect(page.getByTestId("header-location")).toContainText("Sungam Bypass");
    await expect(submitButton(page)).toBeEnabled();
  });

  test("a pin moved after a label was chosen clears that label", async ({ page }) => {
    await boot(page);
    const reverse = await deferReverseGeocode(page, { holdFirst: true });
    await page.goto("/dashboard");

    // Choose a search result: its own label, for its own coordinates.
    await page.route("**/api/geocode?q=**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [{ display_name: "Gandhipuram, Coimbatore", lat: "11.0174", lon: "76.9672" }],
        }),
      }),
    );
    await page.getByTestId("header-location").click();
    await page.getByRole("textbox", { name: en["map.searchLabel"] }).fill("Gandhipuram");
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();
    await page.getByTestId("map-search-results").getByRole("button", { name: /Gandhipuram/ }).click();
    await expect(page.getByTestId("map-address")).toHaveText("Gandhipuram, Coimbatore");

    // Now move the pin: the label no longer describes the point.
    const chosen = await sheetPoint(page);
    await panMap(page);
    await expect(page.getByTestId("map-address")).not.toHaveText("Gandhipuram, Coimbatore");
    await expect
      .poll(async () => (await sheetPoint(page)).label)
      .toContain(en["map.locatingAddress"]);

    const moved = await page.evaluate(() => sessionStorage.getItem("clutchd_service_location"));
    // Nothing stale was persisted while the pair was inconsistent.
    expect(moved === null || !moved.includes("Gandhipuram")).toBe(true);

    reverse.resolveOldest("Sungam Bypass, Coimbatore");
    await expect(page.getByTestId("map-address")).toHaveText("Sungam Bypass, Coimbatore");
    const point = await sheetPoint(page);
    expect(point.lat).not.toBeCloseTo(chosen.lat, 4);
  });

  test("an older lookup never overwrites a newer location", async ({ page }) => {
    await boot(page);
    const reverse = await deferReverseGeocode(page, { holdFirst: true });
    await page.goto("/dashboard");
    await page.getByTestId("header-location").click();
    await expect(page.getByTestId("map-overlay")).toBeVisible();

    // Two moves, two pending lookups.
    await panMap(page, { x: -120, y: -90 });
    await expect.poll(() => reverse.pending()).toBe(1);
    await panMap(page, { x: 60, y: 60 });
    await expect.poll(() => reverse.pending()).toBe(2);
    const newest = await sheetPoint(page);
    // `seen[0]` is the silent fix for the default point; the two pans follow.
    const lookups = reverse.seen.slice(-2);
    expect(lookups).toHaveLength(2);
    expect(lookups[0]).not.toEqual(lookups[1]);

    // Answer the *newer* lookup first, then the older one: the older answer
    // arrives last and must be discarded rather than overwrite the newer point.
    reverse.resolve(lookups[1]!.lat, lookups[1]!.lon, "Newer answer, right place");
    await expect(page.getByTestId("map-address")).toHaveText("Newer answer, right place");
    reverse.resolve(lookups[0]!.lat, lookups[0]!.lon, "Older answer, wrong place");
    await page.waitForTimeout(400);

    await expect(page.getByTestId("map-address")).toHaveText("Newer answer, right place");
    const after = await sheetPoint(page);
    expect(after.lat).toBeCloseTo(newest.lat, 3);
    expect(after.lon).toBeCloseTo(newest.lon, 3);
    // The older answer was not written to storage either.
    const stored = await page.evaluate(() => sessionStorage.getItem("clutchd_service_location"));
    expect(stored).not.toContain("Older answer");
  });

  test("the posted booking carries the confirmed coordinates and address", async ({ page }) => {
    const api = await boot(page);
    const reverse = await deferReverseGeocode(page, { holdFirst: true });
    await page.goto("/dashboard");
    await page.getByTestId("header-location").click();
    await panMap(page);
    await expect.poll(() => reverse.pending()).toBe(1);

    reverse.resolveOldest("Sungam Bypass, Coimbatore");
    await expect(page.getByTestId("map-address")).toHaveText("Sungam Bypass, Coimbatore");
    const confirmed = await sheetPoint(page);
    await page.getByRole("button", { name: en["map.confirm"] }).click();

    await walkToReview(page);
    await expect(submitButton(page)).toBeEnabled();
    await submitButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/bookings/${BOOKING_ID}`));

    const posts = api.requestsFor("POST", "/api/v1/bookings");
    expect(posts).toHaveLength(1);
    const body = posts[0]!.body as Record<string, unknown>;
    expect(body.address).toBe("Sungam Bypass, Coimbatore");
    // The UI shows four decimals; the posted point is the same point.
    expect(body.lat).toBeCloseTo(confirmed.lat, 3);
    expect(body.lon).toBeCloseTo(confirmed.lon, 3);
    // The pair describes one point, not two.
    expect(confirmed.label).toBe(body.address);
    expect(confirmed.lat).not.toBeCloseTo(GPS.lat, 4);
  });

  test("a failed lookup books the exact point under a clearly labelled approximation", async ({
    page,
    consoleGuard,
  }) => {
    // The 502 is the point of this test: Chromium logs every failed response.
    consoleGuard.allow(/status of 502/);
    const api = await boot(page);
    await page.route("**/api/geocode?lat=**", (route) =>
      route.fulfill({ status: 502, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/dashboard");
    await page.getByTestId("header-location").click();

    const before = await sheetPoint(page);
    await panMap(page);
    const after = await sheetPoint(page);
    expect(after.lat).not.toBeCloseTo(before.lat, 4);

    // An honest label, the exact coordinates, and a way to try again.
    await expect(page.getByTestId("map-address")).toHaveText(
      en["map.approxAddress"].replace("{city}", "Coimbatore"),
    );
    await expect(page.getByTestId("map-address")).toHaveAttribute("data-address-status", "approximate");
    await expect(page.getByTestId("map-address-retry")).toBeVisible();
    await page.getByRole("button", { name: en["map.confirm"] }).click();

    await walkToReview(page);
    await submitButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/bookings/${BOOKING_ID}`));

    const body = api.requestsFor("POST", "/api/v1/bookings")[0]!.body as Record<string, unknown>;
    expect(body.address).toBe(after.label);
    expect(body.lat).toBeCloseTo(after.lat, 3);
    expect(body.lon).toBeCloseTo(after.lon, 3);
  });

  test("a customer's own landmark is booked with the pin it was typed for", async ({ page }) => {
    const api = await boot(page);
    await stubReverseGeocode(page);
    await page.goto("/dashboard");
    await page.getByTestId("header-location").click();

    const point = await sheetPoint(page);
    await page.getByTestId("map-address").click();
    await page.locator("#map-address").fill("Behind Gandhipuram bus stand");
    await page.getByRole("button", { name: en["common.save"] }).click();

    await expect(page.getByTestId("map-address")).toHaveText("Behind Gandhipuram bus stand");
    await expect(page.getByTestId("map-address")).toHaveAttribute("data-address-status", "manual");

    // Moving the pin afterwards must not keep a landmark that belonged
    // elsewhere. The overlay is still open, so pan it directly.
    await panMap(page);
    await expect(page.getByTestId("map-address")).not.toHaveText("Behind Gandhipuram bus stand");
    await page.getByRole("button", { name: en["map.confirm"] }).click();
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);

    await walkToReview(page);
    await submitButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/bookings/${BOOKING_ID}`));

    const body = api.requestsFor("POST", "/api/v1/bookings")[0]!.body as Record<string, unknown>;
    // The booking carries the pin that now owns a geocoded label, never the old
    // landmark with new coordinates.
    expect(body.address).not.toBe("Behind Gandhipuram bus stand");
    expect(body.lat).not.toBeCloseTo(point.lat, 5);
  });

  test("the refusal and the reason are translated in Tamil", async ({ page }) => {
    await boot(page);
    const reverse = await deferReverseGeocode(page, { holdFirst: true });
    await walkToReview(page);

    // Switch language with the real control, as a customer would, and carry on
    // in the same wizard: the location state is not tied to the locale.
    await page.getByRole("button", { name: en["locale.label"] }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ta");

    await page.getByTestId("header-location").click();
    await panMap(page);
    await expect.poll(() => reverse.pending()).toBe(1);
    await page.keyboard.press("Escape");

    await expect(submitButton(page)).toBeDisabled();
    await expect(submitButton(page)).toContainText(ta["map.locationResolving"]);

    reverse.resolveOldest("சுங்கம் பைபாஸ், கோயம்புத்தூர்");
    await expect(page.getByTestId("header-location")).toContainText("சுங்கம்");
    await expect(submitButton(page)).toBeEnabled();
  });
});

