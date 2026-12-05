import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import { booking, historyBooking, upcomingBooking, user, vehicle } from "./support/data";
import { grantLocation, stubTiles, expectNoHorizontalOverflow, expectTouchTargets } from "./support/customer";
import { en } from "../apps/web/src/locales/en";

/**
 * The customer shell: floating five-tab navigation plus a separate PRO control,
 * at the four verification widths.
 *
 * The Store must never appear as a primary tab — it lives inside PRO and is
 * labelled COMING SOON there.
 */

const WIDTHS = [360, 375, 390, 430] as const;

for (const width of WIDTHS) {
  test.describe(`customer navigation at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });

    test("floating pill has five tabs, an active state and a separate PRO control", async ({
      page,
      consoleGuard,
    }) => {
      consoleGuard.allow(/status of 404/);
      await stubTiles(page);
      await grantLocation(page);
      await mockApi(page, {
        user: user(),
        vehicles: [vehicle()],
        bookings: [upcomingBooking(), historyBooking()],
      });
      await page.goto("/dashboard");

      const nav = page.getByRole("navigation", { name: en["app.nav.primaryLabel"] });
      await expect(nav).toBeVisible();

      const tabs = nav.getByRole("link");
      await expect(tabs).toHaveCount(5);
      await expect(nav.getByRole("link", { name: en["app.nav.home"] })).toHaveAttribute(
        "aria-current",
        "page",
      );

      // The five exact labels, in order.
      await expect(tabs).toHaveText([
        en["app.nav.home"],
        en["app.nav.service"],
        en["app.nav.schedule"],
        en["app.nav.vehicles"],
        en["app.nav.history"],
      ]);

      // Store is not a sixth tab.
      await expect(nav.getByText(en["pro.parts.title"])).toHaveCount(0);

      const pro = page.getByTestId("nav-pro");
      await expect(pro).toBeVisible();
      await expect(pro).toHaveText(/PRO/);

      // The pill sits above the bottom edge and never clips.
      const navBox = await nav.boundingBox();
      expect(navBox).not.toBeNull();
      expect(navBox!.x).toBeGreaterThanOrEqual(0);
      expect(navBox!.x + navBox!.width).toBeLessThanOrEqual(width);
      expect(navBox!.y + navBox!.height).toBeLessThanOrEqual(800);

      // 44px minimum touch target on every tab and on PRO.
      await expectTouchTargets(page, '[data-testid="app-nav"] a');
      await expectTouchTargets(page, '[data-testid="nav-pro"]');

      await expectNoHorizontalOverflow(page);

      // A floating pill overlays the page, so the real requirement is that
      // nothing is *unreachable*: after scrolling to the end, the last piece of
      // content still clears the pill.
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const clearance = await page.evaluate(() => {
        const nav = document.querySelector('[data-testid="app-nav"]')!;
        const navTop = nav.getBoundingClientRect().top;
        const targets = Array.from(
          document.querySelectorAll("main a, main button"),
        );
        const lowest = targets
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.height > 0)
          .reduce((max, box) => Math.max(max, box.bottom), 0);
        return { navTop, lowest };
      });
      expect(clearance.lowest).toBeLessThanOrEqual(clearance.navTop + 1);
    });

    test("every tab routes, marks itself active and keeps the page inside the viewport", async ({
      page,
      consoleGuard,
    }) => {
      // History asks for a review per closed booking. This fixture set has a
      // completed job with no review, so one 404 is the correct, expected
      // answer — the UI renders its "no review yet" state, not an error.
      consoleGuard.allow(/status of 404/);
      await stubTiles(page);
      await grantLocation(page);
      await mockApi(page, {
        user: user(),
        vehicles: [vehicle()],
        bookings: [upcomingBooking(), historyBooking()],
      });

      const routes: Array<[keyof typeof en, string, RegExp]> = [
        ["app.nav.service", "nav-service", /\/service$/],
        ["app.nav.schedule", "nav-schedule", /\/schedule$/],
        ["app.nav.vehicles", "nav-vehicles", /\/vehicles$/],
        ["app.nav.history", "nav-history", /\/history$/],
        ["app.nav.home", "nav-home", /\/dashboard$/],
      ];

      await page.goto("/dashboard");
      for (const [labelKey, testId, url] of routes) {
        await page.getByTestId(testId).click();
        await expect(page).toHaveURL(url);
        const active = page
          .getByRole("navigation", { name: en["app.nav.primaryLabel"] })
          .locator('[aria-current="page"]');
        await expect(active).toHaveText(en[labelKey]);
        await expectNoHorizontalOverflow(page);
      }
    });
  });
}

test.describe("customer navigation accessibility", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("keyboard focus reaches every tab and PRO never opens the store", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");

    const nav = page.getByRole("navigation", { name: en["app.nav.primaryLabel"] });
    for (const key of [
      "app.nav.home",
      "app.nav.service",
      "app.nav.schedule",
      "app.nav.vehicles",
      "app.nav.history",
    ] as const) {
      const link = nav.getByRole("link", { name: en[key] });
      await link.focus();
      await expect(link).toBeFocused();
    }

    await page.getByTestId("nav-pro").click();
    await expect(page).toHaveURL(/\/pro$/);
    await expect(page.getByTestId("pro-parts-card")).toContainText(en["pro.parts.status"]);
    await expect(page.getByText("COMING SOON")).toBeVisible();
  });

  test("the expanded map traps focus and returns it on close", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");

    const opener = page.getByRole("button", { name: en["map.expand"] }).first();
    await opener.focus();
    await opener.click();
    const overlay = page.getByTestId("map-overlay");
    await expect(overlay).toBeVisible();

    // Focus lands inside the modal, not on the page behind it.
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="map-overlay"]'))))
      .toBe(true);

    // Tab cycles within the overlay: twenty presses never leave it.
    for (let i = 0; i < 20; i += 1) await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="map-overlay"]'))),
    ).toBe(true);

    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    // Focus returns to the control that opened it, not to the top of the page.
    await expect(opener).toBeFocused();
  });

  test("the marketing header is not rendered twice inside the app", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [] });
    await page.goto("/dashboard");
    await expect(page.locator("header")).toHaveCount(1);
    await expect(page.locator("footer")).toHaveCount(0);
    // The old header's sign-out button must not compete with the app header.
    await expect(page.getByRole("button", { name: en["nav.logout"] })).toHaveCount(0);
  });

  test("language toggle switches the app to Tamil without any English enum", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [booking()] });
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["locale.label"] }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ta");
    const nav = page.getByRole("navigation", { name: "வாடிக்கையாளர் செயலி" });
    await expect(nav).toBeVisible();
    await expect(page.getByText("payment_pending", { exact: true })).toHaveCount(0);
  });
});
