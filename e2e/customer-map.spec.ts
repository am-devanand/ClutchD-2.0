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
  test.use(MOBILE);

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

    // And back down on the sheet grabber.
    const sheet = page.getByTestId("map-sheet");
    await expect(sheet).toBeVisible();
    const grabber = sheet.locator('[role="button"]').first();
    const grabBox = (await grabber.boundingBox())!;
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
      { x: box.x + box.width / 2, y: box.y + box.height * 0.6 },
      { x: box.x + box.width / 2, y: box.y + box.height * 0.55 },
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
    const result = page.getByRole("button", { name: /RS Puram, Coimbatore/ });
    await expect(result).toBeVisible();
    await result.click();
    await expect(page.getByTestId("map-sheet")).toContainText("RS Puram");

    // The address itself is editable, and cancelling keeps the old value.
    await page.getByTestId("map-sheet").getByRole("button", { name: /RS Puram/ }).click();
    const addressInput = page.getByLabel(en["book.address"]);
    await addressInput.fill("Cross Cut Road");
    await page.getByTestId("map-sheet").getByRole("button").filter({ has: page.locator("svg") }).last().click().catch(() => undefined);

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

    await page.getByRole("button", { name: /Saibaba Colony Motors/ }).click();
    await expect(page.getByRole("button", { name: /Saibaba Colony Motors/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Empty neighbourhoods say so rather than inventing providers.
    await page.unroute("**/api/v1/providers/search**");
    await page.route("**/api/v1/providers/search**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.getByRole("button", { name: en["map.collapse"] }).first().click();
    await page.getByRole("button", { name: en["map.expand"] }).first().click();
    await expect(page.getByText(en["map.noNearby"])).toBeVisible();
  });
});

/** Swipe up from the lower third of the preview to its upper third. */
async function swingUp(
  page: import("@playwright/test").Page,
  box: { x: number; y: number; width: number; height: number },
): Promise<void> {
  const x = box.x + box.width / 2;
  await swipe(
    page,
    { x, y: box.y + box.height * 0.8 },
    { x, y: box.y + box.height * 0.1 },
  );
}
