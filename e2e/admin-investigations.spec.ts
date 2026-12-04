import { test, expect } from "./support/fixtures";
import { json, mockApi } from "./support/api";
import {
  BOOKING_ID,
  PAYMENT_ID,
  adminUser,
  investigation,
  investigationPage,
} from "./support/data";
import { en } from "../apps/web/src/locales/en";

function duplicateFixture() {
  return investigation({
    id: "aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa",
    topic: "payment.manual_reference_duplicate",
    category: "manual_reference_duplicate",
    state: "manual_review",
    payment_id: PAYMENT_ID,
    booking_id: BOOKING_ID,
    payment_status: "captured",
    booking_status: "payment_pending",
    event_type: null,
    gateway_order_id: null,
    gateway_payment_id: null,
    attempts: null,
    first_seen_at: null,
    last_seen_at: null,
    terminal: false,
    webhook: null,
    reason: "duplicate_manual_reference",
    manual_reference: "UPI DUP 001",
    kept_manual_reference: "upi-dup-001",
    normalized_reference: "upi-dup-001",
    kept_payment_id: "22222222-2222-4222-8222-999999999999",
    manual_reconciliation_required: true,
    refund_executed: false,
  });
}

test.describe("B. admin payment investigations", () => {
  test("separates terminal unknown orders from legacy duplicate references", async ({
    page,
  }) => {
    const terminal = investigation();
    const duplicate = duplicateFixture();
    await mockApi(page, {
      user: adminUser(),
      investigations: investigationPage([terminal, duplicate]),
    });

    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: en["admin.investigations.title"] }),
    ).toBeVisible();

    const terminalCard = page.getByTestId(`investigation-${terminal.id}`);
    await expect(terminalCard).toContainText(
      en["admin.investigations.state.terminal"],
    );
    await expect(terminalCard).toContainText("order_unmatched_1");
    await expect(terminalCard).toContainText("8");
    await expect(terminalCard).toContainText(
      en["admin.investigations.explain.unknownOrder"],
    );

    const duplicateCard = page.getByTestId(`investigation-${duplicate.id}`);
    await expect(duplicateCard).toContainText(
      en["admin.investigations.state.manualReview"],
    );
    await expect(duplicateCard).toContainText("upi-dup-001");
    await expect(duplicateCard).toContainText(
      en["admin.investigations.explain.duplicateReference"],
    );
    await expect(
      duplicateCard.getByRole("link", {
        name: en["admin.reconciliation.viewBooking"],
      }),
    ).toHaveAttribute("href", `/bookings/${BOOKING_ID}`);

    // The screen is evidence only; it must never claim an automatic refund.
    await expect(duplicateCard).toContainText(
      /no refund is executed automatically/i,
    );
  });

  test("pages through evidence without exposing unrelated rows", async ({ page }) => {
    const terminal = investigation();
    const duplicate = duplicateFixture();
    await mockApi(page, {
      user: adminUser(),
      investigations: investigationPage([terminal], {
        total: 26,
        has_more: true,
      }),
      overrides: [
        {
          method: "GET",
          path: "/api/v1/admin/payments/investigations?limit=25&offset=25",
          handler: ({ route }) =>
            json(
              route,
              investigationPage([duplicate], {
                total: 26,
                offset: 25,
                has_more: false,
              }),
            ),
        },
      ],
    });

    await page.goto("/admin");
    const section = page.locator("#admin-investigations");
    await expect(section.getByTestId(`investigation-${terminal.id}`)).toBeVisible();
    await expect(
      section.getByTestId(`investigation-${duplicate.id}`),
    ).toHaveCount(0);

    await section.getByRole("button", { name: en["admin.investigations.next"] }).click();
    await expect(
      section.getByTestId(`investigation-${duplicate.id}`),
    ).toBeVisible();
    await expect(section.getByTestId(`investigation-${terminal.id}`)).toHaveCount(0);
  });
});
