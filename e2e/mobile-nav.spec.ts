import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import { adminUser, booking, qrPending } from "./support/data";
import { en } from "../apps/web/src/locales/en";

const widths = [375, 390] as const;

for (const width of widths) {
  test.describe(`E. mobile navigation at ${width}px`, () => {
    test.use({
      viewport: { width, height: width === 375 ? 812 : 844 },
      isMobile: true,
      hasTouch: true,
    });

    test("header nav, active tab, scrolling, logout and touch stay usable", async ({
      page,
    }) => {
      await mockApi(page, {
        user: adminUser(),
        booking: booking(),
        qrPending: [],
      });
      await page.goto("/admin");
      await expect(
        page.getByRole("heading", { name: en["admin.title"] }),
      ).toBeVisible();

      const header = page.locator("header");
      const nav = page.getByRole("navigation", { name: en["nav.primaryLabel"] });
      await expect(nav).toBeVisible();

      const scrollable = await nav.evaluate(
        (element) => element.scrollWidth > element.clientWidth,
      );
      expect(scrollable).toBe(true);

      const active = nav.locator('[aria-current="page"]');
      await expect(active).toHaveText(en["nav.admin"]);
      await expect(active).toBeInViewport();
      await expect
        .poll(() => nav.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(0);

      // Manual horizontal scrolling still works after the auto-scroll.
      await nav.evaluate((element) => {
        element.scrollLeft = 0;
      });
      expect(await nav.evaluate((element) => element.scrollLeft)).toBe(0);
      await nav.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      expect(await nav.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

      // Sticky header and no page-level horizontal overflow.
      await page.evaluate(() => window.scrollTo(0, 600));
      const headerBox = await header.boundingBox();
      expect(headerBox?.y ?? 1).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ).toBe(true);

      // Logout keeps safe spacing inside the viewport and a 36px touch target.
      const logout = page.getByRole("button", { name: en["nav.logout"] });
      const logoutBox = await logout.boundingBox();
      expect(logoutBox).not.toBeNull();
      expect(logoutBox!.x).toBeGreaterThan(0);
      expect(logoutBox!.x + logoutBox!.width).toBeLessThanOrEqual(width);
      expect(logoutBox!.height).toBeGreaterThanOrEqual(36);

      // Keyboard focus reaches the active tab.
      await active.focus();
      await expect(active).toBeFocused();

      // Touch navigation still changes the route.
      const bookingsLink = nav.getByRole("link", { name: en["nav.bookings"] });
      await bookingsLink.tap();
      await expect(page).toHaveURL(/\/bookings$/);
    });
  });
}
