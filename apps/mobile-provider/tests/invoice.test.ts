import { describe, it } from "node:test";
import assert from "node:assert/strict";

import type { Booking } from "@clutchd/contracts";

import {
  MAX_SERVICE_PAISE,
  MAX_SERVICE_RUPEES,
  canFinalizeInvoice,
  formatInvoicePaise,
  gstRatePercent,
  hasInvoiceAmounts,
  invoiceFormVisible,
  invoiceLines,
  invoiceSubmitEnabled,
  jobDetailView,
  parseInvoiceRupees,
  reconcileFinalizeOutcome,
  type InvoiceAmounts,
} from "../src/lib/invoice.ts";

type Capability = Pick<Booking, "status" | "can_invoice" | "total_paise">;

function booking(patch: Partial<Capability>): Capability {
  return {
    status: "in_progress",
    can_invoice: true,
    total_paise: 0,
    ...patch,
  };
}

const SERVER_AMOUNTS: InvoiceAmounts = {
  service_paise: 250_000,
  distance_fee_paise: 4_200,
  convenience_fee_paise: 2_900,
  cancellation_fee_paise: 0,
  subtotal_paise: 257_100,
  gst_rate_bp: 1_800,
  gst_paise: 46_278,
  total_paise: 303_378,
};

describe("invoice capability", () => {
  it("requires the literal boolean true on an in_progress booking", () => {
    assert.equal(canFinalizeInvoice(booking({})), true);
    assert.equal(
      canFinalizeInvoice(booking({ status: "payment_pending" })),
      false,
    );
  });

  it("fails closed for members and malformed capability values", () => {
    for (const canInvoice of [
      false,
      undefined,
      null,
      "true",
      1,
      {},
    ] as unknown as boolean[]) {
      assert.equal(
        canFinalizeInvoice(booking({ can_invoice: canInvoice })),
        false,
        `can_invoice=${String(canInvoice)}`,
      );
    }
    assert.equal(canFinalizeInvoice(null), false);
    assert.equal(canFinalizeInvoice(undefined), false);
  });
});

describe("invoice amount parsing", () => {
  it("converts whole rupees to integer paise exactly once", () => {
    assert.deepEqual(parseInvoiceRupees("2500"), {
      ok: true,
      servicePaise: 250_000,
    });
    assert.deepEqual(parseInvoiceRupees(" 2500 "), {
      ok: true,
      servicePaise: 250_000,
    });
    assert.deepEqual(parseInvoiceRupees("1"), {
      ok: true,
      servicePaise: 100,
    });
  });

  it("accepts the maximum and rejects one rupee more", () => {
    assert.equal(MAX_SERVICE_RUPEES, 1_000_000);
    assert.equal(MAX_SERVICE_PAISE, 100_000_000);
    assert.deepEqual(parseInvoiceRupees("1000000"), {
      ok: true,
      servicePaise: MAX_SERVICE_PAISE,
    });
    assert.deepEqual(parseInvoiceRupees("1000001"), {
      ok: false,
      errorKey: "invoice.error.tooLarge",
    });
  });

  it("rejects empty, negative, decimal and non-numeric input", () => {
    assert.deepEqual(parseInvoiceRupees(""), {
      ok: false,
      errorKey: "invoice.error.required",
    });
    assert.deepEqual(parseInvoiceRupees("   "), {
      ok: false,
      errorKey: "invoice.error.required",
    });
    for (const value of ["0", "00"]) {
      assert.deepEqual(parseInvoiceRupees(value), {
        ok: false,
        errorKey: "invoice.error.positive",
      });
    }
    for (const value of ["-5", "-1", "25.5", ".5", "1e3", "abc", "₹2500"]) {
      assert.deepEqual(parseInvoiceRupees(value), {
        ok: false,
        errorKey: "invoice.error.integer",
      });
    }
  });
});

describe("invoice money formatting", () => {
  it("preserves paise for non-whole rupee server amounts", () => {
    assert.equal(formatInvoicePaise(303_378), "₹3,033.78");
    assert.equal(formatInvoicePaise(46_278), "₹462.78");
    assert.equal(formatInvoicePaise(1), "₹0.01");
  });

  it("keeps whole-rupee amounts compact", () => {
    assert.equal(formatInvoicePaise(303_400), "₹3,034");
    assert.equal(formatInvoicePaise(250_000), "₹2,500");
    assert.equal(formatInvoicePaise(0), "₹0");
  });
});

describe("authoritative invoice display", () => {
  it("copies the server paise fields instead of recalculating them", () => {
    const lines = invoiceLines(SERVER_AMOUNTS);
    const byKey = Object.fromEntries(lines.map((line) => [line.key, line]));

    assert.equal(byKey.service?.amountPaise, SERVER_AMOUNTS.service_paise);
    assert.equal(byKey.distance?.amountPaise, SERVER_AMOUNTS.distance_fee_paise);
    assert.equal(
      byKey.convenience?.amountPaise,
      SERVER_AMOUNTS.convenience_fee_paise,
    );
    assert.equal(byKey.subtotal?.amountPaise, SERVER_AMOUNTS.subtotal_paise);
    assert.equal(byKey.gst?.amountPaise, SERVER_AMOUNTS.gst_paise);
    assert.equal(byKey.total?.amountPaise, SERVER_AMOUNTS.total_paise);
    assert.equal(byKey.total?.emphasized, true);
  });

  it("renders the server total even when it disagrees with a client sum", () => {
    const lines = invoiceLines({ ...SERVER_AMOUNTS, total_paise: 999_999 });
    const total = lines.find((line) => line.key === "total");
    assert.equal(total?.amountPaise, 999_999);
  });

  it("hides the cancellation row when the fee is zero", () => {
    const keys = invoiceLines(SERVER_AMOUNTS).map((line) => line.key);
    assert.equal(keys.includes("cancellation"), false);
  });

  it("shows the cancellation row when the server persisted a fee", () => {
    const lines = invoiceLines({
      ...SERVER_AMOUNTS,
      cancellation_fee_paise: 15_000,
    });
    const cancellation = lines.find((line) => line.key === "cancellation");
    assert.equal(cancellation?.amountPaise, 15_000);
  });

  it("formats the GST rate from basis points without touching money", () => {
    assert.equal(gstRatePercent(1_800), 18);
    const gst = invoiceLines(SERVER_AMOUNTS).find((line) => line.key === "gst");
    assert.deepEqual(gst?.params, { rate: 18 });
  });

  it("only treats a positive integer total as a finalized invoice", () => {
    assert.equal(hasInvoiceAmounts(SERVER_AMOUNTS), true);
    assert.equal(
      hasInvoiceAmounts({ ...SERVER_AMOUNTS, total_paise: 0 }),
      false,
    );
    assert.equal(
      hasInvoiceAmounts({ ...SERVER_AMOUNTS, total_paise: 1.5 }),
      false,
    );
    assert.equal(hasInvoiceAmounts(null), false);
  });
});

