import { test, expect } from "./support/fixtures";
import { apiError, mockApi } from "./support/api";
import {
  BOOKING_ID,
  CAPTURED_AT,
  PAYMENT_ID,
  TOTAL_PAISE,
  booking,
  intentFor,
  payment,
  user,
  type Payment,
} from "./support/data";
import { en } from "../apps/web/src/locales/en";

const PAYMENTS_PATH = `/api/v1/payments/bookings/${BOOKING_ID}`;
const INTENTS_PATH = /\/api\/v1\/payments\/bookings\/[^/]+$/;

function paymentSetup(
  payments: Payment[],
  overrides: NonNullable<Parameters<typeof mockApi>[1]>["overrides"] = [],
) {
  return {
    user: user(),
    booking: booking({ status: "payment_pending" }),
    payments,
    overrides,
  } satisfies Parameters<typeof mockApi>[1];
}

async function openBooking(page: import("@playwright/test").Page) {
  await page.goto(`/bookings/${BOOKING_ID}`);
  await expect(page.getByTestId("payment-card")).toBeVisible();
}

test.describe("B. customer payment restoration and switching", () => {
  test("restores the stored Razorpay attempt on load and after reload without minting a second order", async ({
    page,
  }) => {
    const api = await mockApi(page, paymentSetup([payment()]));
    await openBooking(page);

    await expect(page.getByTestId("payment-active-attempt")).toBeVisible();
    await expect(page.getByTestId("payment-active-attempt")).toContainText(
      en["booking.pay.existing"],
    );
    await expect
      .poll(() => api.count("POST", INTENTS_PATH))
      .toBe(1);
    expect(api.requestsFor("POST", INTENTS_PATH)[0].body).toEqual({
      method: "razorpay",
    });

    await page.reload();
    await expect(page.getByTestId("payment-active-attempt")).toBeVisible();
    await expect.poll(() => api.count("POST", INTENTS_PATH)).toBe(2);

    await page
      .getByRole("button", { name: en["booking.pay.continue"], exact: true })
      .click();
    await expect.poll(() => api.count("POST", INTENTS_PATH)).toBe(3);
    for (const request of api.requestsFor("POST", INTENTS_PATH)) {
      expect(request.body).toEqual({ method: "razorpay" });
    }
    expect(api.count("POST", /\/capture$/)).toBe(0);
    expect(api.count("POST", /\/cancel$/)).toBe(0);
  });

  test("switches to cash only after cancel then refresh then create", async ({ page }) => {
    let cancelled = false;
    const api = await mockApi(
      page,
      paymentSetup([payment()], [
        {
          method: "POST",
          path: /\/api\/v1\/payments\/[^/]+\/cancel$/,
          handler: async ({ route }) => {
            cancelled = true;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ...payment(), status: "cancelled" }),
            });
          },
        },
        {
          method: "GET",
          path: PAYMENTS_PATH,
          handler: async ({ route }) => {
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(cancelled ? [] : [payment()]),
            });
          },
        },
        {
          method: "POST",
          path: INTENTS_PATH,
          handler: async ({ route, body }) => {
            const method = (body as { method: "cash" | "razorpay" | "qr" }).method;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(intentFor(method)),
            });
          },
        },
      ]),
    );
    await openBooking(page);

    await page.getByTestId("pay-switch-cash").click();
    const confirm = page.getByTestId("pay-switch-confirm");
    await expect(confirm).toContainText(en["booking.pay.switchConfirm"].replace("{method}", "Cash on completion"));
    expect(api.count("POST", /\/cancel$/)).toBe(0);
    expect(api.count("POST", INTENTS_PATH)).toBe(1); // only the restore/resume call

    const marker = api.requests.length;
    await confirm.click();
    await expect(page.getByRole("status").first()).toContainText(
      en["booking.pay.switchDone"].replace("{method}", "Cash on completion"),
    );

    const sequence = api.requests
      .slice(marker)
      .filter((request) => request.pathname.startsWith("/api/v1/payments/"))
      .map((request) => `${request.method} ${request.pathname}`);
    expect(sequence.slice(0, 3)).toEqual([
      `POST /api/v1/payments/${PAYMENT_ID}/cancel`,
      `GET ${PAYMENTS_PATH}`,
      `POST ${PAYMENTS_PATH}`,
    ]);
    const created = api.requestsFor("POST", INTENTS_PATH).at(-1);
    expect(created?.body).toEqual({ method: "cash" });
  });

  test("a failed cancellation never creates a replacement intent", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 409/);
    const api = await mockApi(
      page,
      paymentSetup([payment()], [
        {
          method: "POST",
          path: /\/api\/v1\/payments\/[^/]+\/cancel$/,
          handler: ({ route }) => apiError(route, 409, "already_paid", "Already paid"),
        },
        {
          method: "POST",
          path: INTENTS_PATH,
          handler: async ({ route, body }) => {
            const method = (body as { method: "cash" | "razorpay" | "qr" }).method;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(intentFor(method)),
            });
          },
        },
      ]),
    );
    await openBooking(page);

    await page.getByTestId("pay-switch-cash").click();
    await page.getByTestId("pay-switch-confirm").click();

    await expect(page.getByRole("status").first()).toContainText(
      en["booking.pay.reconciliationBody"],
    );
    expect(api.count("POST", /\/cancel$/)).toBe(1);
    const cashCreates = api
      .requestsFor("POST", INTENTS_PATH)
      .filter((request) => (request.body as { method?: string }).method === "cash");
    expect(cashCreates).toHaveLength(0);
  });

  test("an already-paid booking shows no switching controls", async ({ page }) => {
    const api = await mockApi(
      page,
      paymentSetup([
        payment({
          status: "captured",
          gateway_payment_id: "pay_test_captured",
          captured_at: CAPTURED_AT,
        }),
      ]),
    );
    await openBooking(page);

    await expect(page.getByTestId("payment-captured")).toBeVisible();
    await expect(page.getByTestId("payment-captured")).toContainText(
      en["booking.paid"],
    );
    await expect(page.getByTestId("pay-start-razorpay")).toHaveCount(0);
    await expect(page.getByTestId("pay-start-cash")).toHaveCount(0);
    await expect(page.getByTestId("pay-switch-cash")).toHaveCount(0);
    expect(api.count("POST", INTENTS_PATH)).toBe(0);
  });

  test("a late capture warns about manual reconciliation and never promises an automatic refund", async ({
    page,
  }) => {
    const api = await mockApi(
      page,
      paymentSetup([
        payment({
          status: "refund_pending",
          gateway_payment_id: "pay_test_late",
          gateway_amount_paise: TOTAL_PAISE,
          gateway_currency: "INR",
          gateway_captured_at: CAPTURED_AT,
          manual_reconciliation_required: true,
          failure_reason: "payment_not_active",
        }),
      ]),
    );
    await openBooking(page);

    const panel = page.getByTestId("payment-reconciliation");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(en["booking.pay.lateCaptureTitle"]);
    await expect(panel).toContainText(en["booking.pay.lateCaptureBody"]);
    await expect(panel).toContainText(/No refund has been issued automatically yet/i);
    await expect(panel).toContainText(/support must resolve it/i);
    await expect(panel).not.toContainText(/refund completed/i);
    await expect(page.getByTestId("pay-start-razorpay")).toHaveCount(0);
    await expect(page.getByTestId("pay-switch-cash")).toHaveCount(0);
    expect(api.count("POST", INTENTS_PATH)).toBe(0);
  });

  test("rapid repeated clicks create only one payment intent", async ({ page }) => {
    const api = await mockApi(page, paymentSetup([]));
    await openBooking(page);

    const start = page.getByTestId("pay-start-razorpay");
    await expect(start).toBeEnabled();
    await start.evaluate((element) => {
      (element as HTMLButtonElement).click();
      (element as HTMLButtonElement).click();
    });

    await expect.poll(() => api.count("POST", INTENTS_PATH)).toBe(1);
    await expect
      .poll(() => api.count("GET", PAYMENTS_PATH))
      .toBeGreaterThanOrEqual(2);
    expect(api.count("POST", INTENTS_PATH)).toBe(1);
  });
});
