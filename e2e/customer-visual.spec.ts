import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import {
  historyBooking,
  notification,
  providerMatch,
  review,
  secondVehicle,
  session,
  upcomingBooking,
  user,
  vehicle,
} from "./support/data";
import {
  grantLocation,
  stubGeolocationDenied,
  stubReverseGeocode,
  stubTiles,
} from "./support/customer";

/**
 * Visual checkpoint for the customer application.
 *
 * These screenshots are the "after" images attached to the pull request. They
 * use fixture data only — no real customer, invoice or payment information is
 * ever rendered, so the artefacts are safe to share.
 *
 *   npm run test:e2e:update   # refresh the baselines after an intentional change
 */

/**
 * Wait for every in-flight CSS/Web animation to finish, then screenshot.
 *
 * Playwright's `animations: "disabled"` cancels finite animations, which leaves
 * an element that entered with `animation-fill-mode: both` at its *first* frame
 * — a half-faded card in the image. Waiting for the real animations to settle
 * captures what a customer actually sees.
 */
async function settle(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

const SNAPSHOT = { animations: "allow", caret: "hide", scale: "css" } as const;

test.describe("customer app visual checkpoints", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await stubTiles(page);
    await stubReverseGeocode(page);
    await grantLocation(page);
    await mockApi(page, {
      user: user(),
      vehicles: [vehicle(), secondVehicle()],
      bookings: [upcomingBooking(), historyBooking()],
      reviews: [review()],
      notifications: [notification()],
      sessions: [session()],
      providerMatches: [providerMatch()],
    });
  });

  const screens: Array<[string, string]> = [
    ["home", "/dashboard"],
    ["service", "/service"],
    ["schedule", "/schedule"],
    ["vehicles", "/vehicles"],
    ["history", "/history"],
    ["pro", "/pro"],
    ["account", "/account"],
    ["providers", "/providers"],
  ];

  for (const [name, path] of screens) {
    test(`mobile screenshot — ${name}`, async ({ page }) => {
      await page.goto(path);
      // Wait for the first data paint, not just the shell.
      await expect(page.getByTestId("app-nav")).toBeVisible();
      await expect(page.locator(".shimmer, [role='status']")).toHaveCount(0, {
        timeout: 15_000,
      });
      await settle(page);
      await expect(page).toHaveScreenshot(`${name}-390.png`, SNAPSHOT);
    });
  }

  test("mobile screenshot — map expanded", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /expand map/i }).first().click();
    await expect(page.getByTestId("map-sheet")).toBeVisible();
    // The sheet slides in and the search field holds focus; wait for both, or
    // the checkpoint catches a focus ring or a half-open sheet.
    await settle(page);
    await page.locator("#map-search").blur();
    await settle(page);
    await expect(page).toHaveScreenshot("map-expanded-390.png", SNAPSHOT);
  });

  test("mobile screenshot — location permission denied", async ({ page }) => {
    await stubGeolocationDenied(page);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /expand map/i }).first().click();
    await expect(page.getByText(/permission was denied/i)).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("map-denied-390.png", SNAPSHOT);
  });
});

test.describe("customer app visual checkpoints — wide", () => {
  test.use({ viewport: { width: 430, height: 900 }, isMobile: true, hasTouch: true });

  test("mobile screenshot — home at 430px", async ({ page }) => {
    await stubTiles(page);
    await stubReverseGeocode(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [upcomingBooking()], providerMatches: [providerMatch()] });
    await page.goto("/dashboard");
    await expect(page.getByTestId("app-nav")).toBeVisible();
    await expect(page.locator(".shimmer")).toHaveCount(0, { timeout: 15_000 });
    await settle(page);
    await expect(page).toHaveScreenshot("home-430.png", SNAPSHOT);
  });

  test("tablet screenshot — home at 820px", async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 1100 });
    await stubTiles(page);
    await stubReverseGeocode(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [upcomingBooking()], providerMatches: [providerMatch()] });
    await page.goto("/dashboard");
    await expect(page.getByTestId("app-nav")).toBeVisible();
    await expect(page.locator(".shimmer")).toHaveCount(0, { timeout: 15_000 });
    await settle(page);
    await expect(page).toHaveScreenshot("home-820.png", SNAPSHOT);
  });
});
