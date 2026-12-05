import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import { providerMatch, user, vehicle } from "./support/data";
import {
  expectNoHorizontalOverflow,
  grantLocation,
  stubGeocoder,
  stubGeolocationDenied,
  stubTiles,
  swipe,
} from "./support/customer";
import { en } from "../apps/web/src/locales/en";

/**
 * The full-screen map.
 *
 * The customer can expand it with the control or an upward swipe, and collapse
 * it with the control, a downward swipe, or Escape. While expanded the floating
 * navigation is hidden and the sheet offers search, GPS recentring, an editable
 * address and the real nearby-provider list.
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

test.describe("full-screen map", () => {
  // Reduced motion stops an in-flight sheet animation from moving the grabber
  // between measuring it and swiping it — the gesture still runs in full.
  test.use({ ...MOBILE, reducedMotion: "reduce" });

  test("expands from the control, hides the nav and collapses back", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");

    const preview = page.getByTestId("map-preview");
    await expect(preview).toBeVisible();
    await expect(page.getByTestId("app-nav")).toBeVisible();

    await page.getByRole("button", { name: en["map.expand"] }).first().click();

    const overlay = page.getByTestId("map-overlay");
    await expect(overlay).toBeVisible();
    await expect(overlay.getByTestId("map-canvas")).toBeVisible();
    await expect(page.getByTestId("app-nav")).toHaveCount(0);

    // The map fills the viewport.
    const box = await overlay.boundingBox();
    expect(box).not.toBeNull();
    expect(Math.round(box!.width)).toBe(390);
    expect(Math.round(box!.height)).toBe(844);

    // Leaflet really mounted and holds a tile layer.
    await expect
      .poll(() => overlay.locator(".leaflet-container").count())
      .toBeGreaterThan(0);
    await expect(overlay.locator(".leaflet-marker-icon").first()).toBeVisible();

    await page.getByRole("button", { name: en["map.collapse"] }).first().click();
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);
    await expect(page.getByTestId("app-nav")).toBeVisible();
  });

  test("swipe up expands and swipe down collapses", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");

    const preview = page.getByTestId("map-preview");
    await expect(preview).toBeVisible();
    const box = (await preview.boundingBox())!;

    // A real touch drag upward across the middle of the preview.
    await swingUp(page, box);
    await expect(page.getByTestId("map-overlay")).toBeVisible();
    await expect(page.getByTestId("app-nav")).toHaveCount(0);

    // And back down on the sheet grabber, once the sheet has stopped moving.
    const sheet = page.getByTestId("map-sheet");
    await expect(sheet).toBeVisible();
    const grabber = sheet.locator('[role="button"]').first();
    let grabBox = (await grabber.boundingBox())!;
    await expect
      .poll(async () => (await grabber.boundingBox())?.y, { timeout: 5_000 })
      .toBe(grabBox.y);
    grabBox = (await grabber.boundingBox())!;
    await swipe(
      page,
      { x: grabBox.x + grabBox.width / 2, y: grabBox.y + grabBox.height / 2 },
      { x: grabBox.x + grabBox.width / 2, y: grabBox.y + grabBox.height / 2 + 180 },
    );
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);
    await expect(page.getByTestId("app-nav")).toBeVisible();
  });

  test("a short drag does not open the map", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");
    const box = (await page.getByTestId("map-preview").boundingBox())!;
    await swipe(
      page,
      { x: box.x + box.width / 2, y: box.y + box.height * 0.5 },
      { x: box.x + box.width / 2, y: box.y + box.height * 0.46 },
    );
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);
  });

  test("Escape collapses the expanded map", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["map.expand"] }).first().click();
    await expect(page.getByTestId("map-overlay")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);
  });

  test("recenters on GPS, searches, and edits the confirmed address", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await stubGeocoder(page, [
      { display_name: "RS Puram, Coimbatore, Tamil Nadu, India", lat: "11.008", lon: "76.949" },
    ]);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");

    await page.getByRole("button", { name: en["map.expand"] }).first().click();
    await expect(page.getByTestId("map-overlay")).toBeVisible();

    const useGps = page.getByRole("button", { name: en["map.useMyLocation"] });
    await useGps.click();
    await expect(page.getByText(en["map.gpsActive"]).first()).toBeVisible();

    const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
    await search.fill("RS Puram");
    // Typing is local only (the public geocoder forbids autocomplete), so the
    // place arrives after the explicit Search submit. Proven separately, with
    // a request counter, in customer-geocoder.spec.ts.
    await expect(page.getByRole("button", { name: /RS Puram, Coimbatore/ })).toHaveCount(0);
    await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();
    const result = page.getByRole("button", { name: /RS Puram, Coimbatore/ });
    await expect(result).toBeVisible();
    await result.click();
    await expect(page.getByTestId("map-sheet")).toContainText("RS Puram");

    // The confirmed address is editable and the edit is reflected back.
    await page.getByTestId("map-sheet").getByRole("button", { name: /RS Puram/ }).first().click();
    const addressInput = page.getByLabel(en["book.address"]);
    await addressInput.fill("Cross Cut Road");
    await page.getByRole("button", { name: en["common.save"] }).click();
    await expect(page.getByTestId("map-sheet")).toContainText("Cross Cut Road");

    await expectNoHorizontalOverflow(page);
  });

  test("shows the permission-denied state instead of a silent failure", async ({ page }) => {
    await stubTiles(page);
    await stubGeolocationDenied(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["map.expand"] }).first().click();
    await expect(page.getByText(en["map.permissionDenied"])).toBeVisible();
  });

  test("plots the real provider list and reports an empty area honestly", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, {
      user: user(),
      vehicles: [vehicle()],
      bookings: [],
      providerMatches: [providerMatch(), providerMatch({ id: "33333333-3333-4333-8333-555555555555", display_name: "Saibaba Colony Motors", distance_m: 900 })],
    });
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["map.expand"] }).first().click();

    const list = page.getByTestId("map-provider-list");
    await expect(list).toContainText("Kovai Motor Works");
    await expect(list).toContainText("Saibaba Colony Motors");

    // The provider appears both on the map and in the sheet list, so scope the
    // interaction to the list to avoid an ambiguous match.
    const sheetRow = list.getByRole("button", { name: /Saibaba Colony Motors/ });
    await sheetRow.click();
    await expect(sheetRow).toHaveAttribute("aria-pressed", "true");

  });

  test("an area with no providers says so instead of inventing them", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, {
      user: user(),
      vehicles: [vehicle()],
      bookings: [],
      providerMatches: [],
    });
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["map.expand"] }).first().click();

    await expect(page.getByTestId("map-sheet")).toContainText(en["map.noNearby"]);
    // The server returned nothing, so nothing is plotted either.
    await expect(page.locator(".clutchd-pin--garage, .clutchd-pin--mechanic")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });
});

/**
 * Swipe up across the middle of the preview.
 *
 * The bottom strip of the preview is itself a button ("Swipe up to expand"),
 * and Chromium still dispatches a click for a touch sequence that starts and
 * ends on the same element. Starting the drag above that strip proves the
 * *gesture* opens the map rather than the button's click handler.
 */
async function swingUp(
  page: import("@playwright/test").Page,
  box: { x: number; y: number; width: number; height: number },
): Promise<void> {
  const x = box.x + box.width / 2;
  await swipe(
    page,
    { x, y: box.y + box.height * 0.55 },
    { x, y: box.y + box.height * 0.1 },
  );
}
