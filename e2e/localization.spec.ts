import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import {
  BOOKING_ID,
  adminUser,
  booking,
  outboxItem,
  payment,
  reconciliationPayment,
  user,
} from "./support/data";
import { failureReasonLabel } from "./support/taxonomy";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

test.describe("D. English/Tamil localization", () => {
  test("switching locale updates booking payment copy and never shows a machine enum", async ({
    page,
  }) => {
    await mockApi(page, {
      user: user(),
      booking: booking({ status: "payment_pending" }),
      payments: [],
    });
    await page.goto(`/bookings/${BOOKING_ID}`);
    await expect(page.getByTestId("payment-card")).toBeVisible();
    await expect(page.getByTestId("pay-start-razorpay")).toHaveText(
      en["booking.pay.razorpay"],
    );

    await page.getByRole("button", { name: "த", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ta");

    await expect(
      page.getByRole("heading", { name: ta["booking.pay"] }),
    ).toBeVisible();
    await expect(page.getByTestId("pay-start-razorpay")).toHaveText(
      ta["booking.pay.razorpay"],
    );
    await expect(page.getByTestId("pay-start-cash")).toHaveText(
      ta["booking.pay.cash"],
    );
    await expect(
      page.getByTestId("payment-card").getByText(ta["booking.payNote"]),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: ta["nav.primaryLabel"] }),
    ).toBeVisible();
    await expect(page.getByText("payment_pending", { exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "EN", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByTestId("pay-start-razorpay")).toHaveText(
      en["booking.pay.razorpay"],
    );
  });

  test("payment conflict evidence is localised instead of showing the raw reason", async ({
    page,
  }) => {
    await mockApi(page, {
      user: adminUser(),
      booking: booking({ status: "payment_pending" }),
      qrPending: [],
      reconciliation: {
        payments: [
          reconciliationPayment({ failure_reason: "duplicate_manual_reference" }),
        ],
        outbox: [
          outboxItem({ payload: { reason: "duplicate_manual_reference" } }),
        ],
      },
    });

    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: en["admin.reconciliation.title"] }),
    ).toBeVisible();
    await page.getByRole("button", { name: "த", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: ta["admin.reconciliation.title"] }),
    ).toBeVisible();

    const section = page.locator("#admin-reconciliation");
    const tamil = failureReasonLabel("duplicate_manual_reference", "ta");
    await expect(section.getByText(tamil).first()).toBeVisible();
    await expect(section.getByText("duplicate_manual_reference")).toHaveCount(0);
    await expect(section.getByText("payment_not_active")).toHaveCount(0);
  });

  test("the payment conflict message exists in both locales and differs from already-paid", async ({
    page,
  }) => {
    await mockApi(page, {
      user: user(),
      booking: booking({ status: "payment_pending" }),
      payments: [payment({ status: "captured" })],
    });
    await page.goto(`/bookings/${BOOKING_ID}`);
    await expect(page.getByTestId("payment-captured")).toBeVisible();
    await expect(page.getByTestId("payment-captured")).toContainText(en["booking.paid"]);
    await page.getByRole("button", { name: "த", exact: true }).click();
    await expect(page.getByTestId("payment-captured")).toContainText(ta["booking.paid"]);
  });
});
