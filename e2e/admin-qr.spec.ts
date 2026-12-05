import { test, expect } from "./support/fixtures";
import { apiError, deferred, json, mockApi } from "./support/api";
import {
  BOOKING_ID,
  CAPTURED_AT,
  PAYMENT_ID,
  TOTAL_PAISE,
  adminBooking,
  adminUser,
  booking,
  qrPending,
} from "./support/data";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

const QR_PATH = "/api/v1/admin/payments/qr-pending?limit=100";
const RECONCILIATION_PATH = "/api/v1/admin/payments/reconciliation?limit=100";

function qrSetup(
  overrides: NonNullable<Parameters<typeof mockApi>[1]>["overrides"] = [],
) {
  const qr = qrPending();
  return {
    qr,
    options: {
      user: adminUser(),
      booking: booking({ status: "payment_pending" }),
      adminBookings: [adminBooking()],
      qrPending: [qr],
      overrides,
    } satisfies Parameters<typeof mockApi>[1],
  };
}

async function openQrCard(page: import("@playwright/test").Page, qrId: string) {
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: en["admin.qr.title"] }),
  ).toBeVisible();
  const card = page.getByTestId(`qr-card-${qrId}`);
  await expect(card).toBeVisible();
  return card;
}

async function fillValidQr(card: import("@playwright/test").Locator, reference: string) {
  await card.getByTestId("qr-reference").fill(reference);
  await card.getByTestId("qr-acknowledge").check();
}

test.describe("A. admin QR settlement", () => {
  test("requires acknowledgement, posts the verified amount/reference and refreshes evidence", async ({
    page,
  }) => {
    const { qr, options } = qrSetup();
    const api = await mockApi(page, options);
    const card = await openQrCard(page, qr.id);

    await expect(card).toContainText("₹1,180");
    await expect(card).toContainText(BOOKING_ID);
    await expect(card).toContainText(en["admin.qr.expected"]);

    const submit = card.getByTestId("qr-submit");
    await expect(submit).toBeDisabled();

    await card.getByTestId("qr-reference").fill("UPI-ABC-1234");
    await expect(submit).toBeDisabled();
    await card.getByTestId("qr-acknowledge").check();
    await expect(submit).toBeEnabled();

    const qrBefore = api.count("GET", QR_PATH);
    const reconciliationBefore = api.count("GET", RECONCILIATION_PATH);

    await submit.click();

    await expect(card.getByTestId("qr-confirmed")).toContainText("UPI-ABC-1234");
    const posts = api.requestsFor("POST", /\/api\/v1\/payments\/[^/]+\/confirm-qr$/);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      amount_paise: TOTAL_PAISE,
      upi_reference: "UPI-ABC-1234",
    });

    await expect
      .poll(() => api.count("GET", QR_PATH))
      .toBeGreaterThan(qrBefore);
    await expect
      .poll(() => api.count("GET", RECONCILIATION_PATH))
      .toBeGreaterThan(reconciliationBefore);
  });

  test("shows success only after the API confirms the settlement", async ({ page }) => {
    const gate = deferred();
    const { qr, options } = qrSetup([
      {
        method: "POST",
        path: new RegExp(`/api/v1/payments/${qrPending().id}/confirm-qr$`),
        handler: async ({ route, body }) => {
          await gate.promise;
          await json(route, {
            id: PAYMENT_ID,
            status: "captured",
            manual_reference: (body as { upi_reference?: string }).upi_reference,
            captured_at: CAPTURED_AT,
          });
        },
      },
    ]);
    await mockApi(page, options);
    const card = await openQrCard(page, qr.id);

    await fillValidQr(card, "UPI-GATED-01");
    await card.getByTestId("qr-submit").click();

    await expect(card.getByTestId("qr-submit")).toContainText(
      en["admin.qr.submitting"],
    );
    await expect(card.getByTestId("qr-confirmed")).toHaveCount(0);

    gate.resolve();
    await expect(card.getByTestId("qr-confirmed")).toContainText("UPI-GATED-01");
  });

  test("shows a reused-reference conflict without refreshing or claiming success", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 409/);
    const { qr, options } = qrSetup([
      {
        method: "POST",
        path: /\/api\/v1\/payments\/[^/]+\/confirm-qr$/,
        handler: ({ route }) =>
          apiError(
            route,
            409,
            "manual_reference_conflict",
            "This UPI/bank reference was already used to settle another payment",
          ),
      },
    ]);
    const api = await mockApi(page, options);
    const card = await openQrCard(page, qr.id);
    const qrBefore = api.count("GET", QR_PATH);

    await fillValidQr(card, "UPI-REUSED-1");
    await card.getByTestId("qr-submit").click();

    const error = card.getByTestId("qr-error");
    await expect(error).toContainText(en["admin.qr.error.referenceConflict"]);
    await expect(error).not.toContainText("manual_reference_conflict");
    await expect(card.getByTestId("qr-confirmed")).toHaveCount(0);
    expect(api.count("GET", QR_PATH)).toBe(qrBefore);
  });

  test("handles a gateway-settled payment without a manual success", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 409/);
    const { qr, options } = qrSetup([
      {
        method: "POST",
        path: /\/api\/v1\/payments\/[^/]+\/confirm-qr$/,
        handler: ({ route }) =>
          apiError(route, 409, "already_paid", "Payment already settled"),
      },
    ]);
    const api = await mockApi(page, options);
    const card = await openQrCard(page, qr.id);
    const qrBefore = api.count("GET", QR_PATH);

    await fillValidQr(card, "UPI-GATEWAY-1");
    await card.getByTestId("qr-submit").click();

    const error = card.getByTestId("qr-error");
    await expect(error).toContainText(en["admin.qr.error.alreadySettled"]);
    await expect(error).toContainText(/gateway|another admin/i);
    await expect(card.getByTestId("qr-confirmed")).toHaveCount(0);
    await expect.poll(() => api.count("GET", QR_PATH)).toBeGreaterThan(qrBefore);
  });

  test("renders the QR queue in Tamil and localises the conflict", async ({
    page,
    consoleGuard,
  }) => {
    consoleGuard.allow(/status of 409/);
    const { qr, options } = qrSetup([
      {
        method: "POST",
        path: /\/api\/v1\/payments\/[^/]+\/confirm-qr$/,
        handler: ({ route }) =>
          apiError(route, 409, "manual_reference_conflict", "conflict"),
      },
    ]);
    await mockApi(page, options);
    await page.goto("/admin");
    await expect(
      page.getByRole("heading", { name: en["admin.qr.title"] }),
    ).toBeVisible();

    await page.getByRole("button", { name: "த", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ta");
    await expect(
      page.getByRole("heading", { name: ta["admin.qr.title"] }),
    ).toBeVisible();

    const card = page.getByTestId(`qr-card-${qr.id}`);
    await expect(card).toContainText(ta["admin.qr.expected"]);
    await expect(card.getByTestId("qr-submit")).toHaveText(ta["admin.qr.submit"]);
    await expect(card).toContainText(ta["admin.qr.acknowledge"]);

    await fillValidQr(card, "UPI-TAMIL-01");
    await card.getByTestId("qr-submit").click();

    const error = card.getByTestId("qr-error");
    await expect(error).toContainText(ta["admin.qr.error.referenceConflict"]);
    await expect(error).not.toContainText("manual_reference_conflict");
  });
});
