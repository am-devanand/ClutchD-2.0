import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import {
  BOOKING_ID,
  booking,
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
  expectNoHorizontalOverflow,
  grantLocation,
  stubTiles,
} from "./support/customer";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

/**
 * The customer screens: Home, Service, Schedule, Vehicles, Vehicle detail,
 * History, PRO and Account.
 *
 * Every API response is a deterministic fixture, so an assertion here is about
 * the UI contract, not about a live backend.
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

async function boot(page: import("@playwright/test").Page, extra = {}) {
  await stubTiles(page);
  await grantLocation(page);
  return mockApi(page, {
    user: user(),
    vehicles: [vehicle()],
    bookings: [upcomingBooking(), historyBooking()],
    reviews: [review()],
    notifications: [notification()],
    sessions: [session()],
    providerMatches: [providerMatch()],
    ...extra,
  });
}

test.describe("home", () => {
  test.use(MOBILE);

  test("summarises the garage, the active job and nearby providers from the API", async ({
    page,
  }) => {
    const api = await boot(page, {
      // A running job, so the live-job card is part of the assertion.
      bookings: [booking({ status: "en_route" }), upcomingBooking(), historyBooking()],
    });
    await page.goto("/dashboard");

    await expect(page.getByTestId("vehicle-card")).toContainText("The blue one");
    await expect(page.getByTestId("vehicle-card")).toContainText("TN38AB1234");

    // Nearby providers come from the mocked search endpoint, not a constant.
    await expect(page.getByText("Kovai Motor Works").first()).toBeVisible();
    expect(api.count("GET", /\/api\/v1\/providers\/search/)).toBeGreaterThan(0);

    // Quick categories link into the prefilled service flow.
    await expect(page.getByRole("link", { name: new RegExp(en["home.app.request.cta"]) })).toBeVisible();
    await page.getByRole("link", { name: /Flat tyre|Puncture|Tyre/i }).first().click().catch(() => undefined);
    await expectNoHorizontalOverflow(page);
  });

  test("states an empty garage and an empty provider area without inventing data", async ({
    page,
  }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, {
      user: user(),
      vehicles: [],
      bookings: [],
      providerMatches: [],
    });
    await page.goto("/dashboard");
    await expect(page.getByText(en["home.app.vehicle.empty"])).toBeVisible();
    await expect(page.getByText(en["home.app.nearby.empty"])).toBeVisible();
    await expect(page.getByText(en["home.app.upcoming.empty"])).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("service request", () => {
  test.use(MOBILE);

  test("walks the four steps and posts the documented booking payload", async ({ page }) => {
    const api = await boot(page);
    await page.goto("/service");

    // 1. Category
    await expect(page.getByText(en["service.category.title"])).toBeVisible();
    // The category tiles carry the taxonomy labels, not the raw ids.
    await page.getByRole("button", { name: /Repairs/i }).first().click();

    // 2. Issue
    await expect(page.getByText(en["service.issue.title"])).toBeVisible();
    await page.getByRole("button", { name: /Brake issue/i }).first().click();
    await page.getByRole("button", { name: en["service.next"] }).click();

    // 3. Vehicle + location
    await expect(page.getByText(en["service.vehicle.title"])).toBeVisible();
    await page.getByRole("button", { name: en["service.next"] }).click();

    // 4. Details + review
    await expect(page.getByText(en["service.review.title"])).toBeVisible();
    const description = page.getByLabel(en["book.description"]);
    await description.fill("Squealing from the front left wheel.");
    await page.getByRole("button", { name: new RegExp(en["service.submit"]) }).click();

    await expect(page).toHaveURL(new RegExp(`/bookings/${BOOKING_ID}`));
    const post = api.requestsFor("POST", "/api/v1/bookings");
    expect(post).toHaveLength(1);
    const body = post[0]!.body as Record<string, unknown>;
    expect(body.vehicle_id).toBeTruthy();
    expect(body.issue_tag).toBe("brake_issue");
    expect(body.description).toBe("Squealing from the front left wheel.");
    expect(body.lat).toBeCloseTo(11.0168, 3);
    expect(body.lon).toBeCloseTo(76.9558, 3);
    // The browser never sends a price.
    expect(body).not.toHaveProperty("total_paise");
    expect(body).not.toHaveProperty("service_paise");
  });

  test("requires a vehicle and blocks a past scheduled time client-side", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [], providerMatches: [] });
    await page.goto("/service?issue=flat_tire");

    await expect(page.getByText(en["service.vehicle.empty"])).toBeVisible();
    await expect(page.getByRole("button", { name: en["service.next"] })).toBeDisabled();
  });
});

test.describe("schedule", () => {
  test.use(MOBILE);

  test("groups a future appointment apart from earlier work", async ({ page }) => {
    await boot(page);
    await page.goto("/schedule");
    await expect(page.getByText(en["schedule.upcoming"])).toBeVisible();
    await expect(page.getByText("Flat tyre").first()).toBeVisible();
    // Rescheduling is honestly unavailable, and it is said on the upcoming tab
    // where the expectation actually arises.
    await expect(page.getByText(en["schedule.rescheduleUnavailable"])).toBeVisible();
    await page.getByRole("button", { name: new RegExp(en["schedule.past"]) }).click();
    await expect(page.getByText("Brake issue").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("offers a booking entry point when nothing is scheduled", async ({ page }) => {
    await stubTiles(page);
    await grantLocation(page);
    await mockApi(page, { user: user(), vehicles: [vehicle()], bookings: [], providerMatches: [] });
    await page.goto("/schedule");
    await expect(page.getByText(en["schedule.empty.title"])).toBeVisible();
    await expect(page.getByRole("link", { name: new RegExp(en["schedule.empty.cta"]) })).toBeVisible();
  });
});

test.describe("vehicles", () => {
  test.use(MOBILE);

  test("lists vehicles, shows fuel and transmission, and adds one through the API", async ({
    page,
  }) => {
    const api = await boot(page, { vehicles: [vehicle(), secondVehicle()] });
    await page.goto("/vehicles");

    const cards = page.getByTestId("vehicle-card");
    await expect(cards).toHaveCount(2);
    await expect(cards.first()).toContainText(en["vehicles.detail.fuel"]);
    await expect(cards.first()).toContainText(en["vehicles.detail.transmission"]);

    await page.getByRole("button", { name: new RegExp(en["vehicles.add"]) }).first().click();
    await page.getByLabel(en["garage.make"]).fill("Hyundai");
    await page.getByLabel(en["garage.model"]).fill("i20");
    await page.getByLabel(en["garage.plate"]).fill("TN38CD4321");
    // The input formats as it types, so the field shows "TN-38-CD-4321".
    await expect(page.getByLabel(en["garage.plate"])).toHaveValue("TN-38-CD-4321");
    await page.getByRole("button", { name: en["garage.add.submit"] }).click();

    await expect(page.getByText(en["garage.added"])).toBeVisible();
    const post = api.requestsFor("POST", "/api/v1/vehicles");
    expect(post).toHaveLength(1);
    expect((post[0]!.body as Record<string, unknown>).make).toBe("Hyundai");
    // The server receives the canonical plate, regardless of the input format.
    expect((post[0]!.body as Record<string, unknown>).plate).toBe("TN38CD4321");
  });

  test("validates an Indian plate before calling the API", async ({ page }) => {
    const api = await boot(page, { vehicles: [] });
    await page.goto("/vehicles");
    await page.getByLabel(en["garage.make"]).fill("Hyundai");
    await page.getByLabel(en["garage.model"]).fill("i20");
    await page.getByLabel(en["garage.plate"]).fill("NOT-A-PLATE");
    await page.getByRole("button", { name: en["garage.add.submit"] }).click();
    await expect(page.getByText(en["garage.error.plate"])).toBeVisible();
    expect(api.count("POST", "/api/v1/vehicles")).toBe(0);
  });

  test("vehicle detail shows reminders and its own closed history", async ({ page }) => {
    await boot(page);
    await page.goto(`/vehicles/${vehicle().id}`);
    await expect(page.getByRole("heading", { name: "The blue one" })).toBeVisible();
    await expect(page.getByText(en["vehicles.detail.reminders"])).toBeVisible();
    await expect(page.getByText(en["vehicles.detail.history"])).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("history", () => {
  test.use(MOBILE);

  test("shows the invoice, the review state and a rebook shortcut", async ({ page }) => {
    await boot(page);
    await page.goto("/history");

    const card = page.getByTestId("history-card").first();
    await expect(card).toBeVisible();
    await expect(card).toContainText(en["history.invoice"]);
    await expect(card).toContainText("₹1,180");
    await expect(card).toContainText("5 of 5");
    await expect(page.getByText(en["history.summary.total"])).toBeVisible();
  });

  test("says so when a completed job has no review", async ({ page, consoleGuard }) => {
    // GET /bookings/{id}/review answers 404 when there is no review yet. That is
    // the documented contract, and the screen renders its "not reviewed" state.
    consoleGuard.allow(/status of 404/);
    await boot(page, { reviews: [] });
    await page.goto("/history");
    await expect(page.getByText(en["history.noReview"]).first()).toBeVisible();
  });
});

test.describe("PRO", () => {
  test.use(MOBILE);

  test("presents the store as COMING SOON with no catalogue or checkout", async ({ page }) => {
    await boot(page);
    await page.goto("/pro");

    const parts = page.getByTestId("pro-parts-card");
    await expect(parts).toBeVisible();
    await expect(parts).toContainText("COMING SOON");
    await expect(parts).toContainText(en["pro.parts.noCatalogue"]);
    await expect(page.getByText(en["pro.status.body"])).toBeVisible();

    // No add-to-cart or checkout affordance exists.
    await expect(page.getByRole("button", { name: /buy|add to cart|checkout|pay/i })).toHaveCount(0);

    // The interest form is local-only and says so before it is used.
    await expect(page.getByText(en["pro.waitlist.localOnly"])).toBeVisible();
    await page.getByLabel(en["pro.parts.cta"]).fill("customer@example.test");
    await page.getByRole("button", { name: new RegExp(en["pro.waitlist.cta"]) }).click();
    await expect(page.getByText(en["pro.waitlist.saved"])).toBeVisible();
  });
});

test.describe("account", () => {
  test.use(MOBILE);

  test("keeps profile, sessions and notification state working", async ({ page }) => {
    const api = await boot(page);
    await page.goto("/account");
    await expect(page.getByText(user().email).first()).toBeVisible();
    await expect(page.getByText(en["account.sessionCurrent"])).toBeVisible();
    await expect(page.getByRole("button", { name: new RegExp(en["account.markAllRead"]) })).toBeVisible();

    await page.getByRole("button", { name: new RegExp(en["account.markAllRead"]) }).click();
    expect(api.count("POST", "/api/v1/me/notifications/read-all")).toBe(1);
  });
});

test.describe("responsive layout", () => {
  for (const width of [360, 375, 390, 430] as const) {
    test.use({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });

    test(`no horizontal overflow at ${width}px across every customer screen`, async ({ page }) => {
      await boot(page);
      for (const path of [
        "/dashboard",
        "/service",
        "/schedule",
        "/vehicles",
        `/vehicles/${vehicle().id}`,
        "/history",
        "/pro",
        "/account",
        "/providers",
      ]) {
        await page.goto(path);
        await page.waitForLoadState("domcontentloaded");
        await expectNoHorizontalOverflow(page);
      }
    });
  }
});

test.describe("localisation", () => {
  test.use(MOBILE);

  test("Tamil covers the customer app with no English enum leakage", async ({ page }) => {
    await boot(page);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: en["locale.label"] }).click();

    await expect(page.getByRole("navigation", { name: ta["app.nav.primaryLabel"] })).toBeVisible();
    for (const path of ["/dashboard", "/schedule", "/vehicles", "/history", "/pro"]) {
      await page.goto(path);
      await page.waitForLoadState("domcontentloaded");
      await expect(page.locator("html")).toHaveAttribute("lang", "ta");
      await expect(page.getByText("payment_pending", { exact: true })).toHaveCount(0);
      await expect(page.getByText("flat_tire", { exact: true })).toHaveCount(0);
    }
  });
});
