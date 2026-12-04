import { test, expect } from "./support/fixtures";
import { mockApi } from "./support/api";
import {
  BOOKING_ID,
  OWNER_ID,
  booking,
  memberUser,
  ownerUser,
  provider,
} from "./support/data";
import { en } from "../apps/web/src/locales/en";
import { ta } from "../apps/web/src/locales/ta";

const BOOKING_PATH = `/bookings/${BOOKING_ID}`;

test.describe("C. provider owner/member permissions", () => {
  test("the owner sees invoice controls when the server grants the capability", async ({
    page,
  }) => {
    const own = provider({ owner_user_id: OWNER_ID });
    const job = booking({
      status: "in_progress",
      provider_id: own.id,
      can_invoice: true,
      provider_owner_user_id: OWNER_ID,
    });
    await mockApi(page, {
      user: ownerUser(),
      booking: job,
      providers: [own],
      providerJobs: [job],
    });

    await page.goto(BOOKING_PATH);
    const actions = page.getByTestId("provider-actions");
    await expect(actions).toBeVisible();
    await expect(actions.getByTestId("provider-invoice-form")).toBeVisible();
    await expect(actions).toContainText(en["provider.invoiceAmount"]);
    await expect(actions).toContainText(en["provider.invoiceSubmit"]);
    await expect(actions.getByTestId("provider-invoice-alert")).toHaveCount(0);
  });

  test("a member never sees invoice controls and must acknowledge before starting", async ({
    page,
  }) => {
    const own = provider({ owner_user_id: OWNER_ID });
    const job = booking({
      status: "assigned",
      provider_id: own.id,
      can_invoice: false,
      provider_owner_user_id: OWNER_ID,
    });
    await mockApi(page, {
      user: memberUser(),
      booking: job,
      providers: [],
      providerJobs: [job],
    });

    await page.goto(BOOKING_PATH);
    const actions = page.getByTestId("provider-actions");
    const alert = actions.getByTestId("provider-invoice-alert");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(en["provider.member.invoiceTitle"]);
    await expect(alert).toContainText(en["provider.member.invoiceBody"]);
    await expect(alert).toContainText(
      en["provider.member.ownerLabel"].replace("{owner}", OWNER_ID),
    );
    await expect(alert).toContainText(en["provider.member.invoiceAckRequired"]);

    const start = actions.getByTestId("provider-start");
    await expect(start).toBeDisabled();
    await actions.getByTestId("provider-invoice-ack").check();
    await expect(start).toBeEnabled();

    await expect(actions.getByTestId("provider-invoice-form")).toHaveCount(0);
    await expect(actions.getByRole("button", { name: en["provider.invoiceSubmit"] })).toHaveCount(0);
  });

  test("a missing or malformed capability fails closed", async ({ page }) => {
    const own = provider({ owner_user_id: OWNER_ID });
    const job = booking({
      status: "assigned",
      provider_id: own.id,
      can_invoice: "true",
      provider_owner_user_id: OWNER_ID,
    });
    await mockApi(page, {
      user: ownerUser(),
      booking: job,
      providers: [own],
      providerJobs: [job],
    });

    await page.goto(BOOKING_PATH);
    const actions = page.getByTestId("provider-actions");
    const alert = actions.getByTestId("provider-invoice-alert");
    await expect(alert).toContainText(en["provider.member.restrictedTitle"]);
    await expect(alert).toContainText(en["provider.member.restrictedBody"]);
    await expect(actions.getByTestId("provider-invoice-form")).toHaveCount(0);
    await expect(actions.getByTestId("provider-start")).toBeDisabled();
  });

  test("the provider console marks owner-invoiced jobs for members", async ({ page }) => {
    const own = provider({ owner_user_id: OWNER_ID });
    const job = booking({
      status: "assigned",
      provider_id: own.id,
      can_invoice: false,
      provider_owner_user_id: OWNER_ID,
    });
    await mockApi(page, {
      user: memberUser(),
      booking: job,
      providers: [],
      providerJobs: [job],
    });

    await page.goto("/provider");
    await expect(
      page.getByRole("heading", { name: en["provider.jobs"], exact: true }),
    ).toBeVisible();
    await expect(page.getByText(en["provider.jobs.ownerInvoice"])).toBeVisible();
    await expect(page.getByText(en["provider.invoiceSubmit"])).toHaveCount(0);
  });

  test("the member limitation is localised in Tamil", async ({ page }) => {
    const own = provider({ owner_user_id: OWNER_ID });
    const job = booking({
      status: "assigned",
      provider_id: own.id,
      can_invoice: false,
      provider_owner_user_id: OWNER_ID,
    });
    await mockApi(page, {
      user: memberUser(),
      booking: job,
      providers: [],
      providerJobs: [job],
    });

    await page.goto(BOOKING_PATH);
    await expect(page.getByTestId("provider-invoice-alert")).toBeVisible();
    await page.getByRole("button", { name: "த", exact: true }).click();

    const alert = page.getByTestId("provider-invoice-alert");
    await expect(alert).toContainText(ta["provider.member.invoiceTitle"]);
    await expect(alert).toContainText(ta["provider.member.invoiceBody"]);
    await expect(alert).toContainText(ta["provider.member.invoiceAcknowledge"]);
    await expect(alert).not.toContainText("provider.member.invoiceTitle");
  });
});
