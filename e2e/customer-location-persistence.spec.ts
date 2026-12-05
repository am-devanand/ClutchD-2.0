import { test, expect } from "./support/fixtures";
import type { Page } from "@playwright/test";
import { mockApi } from "./support/api";
import { user, vehicle } from "./support/data";
import { panMap, grantLocation, stubTiles } from "./support/customer";
import { en } from "../apps/web/src/locales/en";
import { DEFAULT_ADDRESS } from "../apps/web/src/lib/config";

/**
 * The chosen location belongs to the session, not to a screen.
 *
 * Every customer screen used to mount its own `AppShell`, so a client-side
 * navigation unmounted the shell and reset the confirmed point to the default
 * city. These tests walk the real workflow — expand, move the pin, confirm,
 * navigate — and assert the *exact* coordinates and address survive, including
 * after visiting another screen and coming back.
 *
 * The location store is mounted above the router (`app/layout.tsx`), so what is
 * asserted here is a property of the architecture, not of a component.
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/** A point that is not the default city centre, and not the device position. */
const PICKED = "Gandhipuram, Coimbatore";
const PICKED_TEXT = "Gandhipuram, Coimbatore";

async function boot(page: Page): Promise<void> {
  await stubTiles(page);
  await grantLocation(page);
  await mockApi(page, {
    user: user(),
    vehicles: [vehicle()],
    bookings: [],
  });
}

/** Expand the map, search for a place, choose it and confirm. */
async function pickPlace(page: Page): Promise<{ lat: string; lon: string }> {
  await page.getByRole("button", { name: en["map.expand"] }).first().click();
  await expect(page.getByTestId("map-overlay")).toBeVisible();

  const search = page.getByRole("textbox", { name: en["map.searchLabel"] });
  await search.fill("Gandhipuram");
  await page.getByRole("button", { name: en["map.searchSubmit"], exact: true }).click();
  await page.getByTestId("map-search-results").getByRole("button", { name: /Gandhipuram/ }).click();

  // The chosen result's coordinates, read back from the sheet itself.
  const coords = await page
    .getByTestId("map-sheet")
    .locator(".metric")
    .first()
    .innerText();
  const [lat, lon] = coords.split(",").map((part: string) => part.trim());

  await page.getByRole("button", { name: en["map.confirm"] }).click();
  await expect(page.getByTestId("map-overlay")).toHaveCount(0);
  return { lat: lat!, lon: lon! };
}

test.describe("service location persistence", () => {
  test.use({ ...MOBILE });

  test("keeps the exact confirmed point across Home, Service and back", async ({ page }) => {
    await boot(page);
    await page.route("**/api/geocode?q=**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [
            { display_name: PICKED_TEXT, lat: "11.0174", lon: "76.9672" },
          ],
        }),
      }),
    );
    await page.goto("/dashboard");

    const chosen = await pickPlace(page);
    expect(chosen.lat).toBe("11.0174");
    expect(chosen.lon).toBe("76.9672");

    // Home shows it in the header and the hero.
    await expect(page.getByTestId("header-location")).toContainText("Gandhipuram");

    // Navigate to Service — a client-side navigation that used to reset this.
    await page.getByRole("link", { name: en["app.nav.service"] }).first().click();
    await expect(page).toHaveURL(/\/service$/);

    // The wizard's header is the same shared location, not a copy of it.
    await expect(page.getByTestId("header-location")).toContainText("Gandhipuram");

    // Open the map from Service: the exact coordinates are still the chosen
    // ones, and so is the label — one point, described the same way.
    await page.getByTestId("header-location").click();
    await expect(page.getByTestId("map-overlay")).toBeVisible();
    await expect(page.getByTestId("map-address")).toHaveText("Gandhipuram, Coimbatore");
    await expect(page.getByTestId("map-sheet").locator(".metric").first()).toHaveText("11.0174, 76.9672");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("map-overlay")).toHaveCount(0);

    // …and back to Home, without touching the map again.
    await page.getByRole("link", { name: en["app.nav.home"] }).first().click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByTestId("header-location")).toContainText("Gandhipuram");

    // A round trip through two more screens: still the same point.
    await page.getByRole("link", { name: en["app.nav.schedule"] }).first().click();
    await page.getByRole("link", { name: en["app.nav.vehicles"] }).first().click();
    await expect(page.getByTestId("header-location")).toContainText("Gandhipuram");

    await page.getByRole("link", { name: en["app.nav.service"] }).first().click();
    await expect(page.getByTestId("header-location")).toContainText("Gandhipuram");
    await expect(page.getByTestId("header-location")).not.toContainText(en["map.locatingAddress"]);
  });

  test("a direct visit to a customer route renders from the default point", async ({ page }) => {
    await boot(page);
    await page.goto("/providers");

    // A deep link has no prior selection to inherit: the app must render, with
    // the configured city rather than an empty or broken location.
    const header = page.getByTestId("header-location");
    await expect(header).toBeVisible();
    await expect(header).toContainText(DEFAULT_ADDRESS);
    const label = await header.innerText();
    expect(label).toContain(DEFAULT_ADDRESS);
    expect(label).not.toContain("undefined");
    expect(label).not.toContain("null");
    // Nothing bogus was written for a fresh visit either.
    const stored = await page.evaluate(() =>
      sessionStorage.getItem("clutchd_service_location"),
    );
    expect(stored === null || stored.includes(DEFAULT_ADDRESS)).toBe(true);
  });

  test("moving the pin persists too, with the moved coordinates", async ({ page }) => {
    await boot(page);
    await page.goto("/dashboard");

    await page.getByRole("button", { name: en["map.expand"] }).first().click();
    await expect(page.getByTestId("map-overlay")).toBeVisible();

    // A pin move is a real map pan: drag the surface and let Leaflet's own
    // `moveend` report the new centre.
    const before = await page.getByTestId("map-sheet").locator(".metric").first().innerText();
    await panMap(page);
    await expect
      .poll(() => page.getByTestId("map-sheet").locator(".metric").first().innerText())
      .not.toBe(before);

    const moved = await page.getByTestId("map-sheet").locator(".metric").first().innerText();
    await page.getByRole("button", { name: en["map.confirm"] }).click();

    await page.getByRole("link", { name: en["app.nav.service"] }).first().click();
    await expect(page.getByTestId("header-location")).toBeVisible();
    await page.getByTestId("header-location").click();
    await expect(page.getByTestId("map-sheet").locator(".metric").first()).toHaveText(moved);
  });
});