describe("job detail view", () => {
  it("offers the direct lifecycle actions before work starts", () => {
    assert.equal(jobDetailView(booking({ status: "assigned" })).nextStatus, "en_route");
    assert.equal(jobDetailView(booking({ status: "en_route" })).nextStatus, "in_progress");
  });

  it("shows the invoice form only to a capable owner", () => {
    const owner = jobDetailView(booking({}));
    assert.equal(owner.mode, "invoice_form");
    assert.equal(owner.showInvoiceForm, true);
    assert.equal(owner.showOwnerOnly, false);

    const member = jobDetailView(booking({ can_invoice: false }));
    assert.equal(member.mode, "owner_only");
    assert.equal(member.showInvoiceForm, false);
    assert.equal(member.showOwnerOnly, true);
  });

  it("shows a read-only invoice once payment is pending", () => {
    const view = jobDetailView(
      booking({ status: "payment_pending", total_paise: 303_378 }),
    );
    assert.equal(view.mode, "awaiting_payment");
    assert.equal(view.showInvoice, true);
    assert.equal(view.showInvoiceForm, false);
  });

  it("does not invent an invoice when the total is missing", () => {
    const view = jobDetailView(
      booking({ status: "payment_pending", total_paise: 0 }),
    );
    assert.equal(view.showInvoice, false);
  });

  it("treats terminal states as read-only with no CTA", () => {
    for (const status of ["completed", "cancelled", "expired"] as const) {
      const view = jobDetailView(booking({ status }));
      assert.equal(view.mode, "terminal", status);
      assert.equal(view.nextStatus, null, status);
      assert.equal(view.showInvoiceForm, false, status);
      assert.equal(view.showOwnerOnly, false, status);
    }
  });
});

describe("finalize reconciliation", () => {
  it("accepts a lost response when the booking is now paid-pending", () => {
    assert.equal(
      reconcileFinalizeOutcome({
        status: "payment_pending",
        total_paise: 303_378,
      }),
      "finalized",
    );
  });

  it("offers a deliberate retry only while the booking is unchanged", () => {
    assert.equal(
      reconcileFinalizeOutcome({ status: "in_progress", total_paise: 0 }),
      "retry",
    );
  });

  it("refuses to retry when the booking moved elsewhere", () => {
    assert.equal(reconcileFinalizeOutcome(null), "unavailable");
    assert.equal(
      reconcileFinalizeOutcome({ status: "payment_pending", total_paise: 0 }),
      "unavailable",
    );
    assert.equal(
      reconcileFinalizeOutcome({ status: "completed", total_paise: 303_378 }),
      "unavailable",
    );
  });
});

describe("confirmed finalization UI", () => {
  const ownerForm = jobDetailView(booking({}));

  it("hides the form when reconciliation confirms finalization", () => {
    // The booking refetch after a lost response may still fail; the confirmed
    // snapshot alone must remove the editable form beside the success notice.
    assert.equal(
      invoiceFormVisible(ownerForm, {
        hasQuote: false,
        confirmedFinalized: true,
      }),
      false,
    );
  });

  it("hides the form as soon as a quote is present", () => {
    assert.equal(
      invoiceFormVisible(ownerForm, {
        hasQuote: true,
        confirmedFinalized: false,
      }),
      false,
    );
  });

  it("keeps the form after a retryable, unconfirmed failure", () => {
    assert.equal(
      invoiceFormVisible(ownerForm, {
        hasQuote: false,
        confirmedFinalized: false,
      }),
      true,
    );
  });

  it("never shows the form to a member or a terminal booking", () => {
    const state = { hasQuote: false, confirmedFinalized: false };
    assert.equal(
      invoiceFormVisible(jobDetailView(booking({ can_invoice: false })), state),
      false,
    );
    assert.equal(
      invoiceFormVisible(jobDetailView(booking({ status: "completed" })), state),
      false,
    );
  });
});

describe("invoice submit guard", () => {
  const form = { showInvoiceForm: true };

  it("enables submission only for a valid amount outside an in-flight call", () => {
    assert.equal(invoiceSubmitEnabled(form, "2500", false), true);
    assert.equal(invoiceSubmitEnabled(form, "2500", true), false);
    assert.equal(invoiceSubmitEnabled(form, "0", false), false);
    assert.equal(invoiceSubmitEnabled(form, "2.5", false), false);
    assert.equal(invoiceSubmitEnabled(form, "", false), false);
    assert.equal(invoiceSubmitEnabled({ showInvoiceForm: false }, "2500", false), false);
  });
});
